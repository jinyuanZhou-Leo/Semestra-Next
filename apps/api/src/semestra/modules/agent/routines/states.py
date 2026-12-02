"""The states of a routine's run (M12 自动任务 · 运行状态). A run's status changes only here:
`record` writes a new run in one of its `FIRST` states, `move` and `take` change one along
`_NEXT`, and `mark` notes on a running run how it is to end, so the paths a run can take are
listed here and nowhere else. Every change is announced as `agent.routine.updated` (what the
routines page follows).

How a run begins:

* a scheduled routine's time comes: `running`; `skipped` while its previous run still goes;
  `missed` when it is more than `rules.CATCH_UP` late (after the server was down, only the latest
  due time is made up, the ones before it are one `missed` run; `scheduling.take`);
* "Run now", or "Run again" with an earlier run's events: `running`;
* something happens for an event's routine: `queued`, gathering what else happens for
  `rules.GATHER` (`triggers.offer`).

A `queued` run then waits while the routine's previous run goes on, and at most
`rules.FILE_WAIT` while files it is about are being read; it becomes `running`, or `skipped` when
the routine was turned off meanwhile or ran its `rules.DAILY_RUNS` today (`scheduling.start`).

A `running` run is in one of three phases, told apart by what exists, never stored:

* starting: no conversation yet. Its `agent.routine.run` job waits for one of the user's
  generation slots (a minute at a time, `running.BUSY_RETRIES` times) and opens it.
* answering: its conversation's turn goes on in the agent runtime.
* stopping: marked `TIME_LIMIT`; its turn was told to stop.

It ends when its turn does (`running.end`): `done`, `quiet` when Sem marked it `QUIET` and nothing
was held back by its permission, `failed` (an error, the time limit, or the server restarted:
neither its job nor its turn is there any more, `scheduling.watch`), or `skipped` when it could
not start for no fault of its own (`running.SKIP_CODES`).

While a run is `running`, `reason` holds no error but its mark; `outcome` reads it when the run
ends. Afterwards `reason` is the error code of a `failed` or `skipped` run.
"""

from datetime import datetime
from typing import Any, Literal

from sqlalchemy import ColumnElement, and_, select, update

from semestra.core.context import Ctx
from semestra.core.events import events
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun

RunStatus = Literal["queued", "running", "done", "quiet", "failed", "skipped", "missed"]

UPDATED = "agent.routine.updated"
# A run that is recorded and moved several times in one transaction is announced once.
events.coalesce(UPDATED)

_NEXT: dict[str, frozenset[RunStatus]] = {
    # An event's run, gathering what happens; it starts or is skipped (`scheduling.start`).
    "queued": frozenset({"running", "skipped"}),
    # Its turn ended (`quiet` when Sem marked it so), or it could not finish or start.
    "running": frozenset({"done", "quiet", "failed", "skipped"}),
    "done": frozenset(),
    "quiet": frozenset(),
    "failed": frozenset(),
    "skipped": frozenset(),
    "missed": frozenset(),
}
# What a new run is recorded as.
FIRST: tuple[RunStatus, ...] = ("queued", "running", "skipped", "missed")
# Not ended yet: nothing to read or run again.
OPEN: tuple[RunStatus, ...] = ("queued", "running")
# It started: these count towards an event's routine's runs a day.
STARTED: tuple[RunStatus, ...] = ("running", "done", "quiet", "failed")
# Ended with something to tell: the user is notified (M18) and its conversation is unread until
# opened. A quiet one has nothing to tell; skipped and missed ones have no conversation.
TOLD: tuple[RunStatus, ...] = ("done", "failed")

# Marks on a running run (in `reason`): how it is to end.
Mark = Literal["agent.routine_quiet", "agent.routine_time_limit"]
QUIET: Mark = "agent.routine_quiet"  # Sem found nothing to tell (`agent.routine.quiet`)
TIME_LIMIT: Mark = "agent.routine_time_limit"  # its turn was stopped at the time limit


class InvalidTransition(RuntimeError):
    """A status change the run cannot make: a bug in the caller, which checks first."""


def _can_move(current: str, to: RunStatus) -> bool:
    return to in _NEXT.get(current, frozenset())


def outcome(
    run: AgentRoutineRun, status: RunStatus, reason: str | None
) -> tuple[RunStatus, str | None]:
    """How a running run ends, given how its turn did (`done`, or `failed`/`skipped` with an
    error code) and the marks it holds."""
    if run.reason == TIME_LIMIT:
        # Stopped at the time limit: whatever it said so far, it did not finish.
        return "failed", TIME_LIMIT
    if status == "done" and run.reason == QUIET and not run.skipped:
        # A run that wanted to do what it may not is told, whatever Sem made of it.
        return "quiet", None
    return status, reason


def is_unread(run: AgentRoutineRun) -> bool:
    return run.session_id is not None and run.seen_at is None and run.status in TOLD


def unread() -> ColumnElement[bool]:
    """`is_unread` in a query."""
    return and_(
        AgentRoutineRun.session_id.is_not(None),
        AgentRoutineRun.seen_at.is_(None),
        AgentRoutineRun.status.in_(TOLD),
    )


async def announce(ctx: Ctx, routine_id: str) -> None:
    await events.publish(ctx, UPDATED, {"routine_id": routine_id})


async def record(
    ctx: Ctx,
    routine: AgentRoutine,
    status: RunStatus,
    *,
    scheduled_for: datetime,
    manual: bool = False,
    reason: str | None = None,
    trigger: list[dict[str, Any]] | None = None,
) -> AgentRoutineRun:
    """A new run of the routine (flushed, so it has its id)."""
    if status not in FIRST:
        raise InvalidTransition(f"routine {routine.id}: a run does not begin {status}")
    run = AgentRoutineRun(
        user_id=routine.user_id,
        routine_id=routine.id,
        scheduled_for=scheduled_for,
        manual=manual,
        status=status,
        reason=reason,
        trigger=trigger,
        created_at=ctx.now,
    )
    ctx.db.add(run)
    await ctx.db.flush()
    await announce(ctx, routine.id)
    return run


async def move(ctx: Ctx, run: AgentRoutineRun, to: RunStatus, reason: str | None = None) -> None:
    if not _can_move(run.status, to):
        raise InvalidTransition(f"routine run {run.id}: {run.status} → {to}")
    run.status = to
    run.reason = reason
    await announce(ctx, run.routine_id)


async def take(
    ctx: Ctx, run: AgentRoutineRun, to: RunStatus, reason: str | None = None, **values: Any
) -> bool:
    """`move`, unless someone else changed the run's status since it was read (another
    process's tick): whether this one did."""
    if not _can_move(run.status, to):
        raise InvalidTransition(f"routine run {run.id}: {run.status} → {to}")
    taken = await ctx.db.execute(
        update(AgentRoutineRun)
        .where(AgentRoutineRun.id == run.id, AgentRoutineRun.status == run.status)
        .values(status=to, reason=reason, **values)
        .returning(AgentRoutineRun.id)
        .execution_options(synchronize_session=False)
    )
    if taken.first() is None:
        return False
    await announce(ctx, run.routine_id)
    return True


def mark(run: AgentRoutineRun, how: Mark) -> None:
    if run.status != "running":
        raise InvalidTransition(f"routine run {run.id}: {run.status} is not running")
    run.reason = how


async def running_in(ctx: Ctx, session_id: str) -> AgentRoutineRun | None:
    """The run whose turn this conversation is having, if any."""
    return await ctx.db.scalar(
        select(AgentRoutineRun).where(
            AgentRoutineRun.user_id == ctx.user_id,
            AgentRoutineRun.session_id == session_id,
            AgentRoutineRun.status == "running",
        )
    )


async def running_of(ctx: Ctx, routine_id: str) -> str | None:
    """The routine's run that is going, if any."""
    return await ctx.db.scalar(
        select(AgentRoutineRun.id).where(
            AgentRoutineRun.routine_id == routine_id, AgentRoutineRun.status == "running"
        )
    )
