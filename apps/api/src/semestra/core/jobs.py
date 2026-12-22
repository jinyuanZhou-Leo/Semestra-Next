"""Background jobs and periodic tasks (M00 §3.7).

* `@job_handler("files.parse", stages=[("parsing", 25), ("ocr", 30)])` registers
  `async def handler(ctx: JobCtx, payload: In) -> Out`. Handlers that take more than a few
  seconds declare weighted stages and call `ctx.stage(...)` / `ctx.skip_stage(...)`; the overall
  percentage is computed here, never by the frontend.
* `enqueue(ctx, "files.parse", In(...), dedupe_key=...)` adds a row to `core_jobs` inside
  the caller's transaction; workers pick it up after commit. A job with the same key that has
  not started yet stands for the new request; one already running may have read what the request
  is about before it changed, so with `again=True` it runs once more after it ends (succeeded or
  failed, not cancelled), with the last such request's payload.
* Workers are asyncio tasks in the API process. A claimed job holds a lease that a heartbeat
  renews; if the process dies the lease runs out and another worker retries the job.
* Idle workers do not poll: an enqueue wakes one, and each successful claim wakes another.
  A worker that finishes looks again itself. Sleep ends at the next job's time (a later
  `run_after`, a lease that ends), at most `IDLE_SECONDS`.
* An `AppError` from a handler fails the job at once unless explicitly raised as `RetryJob`.
  Transient failures and unexpected exceptions back off up to `max_attempts`.
* `on_failure=fn` (`def fn(ctx: SyncCtx, payload, job)`) runs once when the job ends `failed` or
  `cancelled`, whatever ended it: the handler, a cancel before it started, or a worker that died
  (its lease ran out). A module that keeps its own copy of the job's state (a file "processing",
  an import "extracting") sets it there, so the copy never outlives the job.
* Every state or progress change publishes `core.job.progress` to the job's owner (SSE);
  progress-only updates are throttled to one per 250 ms.
* `@periodic("core.cleanup", every=timedelta(hours=1))` runs a function in this process.
* Jobs run in lanes. `default` is for the jobs a user is waiting on (an import, a new file);
  `bulk` for minutes to hours of work (rebuilding every vector, model downloads), which may hold
  at most `job_bulk_concurrency` of the `job_concurrency` workers, so the others stay free;
  `background` for work nobody waits on (the LMS course sync, reading the files it brings),
  run by `job_background_concurrency` workers of its own, so a queue of it never delays the
  others even on a server with a single worker.
* Due jobs run oldest first, except that kinds of a lower `priority` wait for the others: the
  files a course sync brings (hundreds at first) are stored (`priority=-1`) and read (`-2`)
  after any sync queued since, however few workers there are; with several workers, one of a
  lower priority also waits while one of a higher priority of the same user and lanes still
  runs (`_behind`), so a file is read only once its copy is stored. Within a priority users take
  turns: the user served least lately goes first, so one user's hundreds of jobs never hold
  back another's (`_first`).
* `job_handler(at_once=n)`: at most n jobs of the kind run at once on the server, whatever the
  workers of its lane: a lane's workers say how much of its waiting may overlap, and a kind that
  works the machine (parsing a file) keeps to what its lane promised the others (`_full`).
* `async with waiting("ai.rate_limited", until=...)` inside a job tells its owner what the job is
  waiting for (`JobOut.waiting`); kept in memory, as it changes too often to be worth a write.
"""

import asyncio
import contextlib
import inspect
import os
import socket
import sqlite3
import time
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable, Iterable, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
from typing import Annotated, Any, Literal, Protocol, get_type_hints

import structlog
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import (
    JSON,
    Boolean,
    ColumnElement,
    Index,
    Integer,
    String,
    UniqueConstraint,
    and_,
    case,
    delete,
    false,
    func,
    not_,
    or_,
    select,
    text,
    true,
    update,
)
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Mapped, Session, aliased, mapped_column
from sqlalchemy.sql import Subquery
from starlette.datastructures import State

from semestra.core.capability import Http, capability
from semestra.core.context import (
    Ctx,
    SyncCtx,
    is_async,
    own_session,
    run_after_commit,
    run_as_system,
    system_ctx,
    where_locked,
)
from semestra.core.db import Base, OwnedMixin, UTCDateTime, new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import Event, events
from semestra.core.observability import job_span

log = structlog.get_logger()

JobStatus = Literal["pending", "running", "succeeded", "failed", "cancelled"]
TERMINAL: tuple[JobStatus, ...] = ("succeeded", "failed", "cancelled")
LEASE_SECONDS = 60
# The longest an idle worker sleeps without looking at the queue: only a safety net (a job
# queued by another process, a clock that jumped), as it otherwise sleeps until it is woken or
# the next job is due (`JobRunner._work`).
IDLE_SECONDS = 60.0
# How long a worker waits after the queue could not be read (e.g. the database is busy).
RETRY_SECONDS = 2.0
# Picks a claim makes before leaving the jobs to the next look (each lost to another worker).
CLAIM_TRIES = 3
RETENTION = timedelta(days=7)
JOB_PROGRESS = "core.job.progress"
JOB_FINISHED = "core.job.finished"
events.declare(JOB_PROGRESS)
# For subscribers such as notifications (M18); a page sees the end in the job's progress event.
events.declare(JOB_FINISHED, browser=False)
PROGRESS_THROTTLE_SECONDS = 0.25
_monotonic = time.monotonic  # patched in tests


class CoreJob(Base, OwnedMixin):
    __tablename__ = "core_jobs"
    __table_args__ = (
        # Per user, so one user's key can never return another user's job.
        UniqueConstraint("user_id", "dedupe_key"),
        Index("ix_core_jobs_status_run_after", "status", "run_after"),
        # `_behind` checks only this user's running jobs for each candidate, not a week of jobs.
        Index("ix_core_jobs_status_user", "status", "user_id"),
        # Each user's last turn (`_first`).
        Index("ix_core_jobs_user_claimed", "user_id", "claimed_at"),
        # A kind's jobs, and those about one thing (`subject_id`).
        Index("ix_core_jobs_user_kind_subject", "user_id", "kind", "subject_id"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String, default="pending")
    progress: Mapped[int] = mapped_column(Integer, default=0)
    step: Mapped[str | None] = mapped_column(String, default=None)  # current stage key
    # Count within the stage, e.g. OCR page 3 of 12.
    step_current: Mapped[int | None] = mapped_column(Integer, default=None)
    step_total: Mapped[int | None] = mapped_column(Integer, default=None)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    error_code: Mapped[str | None] = mapped_column(String, default=None)
    error_params: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    lease_owner: Mapped[str | None] = mapped_column(String, default=None)
    lease_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    # Not before this time (backoff between attempts).
    run_after: Mapped[datetime] = mapped_column(UTCDateTime)
    # Cleared when the job ends, so the same key can be enqueued again.
    dedupe_key: Mapped[str | None] = mapped_column(String, default=None)
    # What the job works on (a file's id), for finding a thing's jobs by index rather than by
    # reading payloads: from the payload, by the kind's `job_handler(subject=...)`, on every
    # enqueue (a job run again too); None for kinds about no one thing.
    subject_id: Mapped[str | None] = mapped_column(String, default=None)
    # Asked for again while it ran (`enqueue(..., again=True)`): the payload of the job that
    # follows it once it ends.
    next_payload: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    # When a worker last took it (each attempt; `started_at` keeps the first).
    claimed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)


Lane = Literal["default", "background", "bulk"]
LANES: frozenset[Lane] = frozenset(("default", "background", "bulk"))
# What the workers of `job_concurrency` take; `background` jobs have workers of their own.
FOREGROUND: frozenset[Lane] = frozenset(("default", "bulk"))
BACKGROUND: frozenset[Lane] = frozenset(("background",))


class JobWaiting(BaseModel):
    reason: str = Field(
        description="What the running job waits for: `ai.provider_busy` (the provider's limit of "
        "requests at a time), `ai.rate_limited` or `files.parse_slot` (a free file reader)."
    )
    until: datetime | None = Field(default=None, description="When it expects to go on, if known.")


class JobOut(BaseModel):
    id: str
    kind: str
    status: JobStatus
    progress: int
    step: str | None
    step_current: int | None
    step_total: int | None
    result: dict[str, Any] | None
    error_code: str | None
    error_params: dict[str, Any] | None
    attempts: int
    max_attempts: int
    cancel_requested: bool
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    waiting: JobWaiting | None = None
    # Its stages are named like this kind's (`job_handler(labels=…)`); None: its own.
    label_kind: str | None = None

    @classmethod
    def of(cls, job: CoreJob) -> JobOut:
        out = cls.model_validate(job, from_attributes=True)
        handler = _handlers.get(job.kind)
        out.label_kind = handler.labels if handler else None
        if job.status == "running":
            out.waiting = waiting_now(job.id)
        return out


# --- what a running job waits for -----------------------------------------------------------

# Job id → what it waits for, newest last (pages read side by side may each wait).
_waits: dict[str, list[JobWaiting]] = {}


@dataclass(frozen=True)
class _Running:
    job_id: str
    notify: Callable[[], Awaitable[None]]
    lane: Lane = "default"


_running: ContextVar[_Running | None] = ContextVar("semestra_running_job", default=None)


def waiting_now(job_id: str) -> JobWaiting | None:
    """What a running job waits for now (a provider's limit), if anything."""
    # Read in database threads while the event loop changes the list: one slice, not a check
    # and then an index the loop may have emptied in between.
    last = _waits.get(job_id, [])[-1:]
    return last[0] if last else None


def in_job() -> bool:
    """Whether this code runs inside a job handler (background work may wait longer)."""
    return _running.get() is not None


def in_background() -> bool:
    """Whether this code runs inside a job of the `background` lane: work nobody waits on, which
    gives way to work someone does where they share something scarce (M09's request gate)."""
    running = _running.get()
    return running is not None and running.lane == "background"


@contextlib.asynccontextmanager
async def waiting(reason: str, *, until: datetime | None = None) -> AsyncGenerator[None]:
    """Shows the owner that the job is waiting (`JobOut.waiting`) while the block runs. Does
    nothing outside a job."""
    job = _running.get()
    if job is None:
        yield
        return
    entry = JobWaiting(reason=reason, until=until)
    _waits.setdefault(job.job_id, []).append(entry)
    await job.notify()
    try:
        yield
    except BaseException:
        _forget(job.job_id, entry)
        raise
    _forget(job.job_id, entry)
    await job.notify()


def _forget(job_id: str, entry: JobWaiting) -> None:
    waits = _waits.get(job_id, [])
    if entry in waits:
        waits.remove(entry)
    if not waits:
        _waits.pop(job_id, None)


class JobCancelled(Exception):
    """Raised by `JobCtx.check_cancelled()`; the job ends as `cancelled`."""


class RetryJob(AppError):
    """A temporary error the handler can retry from scratch. `retry_after` is in seconds."""


@dataclass
class JobCtx(Ctx):
    """`Ctx` for a job handler (actor "system", user = the job's owner) plus progress helpers.

    `db` is the handler's own transaction; it commits together with the job's success.
    Progress and the lease are written in short transactions of their own, or in `db`'s once
    it holds the write lock (`JobRunner._update`); the cancel check reads on its own.
    """

    job_id: str = ""
    lease_owner: str = ""
    stages: tuple[tuple[str, float], ...] = ()
    progress_hook: Callable[[dict[str, Any]], Awaitable[None]] | None = field(
        default=None, repr=False
    )
    _progress: float = field(default=0.0, repr=False)
    _skipped: set[str] = field(default_factory=lambda: set[str](), repr=False)
    _last_step: str | None = field(default=None, repr=False)
    _last_sent: float = field(default=-1.0, repr=False)

    async def stage(
        self,
        key: str,
        *,
        current: int | None = None,
        total: int | None = None,
        fraction: float | None = None,
    ) -> None:
        """Enter stage `key` or report progress within it (`current`/`total`, or `fraction`)."""
        keys = [k for k, _ in self.stages]
        if key not in keys:
            raise ValueError(f"unknown stage {key!r} (declared: {keys})")
        if fraction is None:
            fraction = current / total if current is not None and total else 0.0
        weights = {k: w for k, w in self.stages if k not in self._skipped}
        done = sum(weights.get(k, 0.0) for k in keys[: keys.index(key)])
        within = weights.get(key, 0.0) * max(0.0, min(1.0, fraction))
        total_weight = sum(weights.values()) or 1.0
        await self._emit(100 * (done + within) / total_weight, key, current, total)

    async def skip_stage(self, key: str) -> None:
        """The stage will not run; its weight goes to the others (progress never goes back)."""
        self._skipped.add(key)

    async def _emit(
        self, progress: float, step: str | None, current: int | None, total: int | None
    ) -> None:
        self._progress = max(self._progress, max(0.0, min(100.0, progress)))
        now = _monotonic()
        if step == self._last_step and now - self._last_sent < PROGRESS_THROTTLE_SECONDS:
            return
        self._last_step, self._last_sent = step, now
        if self.progress_hook is not None:
            values = {
                "progress": int(self._progress),
                "step": step,
                "step_current": current,
                "step_total": total,
            }
            await self.progress_hook(values)

    async def check_cancelled(self) -> None:
        query = select(CoreJob.cancel_requested).where(CoreJob.id == self.job_id)
        requested = await own_session(self.state, lambda db: db.scalar(query))
        if requested is None or requested:
            raise JobCancelled


# An absolute limit, or a limit derived from the number of workers in the lane.
type AtOnce = int | Callable[[int], int]


@dataclass(frozen=True)
class JobHandler:
    kind: str
    payload_model: type[BaseModel]
    fn: Callable[[JobCtx, Any], Awaitable[BaseModel]]
    max_attempts: int
    stages: tuple[tuple[str, float], ...]
    lane: Lane = "default"
    on_failure: OnFailure | None = None
    # False: left out of `core.job.list` (the status bar's list); its module shows it its own way.
    listed: bool = True
    # Another kind whose stage names it shares (the same work queued in another lane).
    labels: str | None = None
    # Due jobs of a higher priority are taken first, whatever their age (default 0).
    priority: int = 0
    # At most this many of the kind run at once (None: as many as its lane's workers).
    at_once: AtOnce | None = None
    # What a job of the kind works on (a file's id), from its payload: stored as `subject_id`.
    subject: Callable[[Any], str] | None = None


OnFailure = Callable[[SyncCtx, Any, "CoreJob"], None]
_handlers: dict[str, JobHandler] = {}


def job_handler(
    kind: str,
    *,
    max_attempts: int = 3,
    stages: Sequence[tuple[str, float]] = (),
    lane: Lane = "default",
    on_failure: OnFailure | None = None,
    listed: bool = True,
    labels: str | None = None,
    priority: int = 0,
    at_once: AtOnce | None = None,
    subject: Callable[[Any], str] | None = None,
) -> Callable[[Callable[[JobCtx, Any], Awaitable[Any]]], Callable[[JobCtx, Any], Awaitable[Any]]]:
    keys = [k for k, _ in stages]
    if len(set(keys)) != len(keys) or any(w <= 0 for _, w in stages):
        raise ValueError(f"{kind}: stage keys must be unique and weights positive")

    def decorate(
        fn: Callable[[JobCtx, Any], Awaitable[Any]],
    ) -> Callable[[JobCtx, Any], Awaitable[Any]]:
        if kind in _handlers:
            raise ValueError(f"duplicate job handler {kind!r}")
        if on_failure is not None and is_async(on_failure):
            raise TypeError(f"{kind}: on_failure is a plain def (it runs in the job's transaction)")
        hints = get_type_hints(fn)
        params = list(inspect.signature(fn).parameters)
        if len(params) != 2:
            raise TypeError(f"{kind}: a job handler takes (ctx, payload)")
        payload_model, result_model = hints[params[1]], hints["return"]
        for model in (payload_model, result_model):
            if not (isinstance(model, type) and issubclass(model, BaseModel)):
                raise TypeError(f"{kind}: payload and result must be Pydantic models")
        _handlers[kind] = JobHandler(
            kind,
            payload_model,
            fn,
            max_attempts,
            tuple(stages),
            lane,
            on_failure,
            listed,
            labels,
            priority,
            at_once,
            subject,
        )
        return fn

    return decorate


def _event(job: CoreJob) -> Event:
    waiting = waiting_now(job.id) if job.status == "running" else None
    handler = _handlers.get(job.kind)
    data = {
        "job_id": job.id,
        "kind": job.kind,
        # Whether `core.job.list` shows it: a tab only looks for a listed job in that list.
        "listed": handler.listed if handler else True,
        "status": job.status,
        "progress": job.progress,
        "step": job.step,
        "step_current": job.step_current,
        "step_total": job.step_total,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        "waiting": waiting.model_dump(mode="json") if waiting else None,
    }
    return Event(JOB_PROGRESS, data, job.user_id)


def _finished(job: CoreJob) -> Event:
    """`core.job.finished`: once per job, however it ended, for subscribers that care about
    outcomes (notifications) rather than progress."""
    data = {"job_id": job.id, "kind": job.kind, "status": job.status, "error_code": job.error_code}
    return Event(JOB_FINISHED, data, job.user_id)


def _on_failure(ctx: SyncCtx, job: CoreJob) -> None:
    """The handler's `on_failure` for a job that has ended failed or cancelled, in `ctx`'s
    transaction."""
    handler = _handlers.get(job.kind)
    if handler is None or handler.on_failure is None or job.status not in ("failed", "cancelled"):
        return  # succeeded, or pending again after a crash it will be retried from
    try:
        payload = handler.payload_model.model_validate(job.payload)
    except ValidationError:
        return  # nothing to clean up for a payload the handler could never have run with
    handler.on_failure(ctx, payload, job)


def enqueue(
    ctx: SyncCtx,
    kind: str,
    payload: BaseModel,
    *,
    dedupe_key: str | None = None,
    run_after: datetime | None = None,
    again: bool = False,
) -> CoreJob:
    """Add a job for the ctx user. With `dedupe_key`, an unfinished job with the same key is
    returned instead of adding a new one; with `again` too, one already running runs once more
    after it ends (see the module docstring). Runs once the caller's transaction commits, or not
    before `run_after`."""
    [job] = enqueue_many(ctx, kind, [(payload, dedupe_key)], run_after=run_after, again=again)
    return job


# Rows per INSERT, well under SQLite's limit on bound parameters.
_INSERT_ROWS = 500


def enqueue_many(
    ctx: SyncCtx,
    kind: str,
    jobs: Sequence[tuple[BaseModel, str | None]],
    *,
    run_after: datetime | None = None,
    again: bool = False,
) -> list[CoreJob]:
    """`enqueue` for several jobs of one kind (each a payload and its `dedupe_key`), in a fixed
    number of statements however many there are; the jobs in the order given. A key given twice
    is one job, as two `enqueue` calls in a row would make it."""
    handler = _handlers.get(kind)
    if handler is None:
        raise ValueError(f"no job handler for {kind!r}")
    for payload, _ in jobs:
        if not isinstance(payload, handler.payload_model):
            raise TypeError(f"{kind}: payload must be {handler.payload_model.__name__}")
    values: list[dict[str, Any]] = [
        {
            "user_id": ctx.user_id,
            "kind": kind,
            "payload": payload.model_dump(mode="json"),
            "max_attempts": handler.max_attempts,
            "run_after": run_after or ctx.now,
            "created_at": ctx.now,
            "dedupe_key": dedupe_key,
            "subject_id": handler.subject(payload) if handler.subject else None,
        }
        for payload, dedupe_key in jobs
    ]
    added = [CoreJob(**v) for v in values if v["dedupe_key"] is None]
    ctx.db.add_all(added)
    ctx.db.flush()
    keyed: dict[str, dict[str, Any]] = {}  # the first of each key
    for v in values:
        if v["dedupe_key"] is not None:
            keyed.setdefault(v["dedupe_key"], v)
    by_key: dict[str, CoreJob] = {}
    rows = list(keyed.values())
    for start in range(0, len(rows), _INSERT_ROWS):
        # Atomic, so two concurrent submissions with one key both get the same job.
        inserted = ctx.db.scalars(
            sqlite_insert(CoreJob)
            .values(rows[start : start + _INSERT_ROWS])
            .on_conflict_do_nothing(index_elements=["user_id", "dedupe_key"])
            .returning(CoreJob)
        )
        new = list(inserted)
        added.extend(new)
        by_key.update({job.dedupe_key: job for job in new if job.dedupe_key})
    there = [key for key in keyed if key not in by_key]
    for start in range(0, len(there), _INSERT_ROWS):
        for existing in ctx.db.scalars(
            select(CoreJob).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.dedupe_key.in_(there[start : start + _INSERT_ROWS]),
            )
        ):
            assert existing.dedupe_key is not None
            by_key[existing.dedupe_key] = existing
            if again and existing.status == "running":
                # The last request's payload, as with one `enqueue` after another.
                last = next(v for v in reversed(values) if v["dedupe_key"] == existing.dedupe_key)
                existing.next_payload = last["payload"]
    if there:
        ctx.db.flush()
    for job in added:
        events.publish(ctx, JOB_PROGRESS, _event(job).data)
    if added:
        state = ctx.state

        async def _wake() -> None:
            runner: JobRunner | None = getattr(state, "jobs", None)
            if runner is not None:
                runner.wake(frozenset({_lane(kind)}))

        ctx.after_commit.append(_wake)
    unkeyed = iter(job for job in added if job.dedupe_key is None)
    return [by_key[key] if key is not None else next(unkeyed) for _, key in jobs]


# --- periodic tasks -------------------------------------------------------------------------


type PeriodicFn = Callable[[Ctx], Awaitable[None]] | Callable[[SyncCtx], None]


class PeriodicDecorator(Protocol):
    def __call__[F: PeriodicFn](self, fn: F, /) -> F: ...


@dataclass(frozen=True)
class PeriodicTask:
    name: str
    every: timedelta
    fn: PeriodicFn
    first_after: timedelta | None = None


_periodic: dict[str, PeriodicTask] = {}


def periodic(
    name: str, *, every: timedelta, first_after: timedelta | None = None
) -> PeriodicDecorator:
    """Run `fn(ctx)` every `every` in a system ctx without a user (first run after one period,
    or after `first_after` for a task that should not wait a whole period after each start).
    `fn` may be synchronous (`def fn(ctx: SyncCtx)`)."""

    def decorate[F: PeriodicFn](fn: F) -> F:
        if name in _periodic:
            raise ValueError(f"duplicate periodic task {name!r}")
        _periodic[name] = PeriodicTask(name, every, fn, first_after)
        return fn

    return decorate


async def run_periodic(state: State, name: str) -> None:
    await run_as_system(state, None, _periodic[name].fn)


@periodic("core.cleanup", every=timedelta(hours=1))
def cleanup_jobs(ctx: SyncCtx) -> None:
    """Finished jobs are kept for 7 days."""
    ctx.db.execute(
        delete(CoreJob).where(
            CoreJob.status.in_(TERMINAL), CoreJob.finished_at < ctx.now - RETENTION
        )
    )


# Since SQLite 3.46 `PRAGMA optimize` also analyzes tables that have no statistics yet,
# checks every table (0x10000) and limits its own work; before that it only re-analyzes
# tables this connection queried, so a database never analyzed would never get statistics.
# Self-hosters outside Docker may link an older system SQLite (Ubuntu 24.04 has 3.45).
OPTIMIZE_ANALYZES_ALL_TABLES = sqlite3.sqlite_version_info >= (3, 46)
# Rows examined per index by the plain ANALYZE on older SQLite (what the docs suggest for
# large databases); `PRAGMA optimize` sets a similar temporary limit by itself.
ANALYSIS_LIMIT = 1000


# Soon after start too: a local app restarts often and may never stay up for six hours.
@periodic("core.sqlite_optimize", every=timedelta(hours=6), first_after=timedelta(minutes=1))
def optimize_sqlite(ctx: SyncCtx) -> None:
    """Keeps SQLite's query planner statistics current (what the SQLite docs advise for
    long-lived connections); cheap when nothing changed. 0x10000 looks at every table, not
    only those the pooled connection it happens to get has queried."""
    if ctx.db.get_bind().dialect.name != "sqlite":
        return
    if OPTIMIZE_ANALYZES_ALL_TABLES:
        ctx.db.execute(text("PRAGMA optimize=0x10002"))
        return
    # Older SQLite: an approximate ANALYZE of everything, which also covers tables added
    # by later migrations. The limit is per connection, and this one goes back to the pool.
    previous = ctx.db.execute(text("PRAGMA analysis_limit")).scalar_one()
    ctx.db.execute(text(f"PRAGMA analysis_limit={ANALYSIS_LIMIT}"))
    try:
        ctx.db.execute(text("ANALYZE"))
    finally:
        ctx.db.execute(text(f"PRAGMA analysis_limit={int(previous)}"))


# --- worker ---------------------------------------------------------------------------------


def _lane(kind: str) -> Lane:
    handler = _handlers.get(kind)
    return handler.lane if handler else "default"


def _kinds(lanes: Iterable[Lane]) -> list[str]:
    wanted = set(lanes)
    return [kind for kind, handler in _handlers.items() if handler.lane in wanted]


def _in_lanes(lanes: frozenset[Lane], kind: Any = None) -> ColumnElement[bool]:
    """Jobs of these lanes (a kind with no handler counts as `default`, as in `_lane`)."""
    if closed := LANES - lanes:
        return (CoreJob.kind if kind is None else kind).not_in(_kinds(closed))
    return true()


def _priority(kind: Any) -> Any:
    ranked = {k: h.priority for k, h in _handlers.items() if h.priority}
    return case(ranked, value=kind, else_=0) if ranked else None


def _behind(lanes: frozenset[Lane], now: datetime) -> ColumnElement[bool]:
    """A job that a running job of the same user and lanes, of a higher priority, holds back:
    the files a sync brings are read after their copies are stored, not while (M00 §3.7)."""
    mine = _priority(CoreJob.kind)
    if mine is None:
        return false()
    other = aliased(CoreJob)
    return (
        select(other.id)
        .where(
            other.status == "running",
            other.lease_expires_at > now,
            other.user_id == CoreJob.user_id,
            _in_lanes(lanes, other.kind),
            _priority(other.kind) > mine,
        )
        .exists()
    )


def _full(now: datetime, runner: JobRunner) -> ColumnElement[bool]:
    """A job of a kind that already runs its `at_once` jobs (checked again as it is taken, in
    the same statement, so two workers never both take the last place)."""
    full: list[ColumnElement[bool]] = []
    for kind, handler in _handlers.items():
        if handler.at_once is None:
            continue
        other = aliased(CoreJob)
        running = (
            select(func.count())
            .select_from(other)
            .where(other.kind == kind, other.status == "running", other.lease_expires_at > now)
            .scalar_subquery()
        )
        limit = handler.at_once
        if callable(limit):
            workers = runner.background if handler.lane == "background" else runner.concurrency
            limit = limit(workers)
        full.append(and_(CoreJob.kind == kind, running >= limit))
    return or_(*full) if full else false()


def _first(
    lanes: frozenset[Lane], due: ColumnElement[bool], several: bool
) -> tuple[Subquery | None, tuple[Any, ...]]:
    """The order `due` jobs of these lanes are taken in (M00 §3.7): higher priority; then, when
    `several` users have due jobs, the one whose last turn in these lanes (the latest
    `claimed_at` of their jobs there) is the oldest, one never served first, so users take
    turns; then the oldest; then the first made. Returns the users' last turns (to outer-join on
    `user_id`; none for a single user) and the order."""
    ranked = {kind: h.priority for kind, h in _handlers.items() if h.priority}
    priority = (case(ranked, value=CoreJob.kind, else_=0).desc(),) if ranked else ()
    if not several:
        return None, (*priority, CoreJob.run_after, CoreJob.id)
    turns = (
        select(CoreJob.user_id.label("user_id"), func.max(CoreJob.claimed_at).label("at"))
        .where(
            CoreJob.user_id.in_(select(CoreJob.user_id).where(due).distinct()),
            CoreJob.claimed_at.is_not(None),
            _in_lanes(lanes),
        )
        .group_by(CoreJob.user_id)
        .subquery("turns")
    )
    return turns, (*priority, turns.c.at.asc().nulls_first(), CoreJob.run_after, CoreJob.id)


async def _ended(state: State, job: CoreJob) -> None:
    """After a write to a job has committed: its progress event, and `core.job.finished` once it
    has ended."""
    await events.dispatch(state, _event(job))
    if job.status in TERMINAL:
        await events.dispatch(state, _finished(job))


def _discard(ctx: SyncCtx) -> None:
    """Roll back `ctx`'s transaction, with the side effects it had queued. The user is read
    again (a rollback expires it), so what runs after (`on_failure`, the job that follows)
    still has `ctx.user_id`."""
    ctx.db.rollback()
    ctx.after_commit.clear()
    if ctx.user is not None:
        ctx.db.refresh(ctx.user)


def _lease_lapsed(now: datetime) -> ColumnElement[bool]:
    """A running job whose worker stopped renewing its lease: from the moment the lease ends,
    as a pending job is due from its `run_after`."""
    return and_(CoreJob.status == "running", CoreJob.lease_expires_at <= now)


_GIVE_UP = or_(CoreJob.cancel_requested, CoreJob.attempts >= CoreJob.max_attempts)


def _end_values(now: datetime) -> dict[str, Any]:
    return {"finished_at": now, "lease_owner": None, "lease_expires_at": None, "dedupe_key": None}


def _cancel_pending(ctx: SyncCtx, job: CoreJob, now: datetime) -> None:
    job.status = "cancelled"
    job.cancel_requested = True
    job.error_code = job.error_params = None
    for key, value in _end_values(now).items():
        setattr(job, key, value)
    ctx.db.flush()


def _run_again(ctx: SyncCtx, job: CoreJob, dedupe_key: str | None) -> None:
    """A job asked for again while it ran (`next_payload`) that has now ended: the one that
    follows it, in the transaction that ends it. Not after a cancel: the user stopped it."""
    handler = _handlers.get(job.kind)
    if job.next_payload is None or job.status not in ("succeeded", "failed") or handler is None:
        return
    try:
        payload = handler.payload_model.model_validate(job.next_payload)
    except ValidationError:
        return
    enqueue(ctx, job.kind, payload, dedupe_key=dedupe_key)


def _backoff(attempts: int) -> timedelta:
    return timedelta(seconds=min(600, 10 * 2 ** (attempts - 1)))


async def _sleep(wake: asyncio.Event, seconds: float) -> None:
    """Waits until `wake` is set or `seconds` pass (patched in tests, which move a frozen clock
    instead of sleeping)."""
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(wake.wait(), seconds)


async def _until_next_beat() -> None:
    """The heartbeat's wait (patched in tests, which beat when they choose)."""
    await asyncio.sleep(LEASE_SECONDS / 3)


# A job's new column values, or a function that gives them when they are written.
type _Values = dict[str, Any] | Callable[[], dict[str, Any]]


@dataclass
class _WorkerPool:
    claiming: asyncio.Lock = field(default_factory=asyncio.Lock)
    sleepers: set[asyncio.Event] = field(default_factory=set[asyncio.Event])
    generation: int = 0


class JobRunner:
    """Workers and the periodic scheduler for one process (`app.state.jobs`)."""

    def __init__(
        self, state: State, concurrency: int = 2, bulk: int = 1, background: int = 1
    ) -> None:
        self.state = state
        # Workers for `default` and `bulk` jobs; bulk ones may hold at most `bulk` of them, so
        # at least one is left for the others (unless there is one).
        self.concurrency = concurrency
        self.bulk = max(1, min(bulk, concurrency - 1))
        self._bulk_running = 0
        # Workers of their own for `background` jobs (they mostly wait on the network): a
        # queue of them never delays the others, however few workers those have.
        self.background = max(1, background)
        self.owner = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"
        self._pools = {FOREGROUND: _WorkerPool(), BACKGROUND: _WorkerPool()}
        self._tasks: list[asyncio.Task[None]] = []
        # The session of each running job's handler (`_update`).
        self._sessions: dict[str, Session] = {}

    @property
    def running(self) -> bool:
        return bool(self._tasks) and not any(t.done() for t in self._tasks)

    def start(self) -> None:
        self._tasks = [
            *(asyncio.create_task(self._work(FOREGROUND)) for _ in range(self.concurrency)),
            *(asyncio.create_task(self._work(BACKGROUND)) for _ in range(self.background)),
            *(asyncio.create_task(self._schedule(t)) for t in _periodic.values()),
        ]

    async def stop(self) -> None:
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []

    def wake(self, lanes: frozenset[Lane] = LANES) -> None:
        """Start one look per affected pool. Each worker that finds work passes it on."""
        for worker_lanes, pool in self._pools.items():
            if worker_lanes & lanes:
                if pool.sleepers:
                    next(iter(pool.sleepers)).set()
                else:
                    # The last free worker might already have read an empty queue.
                    pool.generation += 1

    async def run_until_idle(self) -> None:
        """Run due jobs of every lane one by one until none is left (tests, CLI)."""
        while await self.run_one(LANES):
            pass

    async def _work(self, lanes: frozenset[Lane]) -> None:
        """After a job ends, look again: it may have freed a whole batch (`_behind`, `_full`,
        bulk). If nobody was asleep to take a wake during a look, check again before sleeping."""
        pool = self._pools[lanes]
        wake = asyncio.Event()
        while True:
            generation = pool.generation
            before: datetime = self.state.now()
            try:
                if await self.run_one(lanes):
                    continue
                due = await self._next_due(lanes, before)
            except Exception:  # e.g. the database is busy: try again shortly
                log.exception("job_worker_error")
                await asyncio.sleep(RETRY_SECONDS)
                continue
            if generation != pool.generation:
                continue
            now: datetime = self.state.now()
            seconds = IDLE_SECONDS if due is None else (due - now).total_seconds()
            wake.clear()
            pool.sleepers.add(wake)
            try:
                await _sleep(wake, min(max(seconds, 0.0), IDLE_SECONDS))
            finally:
                pool.sleepers.remove(wake)

    async def _next_due(self, lanes: frozenset[Lane], now: datetime) -> datetime | None:
        """When the next job of these lanes becomes due: the earliest later `run_after` of a
        pending job or end of a running job's lease. Count from before the look, so a deadline
        that passed during it triggers another look at once."""
        later_run = (
            select(func.min(CoreJob.run_after))
            .where(CoreJob.status == "pending", CoreJob.run_after > now, _in_lanes(lanes))
            .scalar_subquery()
        )
        lease_end = (
            select(func.min(CoreJob.lease_expires_at))
            .where(CoreJob.status == "running", CoreJob.lease_expires_at > now, _in_lanes(lanes))
            .scalar_subquery()
        )

        row = await own_session(
            self.state, lambda db: db.execute(select(later_run, lease_end)).one()
        )
        times = [t for t in row if t is not None]
        return min(times) if times else None

    async def _schedule(self, task: PeriodicTask) -> None:
        wait = task.first_after or task.every
        while True:
            await asyncio.sleep(wait.total_seconds())
            wait = task.every
            try:
                await run_periodic(self.state, task.name)
            except Exception:
                log.exception("periodic_task_failed", task=task.name)

    async def run_one(self, lanes: frozenset[Lane] = FOREGROUND) -> bool:
        """Runs one due job of these lanes; False when there is none."""
        # Workers can also finish or hit a deadline together. Serialize only the choice and
        # claim within their pool, so they cannot all pick the same job (or last bulk slot).
        pool = self._pools[FOREGROUND if lanes & FOREGROUND else BACKGROUND]
        async with pool.claiming:
            open_lanes = lanes if self._bulk_running < self.bulk else lanes - {"bulk"}
            job = await self._claim(open_lanes)
            if job is None:
                return False
            lane = _lane(job.kind)
            if lane == "bulk":
                self._bulk_running += 1
        try:
            self.wake(frozenset({lane}))
            await self._execute(job)
            return True
        finally:
            if lane == "bulk":
                self._bulk_running -= 1

    async def _claim(self, lanes: frozenset[Lane] = LANES) -> CoreJob | None:
        now: datetime = self.state.now()
        # A job whose worker died runs again, unless it was asked to stop or is out of attempts:
        # then it ends, each in its own transaction with its `on_failure`.
        lapsed = _lease_lapsed(now)
        due = and_(
            or_(and_(CoreJob.status == "pending", CoreJob.run_after <= now), lapsed),
            _in_lanes(lanes),
            not_(_behind(lanes, now)),
            not_(_full(now, self)),
        )

        def look(db: Session) -> Sequence[Any] | None:
            # Most looks find nothing: check with a read first, so a worker that finds nothing
            # does not take SQLite's write lock.
            if db.scalar(select(CoreJob.id).where(due).limit(1)) is None:
                return None
            return db.execute(select(CoreJob.id, CoreJob.user_id).where(lapsed, _GIVE_UP)).all()

        ending = await own_session(self.state, look)
        if ending is None:
            return None
        for job_id, user_id in ending:
            await self._end_lapsed(job_id, user_id, now)
        # One that could not be ended (its `on_failure` failed) is left for the next look.
        due = and_(due, not_(and_(lapsed, _GIVE_UP)))
        job: CoreJob | None = None
        # The job is chosen with reads, outside SQLite's write lock; taking it only checks it is
        # still due, and one another worker took meanwhile is chosen again.

        def pick(db: Session) -> str | None:
            users = db.scalars(select(CoreJob.user_id).where(due).distinct().limit(2)).all()
            turns, order = _first(lanes, due, len(users) > 1)
            first = select(CoreJob.id).where(due).order_by(*order).limit(1)
            if turns is not None:
                first = first.outerjoin(turns, turns.c.user_id == CoreJob.user_id)
            return db.scalar(first)

        def take(db: Session, job_id: str) -> CoreJob | None:
            job = db.scalar(
                update(CoreJob)
                .where(CoreJob.id == job_id, due)
                .values(
                    status="running",
                    attempts=CoreJob.attempts + 1,
                    lease_owner=self.owner,
                    lease_expires_at=now + timedelta(seconds=LEASE_SECONDS),
                    started_at=func.coalesce(CoreJob.started_at, now),
                    claimed_at=now,
                )
                .returning(CoreJob)
            )
            db.commit()
            return job

        for _ in range(CLAIM_TRIES):
            if (job_id := await own_session(self.state, pick)) is None:
                return None
            job = await own_session(self.state, take, job_id)
            if job is not None:
                await events.dispatch(self.state, _event(job))
                return job
        return None

    async def _end_lapsed(self, job_id: str, user_id: str, now: datetime) -> None:
        """End a job whose worker died: cancelled if asked, else failed. Its `on_failure` runs in
        the same transaction; if that fails, the job stays as it was and the next look retries."""

        def end(ctx: SyncCtx) -> CoreJob | None:
            key = ctx.db.scalar(select(CoreJob.dedupe_key).where(CoreJob.id == job_id))
            row = ctx.db.scalar(
                update(CoreJob)
                .where(CoreJob.id == job_id, _lease_lapsed(now), _GIVE_UP)
                .values(
                    status=case((CoreJob.cancel_requested, "cancelled"), else_="failed"),
                    error_code=case(
                        (CoreJob.cancel_requested, None), else_="core.job_lease_expired"
                    ),
                    **_end_values(now),
                )
                .returning(CoreJob)
            )
            if row is None:  # another worker ended it first
                return None
            _on_failure(ctx, row)
            _run_again(ctx, row, key)
            ctx.db.commit()
            return row

        try:
            async with system_ctx(self.state, user_id) as ctx:
                row = await ctx.run(end)
        except Exception:
            log.exception("job_on_failure_failed", job_id=job_id)
            return
        if row is None:
            return
        await run_after_commit(ctx)
        await _ended(self.state, row)

    def _mine(self, job_id: str) -> ColumnElement[bool]:
        return and_(
            CoreJob.id == job_id, CoreJob.lease_owner == self.owner, CoreJob.status == "running"
        )

    def _write(self, job_id: str, values: _Values, db: Session) -> CoreJob | None:
        """Update a job this worker still holds, in `db`'s transaction; None if the lease was
        lost. Values given as a function are taken as they are written."""
        if callable(values):
            values = values()
        stmt = update(CoreJob).where(self._mine(job_id)).values(**values).returning(CoreJob)
        return db.scalar(stmt)

    async def _update(self, job_id: str, values: _Values) -> CoreJob | None:
        """`_write` of progress or the lease: in a short transaction of its own, or in the
        handler's transaction while that holds the write lock (`where_locked`), where it
        commits with the handler's work. A transaction of its own would wait for the
        handler's lock: 5 s, then "database is locked", failing the job (a stage reported
        after a write) or dropping the beat."""
        write = partial(self._write, job_id, values)
        return await where_locked(self.state, self._sessions.get(job_id), write)

    def _lease(self) -> dict[str, Any]:
        # From when it is written: the beat may have waited for the handler's turn meanwhile.
        return {"lease_expires_at": self.state.now() + timedelta(seconds=LEASE_SECONDS)}

    async def _heartbeat(self, job_id: str) -> None:
        while True:
            await _until_next_beat()
            try:
                await self._update(job_id, self._lease)
            except Exception:  # e.g. database busy: try again next beat
                log.exception("job_heartbeat_failed", job_id=job_id)

    async def _execute(self, job: CoreJob) -> None:
        heartbeat = asyncio.create_task(self._heartbeat(job.id))
        try:
            with job_span(job.kind):
                row = await self._run_handler(job)
        finally:
            heartbeat.cancel()
            # Waits for it to end (it may be writing the lease) without awaiting it: its own
            # CancelledError is not ours, and suppressing it would also swallow a stop that
            # comes during the wait, leaving this worker running.
            await asyncio.wait([heartbeat])
            self._sessions.pop(job.id, None)
        if row is not None:
            await _ended(self.state, row)

    async def _run_handler(self, job: CoreJob) -> CoreJob | None:
        handler = _handlers.get(job.kind)

        def end() -> dict[str, Any]:
            # When the job ended, not when it started: the status bar times "done" from it.
            return _end_values(self.state.now())

        if handler is None:
            return await self._update(
                job.id, {"status": "failed", "error_code": "core.job_unknown_kind", **end()}
            )

        last = job

        async def report(values: dict[str, Any]) -> None:
            nonlocal last
            row = await self._update(job.id, values)
            if row is not None:
                last = row
                await events.dispatch(self.state, _event(row))

        async def notify() -> None:
            # What it waits for changed: the last progress again, without a write.
            await events.dispatch(self.state, _event(last))

        try:
            payload = handler.payload_model.model_validate(job.payload)
        except ValidationError:
            # Retrying cannot fix a payload that does not match its model.
            log.warning("job_payload_invalid", job_id=job.id, kind=job.kind)
            return await self._update(
                job.id, {"status": "failed", "error_code": "common.validation", **end()}
            )

        def finish(sync: SyncCtx, values: dict[str, Any], discard: bool = False) -> CoreJob | None:
            # The job's new state, a failed or cancelled job's `on_failure`, and (on success) the
            # handler's writes commit together, so the module's copy never outlives the job. If
            # `on_failure` raises, nothing commits: the lease lapses and the sweep ends the job.
            # After a failure the handler's writes are rolled back first (`discard`).
            if discard:
                _discard(sync)
            row = self._write(job.id, values, sync.db)
            if row is None:
                _discard(sync)  # lease lost: another worker owns the job now
                return None
            if row.status == "pending" and row.cancel_requested:
                # Stop arrived during the attempt. Check under the same lock as the retry
                # write, so it cannot sit in backoff or start another download.
                _cancel_pending(sync, row, self.state.now())
            _on_failure(sync, row)
            _run_again(sync, row, job.dedupe_key)
            sync.db.commit()
            return row

        async with system_ctx(self.state, job.user_id) as base:
            ctx = JobCtx(
                **{f: getattr(base, f) for f in Ctx.__dataclass_fields__},
                job_id=job.id,
                lease_owner=self.owner,
                stages=handler.stages,
                progress_hook=report,
            )
            self._sessions[job.id] = ctx.db
            try:
                token = _running.set(_Running(job.id, notify, handler.lane))
                try:
                    result = await handler.fn(ctx, payload)
                finally:
                    _running.reset(token)
                    _waits.pop(job.id, None)
            except JobCancelled:
                row = await ctx.run(finish, {"status": "cancelled", **end()}, discard=True)
            except Exception as exc:
                if isinstance(exc, AppError):
                    error = {"error_code": exc.code, "error_params": exc.params}
                    transient = isinstance(exc, RetryJob)
                else:
                    log.exception("job_failed", job_id=job.id, kind=job.kind, attempt=job.attempts)
                    error = {"error_code": "common.internal", "error_params": None}
                    transient = True
                if not transient or job.attempts >= job.max_attempts:
                    row = await ctx.run(
                        finish, {"status": "failed", **error, **end()}, discard=True
                    )
                else:
                    delay = _backoff(job.attempts)
                    if isinstance(exc, RetryJob):
                        seconds = exc.params.get("retry_after")
                        if isinstance(seconds, int) and seconds > 0:
                            delay = max(delay, timedelta(seconds=min(seconds, 86400)))
                    retry = {
                        "status": "pending",
                        # From the failure, not the start: a long run still waits its backoff.
                        "run_after": self.state.now() + delay,
                        "lease_owner": None,
                        "lease_expires_at": None,
                    }
                    if not isinstance(exc, RetryJob):
                        # Running again after a crash reads everything afresh.
                        retry["next_payload"] = None
                    row = await ctx.run(finish, {**retry, **error}, discard=True)
            else:
                # Success commits together with the handler's own writes.
                row = await ctx.run(
                    finish,
                    {
                        "status": "succeeded",
                        "progress": 100,
                        "result": result.model_dump(mode="json"),
                        "error_code": None,
                        "error_params": None,
                        **end(),
                    },
                )
        await run_after_commit(ctx)
        return row


# --- capabilities ---------------------------------------------------------------------------


class JobRef(BaseModel):
    job_id: str = Field(description="Job id, as returned when the job was started.")


class JobListInput(BaseModel):
    status: JobStatus | None = Field(default=None, description="Only jobs in this state.")
    kind: str | None = Field(default=None, description="Only jobs of this kind, e.g. files.parse.")
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page.")
    limit: Annotated[int, Field(ge=1, le=100)] = Field(default=20, description="Page size.")
    with_active: bool = Field(
        default=False,
        description="Also every pending or running job however old (first page only), so a list "
        "of the newest jobs never misses one still in progress.",
    )


class JobPage(BaseModel):
    items: list[JobOut]
    next_cursor: str | None


def _own_job(ctx: SyncCtx, job_id: str) -> CoreJob:
    job = ctx.db.scalar(select(CoreJob).where(CoreJob.id == job_id, CoreJob.user_id == ctx.user_id))
    if job is None:
        raise not_found("job", job_id)
    return job


# What agents get back (M00 §3.6): no retry bookkeeping or timestamps.
_JOB_FIELDS = (
    "id", "kind", "status", "progress", "step", "step_current", "step_total", "result",
    "error_code", "error_params",
)  # fmt: skip


@capability(
    name="core.job.get",
    summary="Get the state and progress of a background job.",
    description="""Use to check on a long-running operation (file parsing, imports, syncs) that
another capability started and returned a job id for.""",
    effect="read",
    http=Http("GET", "/jobs/{job_id}"),
    tags=("jobs",),
    agent_output_fields=_JOB_FIELDS,
)
def job_get(ctx: SyncCtx, inp: JobRef) -> JobOut:
    return JobOut.of(_own_job(ctx, inp.job_id))


@capability(
    name="core.job.list",
    summary="List the user's background jobs, newest first.",
    description="""Use to find recent or running background operations and their outcome.
Do not use to read the data a job produced; use the capability of the module that owns it.""",
    effect="read",
    http=Http("GET", "/jobs"),
    tags=("jobs",),
    agent_output_fields=(*(f"items.{f}" for f in _JOB_FIELDS), "next_cursor"),
)
def job_list(ctx: SyncCtx, inp: JobListInput) -> JobPage:
    query = select(CoreJob).where(CoreJob.user_id == ctx.user_id)
    if inp.status is not None:
        query = query.where(CoreJob.status == inp.status)
    if inp.kind is not None:
        query = query.where(CoreJob.kind == inp.kind)
    elif unlisted := [h.kind for h in _handlers.values() if not h.listed]:
        query = query.where(CoreJob.kind.not_in(unlisted))
    if inp.cursor is not None:
        query = query.where(CoreJob.id < inp.cursor)
    rows = ctx.db.scalars(query.order_by(CoreJob.id.desc()).limit(inp.limit + 1)).all()
    items = [JobOut.of(r) for r in rows[: inp.limit]]
    next_cursor = items[-1].id if len(rows) > inp.limit else None
    if inp.with_active and inp.cursor is None and next_cursor is not None:
        older = ctx.db.scalars(
            query.where(CoreJob.id < next_cursor, CoreJob.status.in_(("pending", "running")))
            .order_by(CoreJob.id.desc())
            .limit(100)
        )
        items += [JobOut.of(r) for r in older]
    return JobPage(items=items, next_cursor=next_cursor)


def withdraw(ctx: SyncCtx, job_ids: Sequence[str]) -> None:
    """Jobs not started yet that a newer one replaces (the work they would do is queued again):
    they end `cancelled` without their `on_failure`, which would record a stop nobody asked
    for. One a worker claimed meanwhile is left to run: the update only ends jobs still pending
    when it runs, whatever the caller read before."""
    if not job_ids:
        return
    ended = list(
        ctx.db.scalars(
            update(CoreJob)
            .where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.id.in_(list(job_ids)),
                CoreJob.status == "pending",
            )
            .values(status="cancelled", **_end_values(ctx.now))
            .returning(CoreJob.id),
            execution_options={"synchronize_session": False},
        )
    )
    if not ended:
        return
    for job in ctx.db.scalars(
        select(CoreJob).where(CoreJob.id.in_(ended)).execution_options(populate_existing=True)
    ):
        events.publish(ctx, JOB_PROGRESS, _event(job).data)
        events.publish(ctx, JOB_FINISHED, _finished(job).data)


@capability(
    name="core.job.cancel",
    summary="Cancel a pending or running background job.",
    description="""Use when the user wants to stop a background operation. A running job stops at
its next checkpoint, so it may still finish. Cancelling a finished job changes nothing.""",
    effect="write",
    http=Http("POST", "/jobs/{job_id}/cancel"),
    tags=("jobs",),
    agent_output_fields=("id", "kind", "status", "cancel_requested"),
)
def job_cancel(ctx: SyncCtx, inp: JobRef) -> JobOut:
    job = _own_job(ctx, inp.job_id)
    if job.status == "pending":
        _cancel_pending(ctx, job, ctx.now)
        _on_failure(ctx, job)
        events.publish(ctx, JOB_PROGRESS, _event(job).data)
        events.publish(ctx, JOB_FINISHED, _finished(job).data)
    elif job.status == "running":
        job.cancel_requested = True
        ctx.db.flush()
        events.publish(ctx, JOB_PROGRESS, _event(job).data)
    return JobOut.of(job)
