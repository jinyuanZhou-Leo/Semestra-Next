"""Setting up routines: adding, changing and deleting them, and when each runs next (M12
自动任务)."""

from datetime import datetime

from sqlalchemy import func, select, update

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import Event, events
from semestra.modules.academics.service import register_program_usage
from semestra.modules.agent.models import AgentRoutine, AgentSession
from semestra.modules.agent.routines import states, views
from semestra.modules.agent.routines.rules import EventTrigger, Schedule, next_run
from semestra.modules.agent.routines.schemas import (
    RoutineCreateInput,
    RoutineUpdateInput,
    named,
)

# At most this many routines are on across the account (owner 2026-11-30: what bounds the worst
# cost).
MAX_ENABLED = 10


def program_usage(ctx: SyncCtx, program_id: str) -> dict[str, int]:
    """The Program's routines, which go with it (the foreign key cascades)."""
    count = ctx.db.scalar(
        select(func.count()).where(
            AgentRoutine.user_id == ctx.user_id, AgentRoutine.program_id == program_id
        )
    )
    return {"routines": count or 0}


register_program_usage("agent", ("routines",), program_usage)


def enabled_counts(ctx: SyncCtx, program_id: str | None = None) -> tuple[int, int]:
    """How many routines are on across the account (what `MAX_ENABLED` bounds), and how many of
    them are outside `program_id` (0 without one)."""
    programs = (
        ctx.db.execute(
            select(AgentRoutine.program_id).where(
                AgentRoutine.user_id == ctx.user_id, AgentRoutine.enabled.is_(True)
            )
        )
        .scalars()
        .all()
    )
    elsewhere = sum(1 for p in programs if p != program_id) if program_id else 0
    return len(programs), elsewhere


def created_on(ctx: SyncCtx, inp: RoutineCreateInput) -> bool:
    """Whether a new routine is made on: as asked, or without `enabled`, on while there is room
    among the routines on and off once the account is at `MAX_ENABLED`."""
    if inp.enabled is not None:
        return inp.enabled
    return enabled_counts(ctx)[0] < MAX_ENABLED


def check_limit(ctx: SyncCtx, program_id: str, *, besides: str | None = None) -> None:
    """At most `MAX_ENABLED` routines are on across the account. The error says how many of them
    are in other Programs, as the page lists one Program's."""
    rows = (
        (
            ctx.db.execute(
                select(AgentRoutine.program_id).where(
                    AgentRoutine.user_id == ctx.user_id,
                    AgentRoutine.enabled.is_(True),
                    *([AgentRoutine.id != besides] if besides is not None else []),
                )
            )
        )
        .scalars()
        .all()
    )
    if len(rows) >= MAX_ENABLED:
        elsewhere = sum(1 for p in rows if p != program_id)
        # Another code when all of them are in this Program: no "0 in other Programs".
        code = "agent.routine_limit" if elsewhere else "agent.routine_limit_here"
        raise AppError(code, 409, limit=MAX_ENABLED, elsewhere=elsewhere)


def plan(ctx: SyncCtx, row: AgentRoutine, *, was_on: bool = False) -> None:
    """Sets when it runs next; a `once` routine whose time has passed turns off. One turned on
    (`was_on`: it was on before) starts looking at what happens from now."""
    if row.enabled and not was_on:
        row.armed_at = ctx.now
    schedule = views.schedule_of(row)
    if not row.enabled or schedule is None:
        row.next_run_at = None
        return
    row.next_run_at = next_run(schedule, views.zone_of(ctx, row.program_id), ctx.now)
    if row.next_run_at is None:
        row.enabled = False


def _check_once(schedule: Schedule, when: datetime | None) -> None:
    if schedule.kind == "once" and when is None:
        raise AppError(
            "common.validation",
            422,
            errors=[{"loc": ["schedule", "date"], "code": "routine_time_passed"}],
        )


def _check_event(ctx: SyncCtx, program_id: str, event: EventTrigger) -> None:
    """The courses an event's routine names are the Program's."""
    from semestra.modules.academics import service as academics

    for course_id in event.course_ids or []:
        course = academics.get_course_row(ctx, course_id)
        if course.program_id != program_id:
            raise not_found("course", course_id)


def check_create(ctx: SyncCtx, inp: RoutineCreateInput) -> None:
    from semestra.modules.academics import service as academics

    academics.get_program_row(ctx, inp.program_id)
    if inp.enabled:
        check_limit(ctx, inp.program_id)
    if inp.event is not None:
        _check_event(ctx, inp.program_id, inp.event)
    if created_on(ctx, inp) and inp.schedule is not None:
        _check_once(
            inp.schedule, next_run(inp.schedule, views.zone_of(ctx, inp.program_id), ctx.now)
        )


def check_update(ctx: SyncCtx, inp: RoutineUpdateInput) -> None:
    row = views.get_row(ctx, inp.id)
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if enabled and not row.enabled:
        check_limit(ctx, row.program_id, besides=row.id)
    if inp.event is not None:
        _check_event(ctx, row.program_id, inp.event)
    schedule = inp.schedule or (views.schedule_of(row) if inp.event is None else None)
    if enabled and schedule is not None and (inp.schedule is not None or inp.enabled):
        _check_once(schedule, next_run(schedule, views.zone_of(ctx, row.program_id), ctx.now))


def create(ctx: SyncCtx, inp: RoutineCreateInput) -> AgentRoutine:
    check_create(ctx, inp)
    row = AgentRoutine(
        user_id=ctx.user_id,
        program_id=inp.program_id,
        title=named(inp.title, inp.prompt, inp.references),
        prompt=inp.prompt,
        references=[r.model_dump() for r in inp.references],
        schedule=inp.schedule.model_dump(mode="json") if inp.schedule is not None else None,
        event=inp.event.model_dump(mode="json") if inp.event is not None else None,
        preset=inp.preset,
        permission=inp.permission,
        enabled=created_on(ctx, inp),
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    plan(ctx, row)
    ctx.db.add(row)
    ctx.db.flush()
    states.announce(ctx, row.id)
    return row


def update_routine(ctx: SyncCtx, inp: RoutineUpdateInput) -> AgentRoutine:
    check_update(ctx, inp)
    row = views.get_row(ctx, inp.id)
    was_on = row.enabled
    if inp.prompt is not None:
        row.prompt = inp.prompt
        # References belong to the text they were picked in: a new text without new ones keeps
        # only those it still names.
        if inp.references is None:
            row.references = [
                r
                for r in row.references
                if f"{'/' if r.get('kind') == 'skill' else '@'}{r.get('label', '')}" in inp.prompt
            ]
    if inp.references is not None:
        row.references = [r.model_dump() for r in inp.references]
    if inp.title is not None:
        row.title = named(inp.title, row.prompt, row.references)
    if inp.schedule is not None:
        row.schedule, row.event = inp.schedule.model_dump(mode="json"), None
    if inp.event is not None:
        before = views.event_of(row)
        row.event, row.schedule = inp.event.model_dump(mode="json"), None
        # Another kind of event, or another lead, looks at what happens from now.
        if before is None or (before.kind, before.lead) != (inp.event.kind, inp.event.lead):
            was_on = False
    if inp.permission is not None:
        row.permission = inp.permission
    if inp.enabled is not None:
        row.enabled = inp.enabled
    plan(ctx, row, was_on=was_on)
    row.updated_at = ctx.now
    ctx.db.flush()
    states.announce(ctx, row.id)
    return row


def delete_routine(ctx: SyncCtx, routine_id: str) -> None:
    """Its runs go with it; their conversations are kept but archived, so a routine that ran
    every day does not flood the conversation list (the confirmation says how many)."""
    row = views.get_row(ctx, routine_id)
    ctx.db.execute(
        update(AgentSession)
        .where(AgentSession.id.in_(views.listed_conversations([row.id])))
        .values(archived_at=ctx.now)
    )
    ctx.db.delete(row)
    ctx.db.flush()
    events.publish(ctx, states.UPDATED, {"routine_id": routine_id, "deleted": True})


@events.subscribe("academics.program.updated")
def on_program_updated(ctx: SyncCtx, event: Event) -> None:
    """Times are wall-clock in the Program's time zone: a new zone moves the next run."""
    if "timezone" not in (event.data.get("fields") or []):
        return
    rows = ctx.db.scalars(
        select(AgentRoutine).where(
            AgentRoutine.program_id == event.data["program_id"], AgentRoutine.enabled.is_(True)
        )
    )
    for row in rows:
        plan(ctx, row)
        states.announce(ctx, row.id)
