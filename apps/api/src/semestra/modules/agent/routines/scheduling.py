"""When runs start, and the watch over those going (M12 自动任务).

A tick every minute (`agent.routines.tick`):

* starts what is due: a scheduled routine whose `next_run_at` has come (`take`: one
  `UPDATE … WHERE next_run_at = <due>` moves it to its next time, so two ticks never take it
  twice) and an event's `queued` run whose gathering is over (`start`);
* watches the runs going (`watch`): one whose job and turn are both gone was interrupted, and
  one past `RUN_TIME_LIMIT` is stopped.

Runs that fail are not retried (writes may already have been made); the next scheduled time runs
as usual. A run missed while the server was down is made up once if it was due within
`rules.CATCH_UP`; older ones are recorded as missed.
"""

from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import Row, delete, func, select, update

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.jobs import CoreJob, periodic
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun, AgentSession
from semestra.modules.agent.routines import running, states, views
from semestra.modules.agent.routines.rules import (
    CATCH_UP,
    DAILY_RUNS,
    FILE_WAIT,
    Schedule,
    next_run,
)
from semestra.modules.agent.routines.states import RunStatus
from semestra.modules.agent.runtime import AgentRuntime

log = structlog.get_logger()

RETENTION = timedelta(days=90)
MAX_CATCH_UP_STEPS = 5000
# A run's turn is stopped after this long. Generous on purpose: what bounds a routine's cost is
# the user's monthly AI limit; this only ends a turn that would otherwise never stop.
RUN_TIME_LIMIT = timedelta(hours=1)


# --- scheduled routines ---------------------------------------------------------------------


def _latest_due(schedule: Schedule, zone: ZoneInfo, due: datetime, now: datetime) -> datetime:
    """The last time the schedule was due by `now`, from `due` on: after a while away, the run
    to make up is the most recent one."""
    latest = due
    for _ in range(MAX_CATCH_UP_STEPS):
        following = next_run(schedule, zone, latest)
        if following is None or following > now:
            break
        latest = following
    return latest


def take(ctx: SyncCtx, routine_id: str) -> None:
    """Runs a due routine: moves it to its next time (only if no one else did, so two ticks never
    take it twice) and records the run. After a while away only the most recent due time runs,
    when it is no more than `CATCH_UP` late; the ones before it are recorded once as missed. A
    run is skipped while the routine's previous one still goes."""
    row = ctx.db.get(AgentRoutine, routine_id)
    if row is None or not row.enabled or row.next_run_at is None or row.next_run_at > ctx.now:
        return
    due = row.next_run_at
    schedule, zone = views.schedule_of(row), views.zone_of(ctx, row.program_id)
    if schedule is None:
        return
    following = next_run(schedule, zone, ctx.now)
    taken = ctx.db.execute(
        update(AgentRoutine)
        .where(AgentRoutine.id == row.id, AgentRoutine.next_run_at == due)
        .values(next_run_at=following, enabled=following is not None)
        .returning(AgentRoutine.id)
        .execution_options(synchronize_session=False)
    )
    if taken.first() is None:
        return
    latest = _latest_due(schedule, zone, due, ctx.now)
    status: RunStatus = "running"
    reason: str | None = None
    if ctx.now - latest > CATCH_UP:
        status = "missed"
    elif states.running_of(ctx, row.id) is not None:
        status, reason = "skipped", "agent.routine_running"
    if latest != due and status != "missed":
        states.record(ctx, row, "missed", scheduled_for=due)
    run = states.record(ctx, row, status, scheduled_for=latest, reason=reason)
    if status == "running":
        running.queue(ctx, run)


# --- an event's runs ------------------------------------------------------------------------


def _day_runs(ctx: SyncCtx, row: AgentRoutine) -> int:
    """How many times the event's routine started today (the Program's day), on its own."""
    zone = views.zone_of(ctx, row.program_id)
    local = ctx.now.astimezone(zone)
    start = datetime.combine(local.date(), datetime.min.time(), tzinfo=zone)
    return (
        ctx.db.scalar(
            select(func.count()).where(
                AgentRoutineRun.routine_id == row.id,
                AgentRoutineRun.manual.is_(False),
                AgentRoutineRun.trigger.is_not(None),
                AgentRoutineRun.status.in_(states.STARTED),
                AgentRoutineRun.scheduled_for >= start,
            )
        )
        or 0
    )


def _reading(ctx: SyncCtx, trigger: list[dict[str, Any]] | None) -> bool:
    """Whether a file the run is about is still being read (M07 `pending`/`processing`)."""
    from semestra.modules.files import service as files

    ids = [str(i["ref"]) for i in trigger or [] if i.get("event") == "file"]
    if not ids:
        return False
    return any(r.doc_status in ("pending", "processing") for r in files.find_items(ctx, ids))


def start(ctx: SyncCtx, run_id: str) -> None:
    """Starts an event's run once its gathering is over. It waits while the routine's previous
    run goes, and at most `FILE_WAIT` for the files it is about to be read; it is skipped when
    the routine was turned off meanwhile or ran its `DAILY_RUNS` today."""
    run = ctx.db.get(AgentRoutineRun, run_id)
    if run is None or run.status != "queued" or run.scheduled_for > ctx.now:
        return
    row = ctx.db.get(AgentRoutine, run.routine_id)
    if row is None:
        return
    if row.enabled:
        if states.running_of(ctx, row.id) is not None:
            return
        if run.created_at > ctx.now - FILE_WAIT and _reading(ctx, run.trigger):
            return
    status: RunStatus = "running"
    reason: str | None = None
    if not row.enabled:
        status, reason = "skipped", "agent.routine_off"
    elif _day_runs(ctx, row) >= DAILY_RUNS:
        status, reason = "skipped", "agent.routine_daily_limit"
    if states.take(ctx, run, status, reason, scheduled_for=ctx.now) and status == "running":
        running.queue(ctx, run)


# --- runs going -----------------------------------------------------------------------------


def _job_going(ctx: SyncCtx, run_id: str) -> bool:
    """Whether the job that opens the run's conversation is still to run or running (it waits a
    minute at a time while the user's conversations are busy)."""
    job = ctx.db.scalar(
        select(CoreJob.id).where(
            CoreJob.user_id == ctx.user_id,
            CoreJob.kind == running.RUN_JOB,
            CoreJob.status.in_(("pending", "running")),
            CoreJob.payload["run_id"].as_string() == run_id,
        )
    )
    return job is not None


async def watch(ctx: Ctx, run_id: str) -> None:
    """A running run ends when its turn does (`running.end`). It was interrupted when neither
    its turn nor the job that starts it is still going (the server restarted): the same rule as
    a call left executing (`calls.shown_status`). A turn that goes on past `RUN_TIME_LIMIT` is
    stopped, and the run ends not finished (`states.TIME_LIMIT`)."""
    run = await ctx.run(_get, AgentRoutineRun, run_id)
    if run is None or run.status != "running":
        return
    rt: AgentRuntime = ctx.state.agent
    if run.session_id is None:
        going = await ctx.run(_job_going, run.id)
    else:
        going = rt.generation(run.session_id) is not None
    if not going:
        await ctx.run(running.finish, run, "failed", "agent.interrupted")
        return
    if run.session_id is None or run.reason == states.TIME_LIMIT:
        return
    session = await ctx.run(_get, AgentSession, run.session_id)
    if (
        session is not None
        and session.created_at <= ctx.now - RUN_TIME_LIMIT
        and rt.generating(run.session_id)
    ):
        # Saved before the turn is told to stop, so `running.finish` sees it however soon it
        # ends.
        states.mark(run, states.TIME_LIMIT)
        session_id = run.session_id

        async def stop() -> None:
            rt.stop(session_id)

        ctx.after_commit.append(stop)


# --- the tick -------------------------------------------------------------------------------


@periodic("agent.routines.tick", every=timedelta(minutes=1), first_after=timedelta(seconds=10))
async def tick(ctx: Ctx) -> None:
    going, due, gathered = await ctx.run(_tick_rows)
    await ctx.rollback()  # no read transaction left open while each one is taken
    for run_id, user_id in going:
        try:
            await run_as_system(ctx.state, user_id, watch, run_id)
        except Exception:
            log.exception("agent.routine.watch_failed", run_id=run_id)
    for routine_id, user_id in due:
        try:
            await run_as_system(ctx.state, user_id, take, routine_id)
        except Exception:
            log.exception("agent.routine.take_failed", routine_id=routine_id)
    for run_id, user_id in gathered:
        try:
            await run_as_system(ctx.state, user_id, start, run_id)
        except Exception:
            log.exception("agent.routine.start_failed", run_id=run_id)


type _Ids = Sequence[Row[str, str]]


def _tick_rows(ctx: SyncCtx) -> tuple[_Ids, _Ids, _Ids]:
    """Runs going, routines due and gathered runs due, each with its user."""
    going = (
        ctx.db.execute(
            select(AgentRoutineRun.id, AgentRoutineRun.user_id).where(
                AgentRoutineRun.status == "running"
            )
        )
    ).all()
    due = (
        ctx.db.execute(
            select(AgentRoutine.id, AgentRoutine.user_id).where(
                AgentRoutine.enabled.is_(True), AgentRoutine.next_run_at <= ctx.now
            )
        )
    ).all()
    gathered = (
        ctx.db.execute(
            select(AgentRoutineRun.id, AgentRoutineRun.user_id)
            .where(AgentRoutineRun.status == "queued", AgentRoutineRun.scheduled_for <= ctx.now)
            .order_by(AgentRoutineRun.scheduled_for)
        )
    ).all()
    return going, due, gathered


def _get[T](ctx: SyncCtx, model: type[T], row_id: str) -> T | None:
    return ctx.db.get(model, row_id)


@periodic("agent.routines.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=5))
def cleanup(ctx: SyncCtx) -> None:
    """Runs are kept for 90 days. Their conversations are kept but archived, as when the routine
    is deleted: once its run is gone, a conversation would otherwise join the conversation list."""
    old = AgentRoutineRun.created_at < ctx.now - RETENTION
    ran = select(AgentRoutineRun.session_id).where(old, AgentRoutineRun.session_id.is_not(None))
    ctx.db.execute(
        update(AgentSession)
        .where(AgentSession.id.in_(ran), AgentSession.archived_at.is_(None))
        .values(archived_at=ctx.now)
    )
    ctx.db.execute(delete(AgentRoutineRun).where(old))
