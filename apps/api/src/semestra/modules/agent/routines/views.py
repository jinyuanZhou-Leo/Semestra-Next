"""Reading routines and their runs as the capabilities give them (M12 自动任务)."""

from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, select, update

from semestra.core.context import Ctx
from semestra.core.errors import not_found
from semestra.modules.agent.models import AgentMessage, AgentRoutine, AgentRoutineRun
from semestra.modules.agent.routines import states
from semestra.modules.agent.routines.rules import EventTrigger, Schedule
from semestra.modules.agent.routines.schemas import RoutineOut, RoutineRunOut, TriggerItem
from semestra.modules.agent.schemas import MessageReference


async def get_row(ctx: Ctx, routine_id: str) -> AgentRoutine:
    row = await ctx.db.get(AgentRoutine, routine_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found()
    return row


async def zone_of(ctx: Ctx, program_id: str) -> ZoneInfo:
    from semestra.modules.academics import service as academics

    return ZoneInfo((await ctx.run(academics.get_program_row, program_id)).timezone)


def schedule_of(row: AgentRoutine) -> Schedule | None:
    return Schedule.model_validate(row.schedule) if row.schedule is not None else None


def event_of(row: AgentRoutine) -> EventTrigger | None:
    return EventTrigger.model_validate(row.event) if row.event is not None else None


async def answer_text(ctx: Ctx, session_id: str) -> str:
    """The text of Sem's last answer in a conversation."""
    rows = (
        await ctx.db.scalars(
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


async def runs_out(ctx: Ctx, rows: list[AgentRoutineRun]) -> list[RoutineRunOut]:
    out: list[RoutineRunOut] = []
    for r in rows:
        summary = ""
        if r.session_id and r.status not in states.OPEN:
            summary = (await answer_text(ctx, r.session_id)).split("\n", 1)[0][:200]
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


async def routines_out(ctx: Ctx, rows: list[AgentRoutine]) -> list[RoutineOut]:
    ids = [r.id for r in rows]
    unread: dict[str, int] = {}
    last: dict[str, AgentRoutineRun] = {}
    if ids:
        unread = {
            routine_id: count
            for routine_id, count in (
                await ctx.db.execute(
                    select(AgentRoutineRun.routine_id, func.count())
                    .where(AgentRoutineRun.routine_id.in_(ids), states.unread())
                    .group_by(AgentRoutineRun.routine_id)
                )
            ).all()
        }
        newest = (
            select(AgentRoutineRun.routine_id, func.max(AgentRoutineRun.created_at).label("at"))
            .where(AgentRoutineRun.routine_id.in_(ids))
            .group_by(AgentRoutineRun.routine_id)
            .subquery()
        )
        for run in await ctx.db.scalars(
            select(AgentRoutineRun).join(
                newest,
                and_(
                    AgentRoutineRun.routine_id == newest.c.routine_id,
                    AgentRoutineRun.created_at == newest.c.at,
                ),
            )
        ):
            last[run.routine_id] = run
    runs = await runs_out(ctx, list(last.values()))
    by_routine = {r.routine_id: r for r in runs}
    return [
        RoutineOut(
            id=r.id,
            program_id=r.program_id,
            title=r.title,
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
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in rows
    ]


async def routine_out(ctx: Ctx, row: AgentRoutine) -> RoutineOut:
    return (await routines_out(ctx, [row]))[0]


async def mark_seen(ctx: Ctx, session_id: str) -> None:
    """The user opened a run's conversation: it is no longer unread."""
    result = await ctx.db.execute(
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
    for routine_id in {r for (r,) in result.all()}:
        await states.announce(ctx, routine_id)
