"""Reading routines and their runs as the capabilities give them (M12 自动任务)."""

from zoneinfo import ZoneInfo

from sqlalchemy import Select, and_, case, func, select, update

from semestra.core.context import SyncCtx
from semestra.core.errors import not_found
from semestra.modules.agent.models import (
    AgentMessage,
    AgentRoutine,
    AgentRoutineRun,
    AgentSession,
)
from semestra.modules.agent.routines import presets, states
from semestra.modules.agent.routines.rules import EventTrigger, Schedule
from semestra.modules.agent.routines.schemas import RoutineOut, RoutineRunOut, TriggerItem
from semestra.modules.agent.schemas import MessageReference


def get_row(ctx: SyncCtx, routine_id: str) -> AgentRoutine:
    row = ctx.get_owned(AgentRoutine, routine_id)
    if row is None:
        raise not_found()
    return row


def zone_of(ctx: SyncCtx, program_id: str) -> ZoneInfo:
    from semestra.modules.academics import service as academics

    return ZoneInfo((academics.get_program_row(ctx, program_id)).timezone)


def schedule_of(row: AgentRoutine) -> Schedule | None:
    return Schedule.model_validate(row.schedule) if row.schedule is not None else None


def event_of(row: AgentRoutine) -> EventTrigger | None:
    return EventTrigger.model_validate(row.event) if row.event is not None else None


def answer_text(ctx: SyncCtx, session_id: str) -> str:
    """The text of Sem's last answer in a conversation."""
    rows = (
        ctx.db.scalars(
            select(AgentMessage)
            .where(AgentMessage.session_id == session_id, AgentMessage.role == "assistant")
            .order_by(AgentMessage.created_at.desc(), AgentMessage.id.desc())
            .limit(1)
        )
    ).all()
    if not rows:
        return ""
    parts = [b.get("text", "") for b in rows[0].content if b.get("type") == "text"]
    return "\n\n".join(p for p in parts if p).strip()


def listed_conversations(routine_ids: list[str]) -> Select[str]:
    """The ids of the routines' run conversations that are not archived: archived when a routine
    is deleted, so its runs do not flood the conversation list (M12 自动任务)."""
    return (
        select(AgentSession.id)
        .join(AgentRoutineRun, AgentRoutineRun.session_id == AgentSession.id)
        .where(AgentRoutineRun.routine_id.in_(routine_ids), AgentSession.archived_at.is_(None))
        .distinct()
    )


def runs_out(ctx: SyncCtx, rows: list[AgentRoutineRun]) -> list[RoutineRunOut]:
    out: list[RoutineRunOut] = []
    for r in rows:
        summary = ""
        if r.session_id and r.status not in states.OPEN:
            summary = (answer_text(ctx, r.session_id)).split("\n", 1)[0][:200]
        out.append(
            RoutineRunOut(
                id=r.id,
                routine_id=r.routine_id,
                scheduled_for=r.scheduled_for,
                manual=r.manual,
                status=r.status,  # pyright: ignore[reportArgumentType]
                trigger=[TriggerItem.model_validate(i) for i in r.trigger]
                if r.trigger is not None
                else None,
                reason=r.reason,
                skipped=r.skipped or [],
                session_id=r.session_id,
                unread=states.is_unread(r),
                summary=summary,
            )
        )
    return out


def routines_out(ctx: SyncCtx, rows: list[AgentRoutine]) -> list[RoutineOut]:
    # As the presets are listed (`capabilities.preset_list`).
    locale = (ctx.user.locale if ctx.user else None) or ctx.locale
    ids = [r.id for r in rows]
    unread: dict[str, int] = {}
    conversations: dict[str, int] = {}
    last: dict[str, AgentRoutineRun] = {}
    if ids:
        for routine_id, unread_count, listed in ctx.db.execute(
            select(
                AgentRoutineRun.routine_id,
                func.count(case((states.unread(), AgentRoutineRun.id))),
                func.count(
                    func.distinct(
                        case((AgentSession.archived_at.is_(None), AgentRoutineRun.session_id))
                    )
                ),
            )
            .join(AgentSession, AgentSession.id == AgentRoutineRun.session_id)
            .where(AgentRoutineRun.routine_id.in_(ids))
            .group_by(AgentRoutineRun.routine_id)
        ).all():
            unread[routine_id], conversations[routine_id] = unread_count, listed
        newest = (
            select(AgentRoutineRun.routine_id, func.max(AgentRoutineRun.created_at).label("at"))
            .where(AgentRoutineRun.routine_id.in_(ids))
            .group_by(AgentRoutineRun.routine_id)
            .subquery()
        )
        for run in ctx.db.scalars(
            select(AgentRoutineRun).join(
                newest,
                and_(
                    AgentRoutineRun.routine_id == newest.c.routine_id,
                    AgentRoutineRun.created_at == newest.c.at,
                ),
            )
        ):
            last[run.routine_id] = run
    runs = runs_out(ctx, list(last.values()))
    by_routine = {r.routine_id: r for r in runs}
    return [
        RoutineOut(
            id=r.id,
            program_id=r.program_id,
            title=presets.shown_title(r.preset, r.title, locale),
            prompt=r.prompt,
            references=[MessageReference.model_validate(x) for x in r.references],
            schedule=schedule_of(r),
            event=event_of(r),
            preset=r.preset,  # pyright: ignore[reportArgumentType]
            permission=r.permission,  # pyright: ignore[reportArgumentType]
            enabled=r.enabled,
            next_run_at=r.next_run_at,
            last_run=by_routine.get(r.id),
            unread=unread.get(r.id, 0),
            conversations=conversations.get(r.id, 0),
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in rows
    ]


def routine_out(ctx: SyncCtx, row: AgentRoutine) -> RoutineOut:
    return (routines_out(ctx, [row]))[0]


def mark_seen(ctx: SyncCtx, session_id: str) -> bool:
    """The user opened a run's conversation: it is no longer unread. Whether it was."""
    result = ctx.db.execute(
        update(AgentRoutineRun)
        .where(
            AgentRoutineRun.user_id == ctx.user_id,
            AgentRoutineRun.session_id == session_id,
            AgentRoutineRun.seen_at.is_(None),
            AgentRoutineRun.status.not_in(states.OPEN),
        )
        .values(seen_at=ctx.now)
        .returning(AgentRoutineRun.routine_id)
    )
    routines = {r for (r,) in result.all()}
    for routine_id in routines:
        states.announce(ctx, routine_id)
    return bool(routines)
