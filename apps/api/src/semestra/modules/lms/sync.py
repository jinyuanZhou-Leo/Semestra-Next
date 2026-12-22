"""Background sync of linked courses (M09 §4.1).

One job per course, `lms.course.sync`, runs the registered stages in order (course details,
assignments, announcements; the file sync adds its own). Each stage reads the platform first and
then writes in a transaction of its own, so a failing stage leaves what went wrong in
`LmsCourseLink.sync_problems` (Semestra's own problems) or `area_reads` (the platform's answers,
M09 表 5c) and the next one still runs. A part failing stops only that part (M09 table 5b): each
item a stage writes is written on its own (`one_item`), values its items share are worked out
once and fail only the items that use them (`Shared`). Only the course itself not read, or an
answer about the account or the connection (`STOPPING`), ends the run. When all have run the
link's `synced_at` moves on and `lms.course.synced` says what the run did, for notifications
(M18) and the app's status line.

Jobs are queued by the scheduler (`lms.sync_due`, every few minutes: courses whose last sync is
older than the account's interval, `lms.sync_every`), when the app opens a Program whose courses
were not synced lately, and when the user asks. The server's shortest interval
(`lms_sync_min_interval`) holds for the first two; asking again within `COOLDOWN` of a course's
last sync does nothing, unless that sync had a problem of Semestra's. A course whose last round
left parts or items unread for a while (`passing`: rate limited, not answered) is tried again
sooner, waiting longer the longer they stay unread (`rules.next_sync`). Jobs run in the
`background` lane, on workers of their own, so a long queue of them never delays the jobs a user
waits on. Only synced courses of a running, upcoming or recent term are synced, and only for
accounts used in the last weeks; a returning user's courses sync when the app opens.
"""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable, Generator, Iterable, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Protocol

import structlog
from pydantic import BaseModel
from sqlalchemy import ColumnElement, func, or_, select, update
from sqlalchemy.orm import Mapped
from starlette.datastructures import State

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.core.jobs import CoreJob, JobCtx, enqueue_many, job_handler, periodic
from semestra.modules.academics import service as academics
from semestra.modules.auth import service as auth
from semestra.modules.lms import rules
from semestra.modules.lms.answers import BUG, STOPPING
from semestra.modules.lms.connection import calls, link_rows
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAssignment,
    LmsCalendarEvent,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsItemCheck,
    LmsMaterial,
)
from semestra.modules.lms.providers import Call, prefetch
from semestra.modules.lms.settings import account, floor, interval
from semestra.modules.lms.sync_round import SyncRound
from semestra.modules.notifications import service as notifications

log = structlog.get_logger()

JOB = "lms.course.sync"
SYNCED = "lms.course.synced"
# The status line and panel of a Program refetch on it (enqueued, finished, decided).
UPDATED = "lms.sync.updated"
events.coalesce(UPDATED)
# The mirror of a course's assignments (or what is held for its objects) changed:
# `{course_id, program_id}`. What shows assignments reads again.
ASSIGNMENTS_UPDATED = "lms.assignments.updated"
events.coalesce(ASSIGNMENTS_UPDATED)
# Grades come in a while after a term's last day (the final exam), so a term that ended within
# this is still synced.
RECENT = timedelta(days=30)
# Accounts not used for this long are not synced on a schedule (opening the app syncs them),
# unless they hear of the platform's news by notification (final grades come out after the
# term, when students rarely open the app).
INACTIVE = timedelta(days=14)
# Opening a Program syncs its courses not synced for this long (or the server's shortest
# interval, when longer).
ON_OPEN = timedelta(minutes=30)
# "Sync now" leaves out a course synced this recently (unless that sync failed).
COOLDOWN = timedelta(minutes=1)
# The scheduler's round, and how many courses one round queues (the rest wait for the next).
TICK = timedelta(minutes=5)
PER_TICK = 20


@dataclass
class Applied:
    """A field the stage changed on a Semestra object (`LmsSyncChange`)."""

    change_id: str
    # The assignment it is about (`LmsImportedRef`): names repeat within a course.
    ref_id: str
    name: str
    field: str
    # The assignment's id on the platform: what opens it in the app.
    external_id: str


@dataclass
class Notice:
    """Something new on the platform worth telling (an announcement, a course material)."""

    kind: str
    external_id: str
    title: str
    # The course file it came in as (a material).
    item_id: str | None = None


@dataclass
class Skipped:
    """An item the stage could not write this round (M09 table 5b, rows 6-7): left as it was,
    tried again next round."""

    kind: str
    external_id: str
    code: str
    title: str | None = None


@dataclass
class StageResult:
    applied: list[Applied] = field(default_factory=lambda: [])
    # Items waiting for the user: new ones, conflicts, items gone from the platform.
    pending: int = 0
    notices: list[Notice] = field(default_factory=lambda: [])
    skipped: list[Skipped] = field(default_factory=lambda: [])


@dataclass
class Item:
    """One item being written (`one_item`): `ok` once its writes are in."""

    ok: bool = False


@contextmanager
def one_item(
    ctx: SyncCtx,
    link: LmsCourseLink,
    result: StageResult,
    kind: str,
    external_id: str,
    title: str | None = None,
) -> Generator[Item]:
    """Writes one item of a stage on its own (M09 table 5b, row 7): in a savepoint that, when
    the block raises, takes back its writes and the events it queued (`events.savepoint`), notes
    it in `result.skipped` and goes on with the next item. An answer about the account or the
    connection (`STOPPING`) still ends the stage. What the block learns for the stage (its
    notices, counts) it adds once `item.ok`. `title` names it to the user when it fails (M09
    表 5c, row 4). Called after `hold`, which begins the transaction."""
    item = Item()
    course_id = link.course_id  # what the block changed goes back expired: not read after
    try:
        with events.savepoint(ctx):
            yield item
    except AppError as exc:
        if exc.code in STOPPING:
            raise
        code = exc.code
    except Exception:
        code = "common.internal"
    else:
        item.ok = True
        return
    _skipped(ctx, link, result, course_id, kind, external_id, title, code)


def _skipped(
    ctx: SyncCtx,
    link: LmsCourseLink,
    result: StageResult,
    course_id: str,
    kind: str,
    external_id: str,
    title: str | None,
    code: str,
) -> None:
    log.error(
        "lms.sync_item_failed",
        exc_info=True,
        course_id=course_id,
        kind=kind,
        external_id=external_id,
        code=code,
        request_id=ctx.request_id,
    )
    result.skipped.append(Skipped(kind, external_id, code, title))
    # What the block changed of the link went back with it: read again as committed.
    ctx.db.refresh(link)


class Shared[T]:
    """A value the items of a stage share, worked out without reading the platform (the
    Program's time zone, the assignment group weights, a setting): on first use, inside the item
    that needs it, once a round. When working it out fails, each item that uses it fails with
    the same error (M09 table 5b, row 6); the items that don't go on."""

    def __init__(self, make: Callable[[SyncCtx], T]) -> None:
        self._make = make
        self._value: T | None = None
        self._done = False
        self._error: BaseException | None = None

    def get(self, ctx: SyncCtx) -> T:
        if self._error is not None:
            raise self._error
        if not self._done:
            try:
                self._value = self._make(ctx)
            except Exception as exc:
                self._error = exc
                raise
            self._done = True
        return self._value  # type: ignore[return-value]


class Listed(Protocol):
    """An item of a list a stage mirrors (`mirror`)."""

    @property
    def external_id(self) -> str: ...
    @property
    def title(self) -> str: ...
    @property
    def web_url(self) -> str | None: ...


class Kept(Protocol):
    """A stored row of a list a stage mirrors (`mirror`)."""

    title: Mapped[str]


async def cleaned[T: Listed](
    b: Bound, items: Sequence[T], course: str, html: Callable[[T], str | None]
) -> dict[str, str | Exception | None]:
    """The HTML of the listed items, cleaned (`Bound.clean`) before the stage takes the write
    lock: cleaning is the slowest part of writing one, and nothing else waits on it out here.
    One that fails to clean fails only its item: its writer raises what it got
    (`cleaned_html`)."""

    def run() -> dict[str, str | Exception | None]:
        out: dict[str, str | Exception | None] = {}
        for item in items:
            try:
                out[item.external_id] = b.clean(html(item), item.web_url, course)
            except Exception as exc:
                out[item.external_id] = exc
        return out

    # In a worker thread: neither the write lock nor the event loop waits on it.
    return await asyncio.to_thread(run)


def cleaned_html(html: dict[str, str | Exception | None], external_id: str) -> str | None:
    """An item's cleaned HTML (`cleaned`); what cleaning it raised, raised in its own item."""
    value = html.get(external_id)
    if isinstance(value, Exception):
        raise value
    return value


def mirror[T: Listed, R: Kept](
    ctx: SyncCtx,
    link: LmsCourseLink,
    result: StageResult,
    kind: str,
    found: Iterable[T],
    rows: Mapping[str, R],
    write: Callable[[T, R | None], tuple[bool, list[Notice]]],
    gone: Callable[[set[str]], Iterable[str]],
    drop: Callable[[R], None],
) -> bool:
    """Keeps the stored rows of a list (`rows`, by platform id) as the platform has it: writes
    each listed item once (`write`: whether it changed, what to tell of it), then drops the
    stored ones `gone(listed ids)` says are gone from the platform, each in an item of its own
    (`one_item`). Whether anything changed. Called after `hold`."""
    changed = False
    seen: set[str] = set()
    for x in found:
        if not x.external_id or x.external_id in seen:
            continue
        seen.add(x.external_id)
        with one_item(ctx, link, result, kind, x.external_id, x.title) as item:
            wrote, news = write(x, rows.get(x.external_id))
        if item.ok:
            changed |= wrote
            result.notices += news
    for external_id in gone(seen):
        if (row := rows.get(external_id)) is None or external_id in seen:
            continue
        with one_item(ctx, link, result, kind, external_id, row.title) as item:
            drop(row)
            ctx.db.flush()
        changed |= item.ok
    return changed


StageRun = Callable[[Ctx, LmsCourseLink, Bound, SyncRound], Awaitable[StageResult]]
StageEnabled = Callable[[SyncCtx, LmsCourseLink, Bound], bool]
# The provider reads a stage will make for a course (`Call`), made ahead of it (`_prefetch`).
StageReads = Callable[[LmsCourseLink, Bound, SyncRound], Sequence[Call]]


@dataclass(frozen=True)
class SyncStage:
    name: str
    order: int
    run: StageRun
    enabled: StageEnabled | None = None
    # The parts of the course the stage reads (`LmsCourseLink.area_reads`, M09 表 5c): a round
    # in which it raises, or that ends before it, records them `unavailable`.
    parts: tuple[str, ...] = ()
    reads: StageReads | None = None


_stages: dict[str, SyncStage] = {}


def register_sync_stage(
    name: str,
    run: StageRun,
    *,
    order: int,
    enabled: StageEnabled | None = None,
    parts: Sequence[str] = (),
    reads: StageReads | None = None,
) -> None:
    """Adds a stage to every course sync. `run(ctx, link, b, round)` reads the platform through
    the round (`SyncRound.area`, `.judge`, `.read_many`), then writes in `ctx`'s transaction
    (committed after it returns; rolled back if it raises), taking the write lock with `hold`
    before it reads what it compares, and saving what it read with `round.save`. When it raises,
    its `parts` are recorded unread and the other stages still run (M09 table 5b);
    `enabled(ctx, link, b)` skips the stage for a course (its settings, the provider's
    features), and its parts with it. `reads(link, b, round)` names the provider reads the
    stage makes of every course (its lists, `Call`): once the course is read, those of all the
    stages are made side by side, and each stage is given its answers as it asks (`_prefetch`)."""
    if name in _stages:
        raise ValueError(f"duplicate sync stage {name!r}")
    _stages[name] = SyncStage(name, order, run, enabled, tuple(parts), reads)


def hold(ctx: SyncCtx, link: LmsCourseLink, *also: object) -> None:
    """Takes the database's write lock for the rest of `ctx`'s transaction, so that what is read
    next stays as read until it commits. SQLite (pysqlite) opens a transaction only at the first
    write, so a sync stage and the user's answer about the same course could each read before
    the other's commit and then write over it. A stage calls it after reading the platform (not
    before: the lock would stop every write while it waits on the network), the user's answers
    before reading what they change.

    Rows the session read before the lock may have changed since; once it is held, every row
    the session has is marked to be read again on its next use (in this thread), so code after
    `hold` never compares against a copy from before the lock. Writes made before it are
    flushed first. `link`, and the rows in `also` the caller goes on using without querying them
    again (the connection, `Bound.row`), are read again at once, not on first use inside an
    item's savepoint."""
    ctx.db.execute(
        update(LmsCourseLink)
        .where(LmsCourseLink.id == link.id)
        .values(updated_at=LmsCourseLink.updated_at)
    )
    ctx.db.expire_all()
    for row in (link, *also):
        ctx.db.refresh(row)


def stages() -> list[SyncStage]:
    return sorted(_stages.values(), key=lambda s: s.order)


class SyncPayload(BaseModel):
    course_id: str
    manual: bool = False
    # Only these stages (by name); None runs them all.
    stages: list[str] | None = None


class SyncOutcome(BaseModel):
    course_id: str
    applied: int = 0
    pending: int = 0
    errors: dict[str, str] = {}


class _Unlinked(Exception):
    """The course was unlinked or paused since the job was queued."""


# Not in the status bar's job list: the sync has its own status line (M09 §4.1).
@job_handler(JOB, stages=[("syncing", 1)], max_attempts=1, lane="background", listed=False)
async def sync_job(ctx: JobCtx, payload: SyncPayload) -> SyncOutcome:
    async def progress(done: int, total: int) -> None:
        await ctx.stage("syncing", current=done, total=total)

    return await sync_course(
        ctx.state, ctx.user_id, payload.course_id, payload.manual, progress, payload.stages
    )


async def sync_course(
    state: State,
    user_id: str,
    course_id: str,
    manual: bool = False,
    progress: Callable[[int, int], Awaitable[None]] | None = None,
    only: Sequence[str] | None = None,
) -> SyncOutcome:
    """Runs every stage for one course (or `only` these), each in a transaction of its own.
    Its provider calls share their answers (`calls.shared_reads`)."""
    with calls.shared_reads():
        return await _round(state, user_id, course_id, manual, progress, only)


async def _round(
    state: State,
    user_id: str,
    course_id: str,
    manual: bool,
    progress: Callable[[int, int], Awaitable[None]] | None,
    only: Sequence[str] | None,
) -> SyncOutcome:
    todo = [s for s in stages() if only is None or s.name in only]
    this_round = SyncRound()
    results: list[StageResult] = []
    # Semestra's own problems, by stage (M09 表 5c, `sync_problems`).
    problems: dict[str, dict[str, Any]] = {}
    # Stages that raised, with the code: their parts were not read this round.
    failed: dict[str, AppError] = {}
    ran: set[str] = set()
    off: set[str] = set()
    # What ended the round before its last stage (M09 table 5b, rows 1-2).
    ended: AppError | None = None
    for n, stage in enumerate(todo):
        if progress is not None:
            await progress(n, len(todo))
        request_id = ""

        async def run(sys: Ctx, stage: SyncStage = stage) -> None:
            nonlocal request_id
            request_id = sys.request_id
            linked = await sys.run(_linked, course_id, [stage])
            if linked is None:
                raise _Unlinked
            link, b, enabled = linked
            if not enabled:
                off.add(stage.name)
                return
            this_round.begin(sys.now)
            ran.add(stage.name)
            reads, items = len(this_round.bug_reads), len(this_round.bug_items)
            # Its logs carry the run's id, which the panel shows (M09 表 5c, rows 2-4).
            with structlog.contextvars.bound_contextvars(request_id=sys.request_id):
                result = await stage.run(sys, link, b, this_round)
            results.append(result)
            problem = _problem(
                result.skipped,
                this_round.bug_reads[reads:],
                this_round.bug_items[items:],
                sys.request_id,
            )
            if problem is not None:
                problems[stage.name] = problem
            if result.skipped:
                this_round.unkept(stage.parts)

        try:
            await run_as_system(state, user_id, run)
        except _Unlinked:
            return SyncOutcome(course_id=course_id)
        except AppError as exc:
            failed[stage.name] = exc
            if rules.sync_reason(exc.code) == "ours":
                log.error(
                    "lms.sync_stage_failed",
                    stage=stage.name,
                    course_id=course_id,
                    code=exc.code,
                    request_id=request_id,
                )
                problems[stage.name] = {"code": exc.code, "request_id": request_id}
            if stage.name == "course" or exc.code in STOPPING:
                # The course itself could not be read (M09 table 5b, row 1), or the account or the
                # connection answered (row 2): the stages left would only be refused.
                ended = exc
        except Exception:
            log.exception(
                "lms.sync_stage_failed",
                stage=stage.name,
                course_id=course_id,
                request_id=request_id,
            )
            failed[stage.name] = AppError(BUG, 500)
            problems[stage.name] = {"code": BUG, "request_id": request_id}
            if stage.name == "course":
                ended = failed[stage.name]
        if stage.name in failed:
            this_round.unkept(stage.parts)
        if ended is not None:
            if stage.name in problems:
                problems[stage.name]["ended"] = True
            break
        if n == 0 and stage.name == "course" and stage.name in ran:
            await _prefetch(state, user_id, course_id, todo[1:], this_round)
    outcome = SyncOutcome(
        course_id=course_id,
        applied=sum(len(r.applied) for r in results),
        pending=sum(r.pending for r in results),
        errors={stage: p["code"] for stage, p in problems.items()},
    )

    def finish(sys: SyncCtx) -> None:
        link = link_rows.link_row(sys, course_id)
        if link is None:
            return
        if only is None:
            link.synced_at = sys.now
        # The parts read this round, then those of the stages that raised or that the round
        # never reached (the course could not be read, the account or the connection answered):
        # not read this round, for the reason that stopped them (M09 表 5c). A stage that is off
        # for the course reads nothing and leaves its parts as they were.
        this_round.save(sys, link, [])
        if ended is not None:
            off.update(_off(sys, link, [s for s in todo if s.name not in ran | off]))
        reads = dict(link.area_reads)
        for stage in todo:
            exc = failed.get(stage.name) or (ended if stage.name not in ran | off else None)
            if exc is None:
                continue
            retry = exc.params.get("retry_after")
            for part in stage.parts:
                reads[part] = rules.area_entry(
                    reads.get(part),
                    "unavailable",
                    sys.now,
                    exc.code,
                    float(retry) if isinstance(retry, int | float) else None,
                    exc.params,
                )
        if reads != link.area_reads:
            link.area_reads = reads
        _name_items(sys, link, problems)
        # A round of some stages only says nothing new of the others.
        names = {s.name for s in todo}
        kept = {k: v for k, v in link.sync_problems.items() if k not in names}
        link.sync_problems = problems if only is None else {**kept, **problems}
        events.publish(
            sys,
            SYNCED,
            {
                "course_id": course_id,
                "program_id": link.program_id,
                "manual": manual,
                "applied": [
                    {
                        "change_id": a.change_id,
                        "ref_id": a.ref_id,
                        "name": a.name,
                        "field": a.field,
                        "external_id": a.external_id,
                    }
                    for r in results
                    for a in r.applied
                ],
                "notices": [
                    {
                        "kind": x.kind,
                        "external_id": x.external_id,
                        "title": x.title,
                        "item_id": x.item_id,
                    }
                    for r in results
                    for x in r.notices
                ],
                "pending": outcome.pending,
                "errors": outcome.errors,
            },
        )
        events.publish(sys, UPDATED, {"program_id": link.program_id})

    await run_as_system(state, user_id, finish)
    return outcome


async def _prefetch(
    state: State, user_id: str, course_id: str, todo: Sequence[SyncStage], this_round: SyncRound
) -> None:
    """The lists the stages left will read, read side by side now (through the connection's
    gate), each stage then given its answers as it asks (`providers.round_shared`). Only how
    soon they are read changes: what this fails to read, a stage reads itself, and its answer
    or error counts as it always does (M09 table 5b)."""

    async def run(sys: Ctx) -> None:
        linked = await sys.run(_linked, course_id, [s for s in todo if s.reads is not None])
        if linked is None:
            return
        link, b, enabled = linked
        ahead: list[Call] = []
        for stage in enabled:
            assert stage.reads is not None
            ahead += stage.reads(link, b, this_round)
        if not ahead:
            return
        with contextlib.suppress(AppError):
            await calls.call(sys, b, lambda i: prefetch(i, b.provider, b.cfg, b.creds, ahead))

    try:
        await run_as_system(state, user_id, run)
    except Exception:
        # Ahead of time only: the stages read what this did not.
        log.warning("lms.sync_prefetch_failed", course_id=course_id, exc_info=True)


def _linked(
    ctx: SyncCtx, course_id: str, stages: Sequence[SyncStage]
) -> tuple[LmsCourseLink, Bound, list[SyncStage]] | None:
    """The course's link and its bound connection while the link syncs, with those of `stages`
    that are on for the course."""
    link = link_rows.link_row(ctx, course_id)
    if link is None or not link.sync_enabled:
        return None
    b = calls.bound(ctx, calls.get_connection_row(ctx, link.connection_id))
    return link, b, [s for s in stages if s.enabled is None or s.enabled(ctx, link, b)]


def _problem(
    skipped: Sequence[Skipped],
    reads: Sequence[str],
    items: Sequence[tuple[str, str]],
    request_id: str,
) -> dict[str, Any] | None:
    """A stage's problems of Semestra's own this round (M09 表 5c, rows 3-4): the items it could
    not write, the items and the parts it could not read for a bug in the provider."""
    listed = [
        {"kind": x.kind, "external_id": x.external_id, "title": x.title, "code": x.code}
        for x in skipped
    ]
    written = {(x.kind, x.external_id) for x in skipped}
    listed += [
        {"kind": kind, "external_id": ext, "title": None, "code": BUG}
        for kind, ext in items
        if (kind, ext) not in written
    ]
    if not listed and not reads:
        return None
    code = listed[0]["code"] if listed else BUG
    return {"code": code, "request_id": request_id, "items": listed, "reads": list(reads)}


def _off(ctx: SyncCtx, link: LmsCourseLink, unreached: Sequence[SyncStage]) -> set[str]:
    """Of the stages a round never reached, those off for the course: they would have read
    nothing. Told without reading the platform; when the connection can't be bound (no
    credentials), none is known to be off."""
    if not unreached:
        return set()
    try:
        b = calls.bound(ctx, calls.get_connection_row(ctx, link.connection_id))
    except AppError:
        return set()
    return {s.name for s in unreached if s.enabled is not None and not s.enabled(ctx, link, b)}


def _name_items(ctx: SyncCtx, link: LmsCourseLink, problems: dict[str, dict[str, Any]]) -> None:
    """Names the items of `problems` that their stage did not (read on their own and not
    written): as Semestra keeps them."""
    wanted = [item for p in problems.values() for item in p.get("items") or [] if not item["title"]]
    if not wanted:
        return
    names: dict[tuple[str, str], str] = {}
    by_kind: dict[str, list[str]] = {}
    for item in wanted:
        by_kind.setdefault(item["kind"], []).append(item["external_id"])
    for kind, ids in by_kind.items():
        if kind == "assignment":
            for row in ctx.db.scalars(
                select(LmsAssignment).where(
                    LmsAssignment.link_id == link.id, LmsAssignment.external_id.in_(ids)
                )
            ):
                names[(kind, row.external_id)] = str(row.assignment.get("name") or "")
            for ref in ctx.db.scalars(
                select(LmsImportedRef).where(
                    LmsImportedRef.link_id == link.id, LmsImportedRef.external_id.in_(ids)
                )
            ):
                names.setdefault((kind, ref.external_id), str(ref.snapshot.get("title") or ""))
        elif kind == "announcement":
            for a in ctx.db.scalars(
                select(LmsAnnouncement).where(
                    LmsAnnouncement.link_id == link.id, LmsAnnouncement.external_id.in_(ids)
                )
            ):
                names[(kind, a.external_id)] = a.title
        elif kind == "calendar_event":
            for e in ctx.db.scalars(
                select(LmsCalendarEvent).where(
                    LmsCalendarEvent.link_id == link.id, LmsCalendarEvent.external_id.in_(ids)
                )
            ):
                names[(kind, e.external_id)] = e.title
        else:
            for m in ctx.db.scalars(
                select(LmsMaterial).where(
                    LmsMaterial.link_id == link.id,
                    LmsMaterial.kind == kind,
                    LmsMaterial.external_id.in_(ids),
                )
            ):
                names[(kind, m.external_id)] = m.title or m.name or ""
    for item in wanted:
        item["title"] = names.get((item["kind"], item["external_id"])) or None


# --- queueing --------------------------------------------------------------------------------


def _dedupe(course_id: str, only: Sequence[str] | None = None) -> str:
    # A sync of some stages only is queued apart: it must not stand in for a whole one.
    return f"{JOB}:{course_id}" + (f":{'+'.join(only)}" if only else "")


# The first read of a course's calendar when its term ended long ago: the course and its
# calendar, nothing that would change its grades or fetch its files (M09 §4.8).
CALENDAR_ONLY = ("course", "calendar")


def syncable_links(
    ctx: SyncCtx, program_id: str | None = None, *, active_only: bool = True
) -> list[LmsCourseLink]:
    """The ctx user's links a sync looks at: synced, with credentials, of an active course
    (`active_only`; a manual sync of one course reads it after its term too)."""
    query = (
        select(LmsCourseLink)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(
            LmsCourseLink.user_id == ctx.user_id,
            LmsCourseLink.sync_enabled,
            LmsConnection.credentials_encrypted.is_not(None),
        )
        .order_by(LmsCourseLink.synced_at.is_not(None), LmsCourseLink.synced_at)
    )
    if program_id is not None:
        query = query.where(LmsCourseLink.program_id == program_id)
    links = list(ctx.db.scalars(query))
    if not active_only:
        return links
    active = active_course_ids(ctx)
    return [li for li in links if li.course_id in active]


def first_calendar_reads(
    ctx: SyncCtx, program_id: str | None = None
) -> tuple[list[LmsCourseLink], list[LmsCourseLink]]:
    """Linked courses whose calendar is still to read first (M09 §4.8), on a connection that
    works: never tried, of an active term (a whole sync); and of a term long ended
    (`CALENDAR_ONLY`), never tried or last kept from it by a rate limit or an outage no sooner
    than the server's shortest interval ago. An active course tried once is left to the usual
    schedule, which reads its calendar every round."""
    query = (
        select(LmsCourseLink)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(
            LmsCourseLink.user_id == ctx.user_id,
            LmsCourseLink.sync_enabled,
            LmsConnection.credentials_encrypted.is_not(None),
            LmsConnection.status == "connected",
            _calendar_unread(ctx.now - floor(ctx)),
        )
    )
    if program_id is not None:
        query = query.where(LmsCourseLink.program_id == program_id)
    links = list(ctx.db.scalars(query))
    if not links:
        return [], []
    active = active_course_ids(ctx)
    return (
        [li for li in links if li.course_id in active and "calendar" not in li.area_reads],
        [li for li in links if li.course_id not in active],
    )


def _calendar_unread(tried_before: datetime) -> ColumnElement[bool]:
    """A course's calendar not read yet (`rules.calendar_read` "waiting"): never tried, or kept
    from it only by a rate limit or an outage, last tried before `tried_before`."""
    calendar = func.json_extract(LmsCourseLink.area_reads, "$.calendar")
    reason = func.json_extract(LmsCourseLink.area_reads, "$.calendar.reason")
    read_at = func.json_extract(LmsCourseLink.area_reads, "$.calendar.read_at")
    at = func.json_extract(LmsCourseLink.area_reads, "$.calendar.at")
    return or_(
        calendar.is_(None),
        read_at.is_(None) & reason.in_(sorted(rules.PASSING)) & (at <= tried_before.isoformat()),
    )


def _queue_first_calendar_reads(
    ctx: SyncCtx, links: tuple[list[LmsCourseLink], list[LmsCourseLink]], room: int
) -> int:
    """Queues these first reads, the active term's first, at most `room`; skips courses with a
    sync queued or running already."""
    current, ended = links
    busy = syncing_courses(ctx, [li.course_id for li in current + ended])
    current = [li for li in current if li.course_id not in busy][:room]
    ended = [li for li in ended if li.course_id not in busy][: room - len(current)]
    queued = queue(ctx, current) if current else 0
    if ended:
        queued += queue(ctx, ended, stages=CALENDAR_ONLY)
    return queued


def active_course_ids(ctx: SyncCtx) -> set[str]:
    """Courses the sync keeps up on its own: of a term not ended more than `RECENT` ago."""
    return set(academics.course_ids_active_since(ctx, (ctx.now - RECENT).date()))


def queue(
    ctx: SyncCtx,
    links: Sequence[LmsCourseLink],
    *,
    manual: bool = False,
    stages: Sequence[str] | None = None,
) -> int:
    """Queues a sync of each link's course (or only of `stages`): one job per course. A course
    already queued is not queued twice; one syncing now syncs again once it ends, as that run
    may have read the course before what this asks for (a restore, a changed setting). Returns
    how many were queued."""
    if not links:
        return 0
    only = list(stages) if stages is not None else None
    # A course never synced first: until then its pages show nothing from the platform.
    ordered = sorted(links, key=lambda li: li.synced_at is not None)
    enqueue_many(
        ctx,
        JOB,
        [
            (
                SyncPayload(course_id=link.course_id, manual=manual, stages=only),
                _dedupe(link.course_id, only),
            )
            for link in ordered
        ],
        again=True,
    )
    for program_id in {li.program_id for li in links}:
        events.publish(ctx, UPDATED, {"program_id": program_id})
    return len(links)


def request_sync(
    ctx: SyncCtx,
    program_id: str,
    course_id: str | None = None,
    *,
    force: bool = False,
    stages: Sequence[str] | None = None,
) -> int:
    """A sync the app asks for: of one course or the Program's, those not synced in the last
    `ON_OPEN` or the server's shortest interval (opening the app), or in the last `COOLDOWN`
    (`force`: the user asked). `stages`: a Refresh of one course's assignments or announcements,
    those stages only (after the course stage), whenever it last synced."""
    academics.get_program_row(ctx, program_id)  # owned, or not found
    if stages is not None:
        links = [
            li
            for li in syncable_links(ctx, program_id, active_only=False)
            if li.course_id == course_id
        ]
        only = ["course", *(s for s in stages if s != "course")]
        return queue(ctx, links, manual=True, stages=only) if links else 0
    # The user asking for one course: its term may have ended, it is read all the same.
    links = syncable_links(ctx, program_id, active_only=not (force and course_id))
    if course_id is not None:
        links = [li for li in links if li.course_id == course_id]
    since = ctx.now - (COOLDOWN if force else max(ON_OPEN, floor(ctx)))
    # A course whose last sync left something not updated is tried again whenever the user
    # asks; a sync queued already is not queued twice either way.
    links = [
        li
        for li in links
        if li.synced_at is None or li.synced_at <= since or (force and _not_updated(li))
    ]
    if not force:
        # Opening the app asks for nothing new: a course syncing now is left to that run.
        busy = syncing_courses(ctx, [li.course_id for li in links])
        links = [li for li in links if li.course_id not in busy]
    queued = queue(ctx, links, manual=force) if links else 0
    if course_id is None and not force:
        # A course whose calendar was never read is read now, whenever it last synced (§4.8).
        # At most a round's worth; the scheduler reads the rest (§4.8).
        current, ended = first_calendar_reads(ctx, program_id)
        picked = {li.course_id for li in links}
        current = [li for li in current if li.course_id not in picked]
        queued += _queue_first_calendar_reads(ctx, (current, ended), PER_TICK)
    return queued


def _not_updated(link: LmsCourseLink) -> bool:
    """Whether the course's last sync left something not updated: a problem of Semestra's, or
    a part the platform did not give (M09 表 5c)."""
    return bool(link.sync_problems) or any(
        (e or {}).get("result") == "unavailable" for e in (link.area_reads or {}).values()
    )


def syncing_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> set[str]:
    """Which of these courses have a sync queued or running (whole, or its calendar only)."""
    keys = {_dedupe(c): c for c in course_ids} | {_dedupe(c, CALENDAR_ONLY): c for c in course_ids}
    if not keys:
        return set()
    rows = ctx.db.scalars(
        select(CoreJob.dedupe_key).where(
            CoreJob.user_id == ctx.user_id,
            CoreJob.kind == JOB,
            CoreJob.status.in_(("pending", "running")),
            CoreJob.dedupe_key.in_(list(keys)),
        )
    )
    return {keys[k] for k in rows if k in keys}


def sync_round(ctx: SyncCtx, course_ids: Sequence[str]) -> tuple[int, int] | None:
    """(done, total) courses of the sync running now when the user asked for it; None when
    none runs or it is the background's own. The round is every course sync queued since the
    oldest one still to finish, counted by course: one the user asked for while another round
    ran joins it."""
    keys = [_dedupe(c) for c in course_ids]
    if not keys:
        return None
    active = list(
        ctx.db.execute(
            select(CoreJob.created_at, CoreJob.payload).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind == JOB,
                CoreJob.status.in_(("pending", "running")),
                CoreJob.dedupe_key.in_(keys),  # a finished job's key is cleared
            )
        )
    )
    if not any((r.payload or {}).get("manual") for r in active):
        return None
    wanted = set(course_ids)
    since = list(
        ctx.db.scalars(
            select(CoreJob.payload).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind == JOB,
                CoreJob.created_at >= min(r.created_at for r in active),
            )
        )
    )
    # By course: one asked for again while the round runs counts once.
    courses = {c for p in since if (c := (p or {}).get("course_id")) in wanted}
    running = {(r.payload or {}).get("course_id") for r in active}
    return len(courses - running), len(courses)


def due_links(ctx: SyncCtx, every: timedelta) -> list[LmsCourseLink]:
    """The ctx user's courses due a sync (`rules.next_sync`): after the account's interval
    `every`, or sooner while parts or items of the last round are left `passing` (M09 表 5c,
    "再试")."""
    links = syncable_links(ctx)
    waiting = [li for li in links if li.synced_at is not None]
    items: dict[str, datetime] = {}
    if waiting:
        rows = ctx.db.execute(
            select(LmsItemCheck.link_id, func.min(LmsItemCheck.unavailable_since))
            .where(
                LmsItemCheck.link_id.in_([li.id for li in waiting]),
                LmsItemCheck.result == "unavailable",
                LmsItemCheck.reason.in_(sorted(rules.PASSING)),
            )
            .group_by(LmsItemCheck.link_id)
        )
        items = {link_id: since for link_id, since in rows if since is not None}

    def due(li: LmsCourseLink) -> bool:
        if li.synced_at is None:
            return True
        since, retry_at = rules.passing_since(li.area_reads)
        if (item := items.get(li.id)) is not None and (since is None or item < since):
            since = item
        return rules.next_sync(li.synced_at, every, floor(ctx), since, retry_at) <= ctx.now

    return [li for li in links if due(li)]


def _due_users(ctx: SyncCtx) -> tuple[Sequence[str], set[str], set[str]]:
    """The users `sync_due` looks at, those who used the app lately, and those away who hear of
    the platform by notification."""
    since = ctx.now - floor(ctx)
    users = (
        ctx.db.scalars(
            select(LmsCourseLink.user_id)
            .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
            .where(
                LmsCourseLink.sync_enabled,
                LmsConnection.credentials_encrypted.is_not(None),
                or_(
                    LmsCourseLink.synced_at.is_(None),
                    LmsCourseLink.synced_at <= since,
                    _calendar_unread(since),
                ),
            )
            .distinct()
        )
    ).all()
    active = auth.active_user_ids(ctx, list(users), ctx.now - INACTIVE)
    listening = notifications.users_with_devices(ctx, [u for u in users if u not in active])
    return users, active, listening


@periodic("lms.sync_due", every=TICK, first_after=timedelta(minutes=1))
async def sync_due(ctx: Ctx) -> None:
    """Queues the courses whose last sync is older than their account's interval, oldest first,
    at most `PER_TICK` a round. Reads only the database, so a restart loses nothing. Only users
    with a course not synced within the server's shortest interval are looked at: no account
    syncs more often than that."""
    users, active, listening = await ctx.run(_due_users)
    room = PER_TICK
    for user_id in users:
        if room <= 0 or (user_id not in active and user_id not in listening):
            continue
        queued = 0

        def due(sys: SyncCtx, room: int = room, listens: bool = user_id in listening) -> None:
            nonlocal queued
            if listens and notifications.settings_of(sys).lms == "off":
                return  # away and not told: nothing to sync for
            # Calendars never read go first (§4.8).
            queued = _queue_first_calendar_reads(sys, first_calendar_reads(sys), room)
            room -= queued
            links = due_links(sys, interval(sys, account(sys)))
            busy = syncing_courses(sys, [li.course_id for li in links])
            links = [li for li in links if li.course_id not in busy][:room]
            queued += queue(sys, links) if links else 0

        try:
            await run_as_system(ctx.state, user_id, due)
        except Exception:
            # One user's broken data must not stop the round.
            log.exception("lms.sync_due_failed", user_id=user_id)
        room -= queued
