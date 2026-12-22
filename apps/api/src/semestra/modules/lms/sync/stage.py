"""What a stage of the course sync is (`SyncStage`), and how one writes (M09 §4.4, table 5b).

A stage reads the platform first, through the round (`round.SyncRound`), then takes the write lock
(`hold`) and writes what it read, each item on its own (`one_item`), so one that fails stops only
itself. Values its items share are worked out once and fail only the items that use them
(`Shared`); a list kept as the platform has it goes through `mirror`.
"""

import asyncio
from collections.abc import Awaitable, Callable, Generator, Iterable, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Protocol

import structlog
from sqlalchemy import update
from sqlalchemy.orm import Mapped

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.lms.answers import STOPPING
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import (
    LmsCourseLink,
)
from semestra.modules.lms.providers import Call
from semestra.modules.lms.schemas.dto import LmsFeature
from semestra.modules.lms.sync.round import SyncRound

log = structlog.get_logger()

# The status line and panel of a Program refetch on it (enqueued, finished, decided).
UPDATED = "lms.sync.updated"
events.coalesce(UPDATED)

# The mirror of a course's assignments (or what is held for its objects) changed:
# `{course_id, program_id}`. What shows assignments reads again.
ASSIGNMENTS_UPDATED = "lms.assignments.updated"
events.coalesce(ASSIGNMENTS_UPDATED)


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

# The provider reads a stage will make for a course (`Call`), made ahead of it (`engine._prefetch`).
StageReads = Callable[[LmsCourseLink, Bound, SyncRound], Sequence[Call]]


# The names of items of one kind as Semestra keeps them, by platform id.
StageNames = Callable[[SyncCtx, LmsCourseLink, str, Sequence[str]], Mapping[str, str | None]]


@dataclass(frozen=True)
class Part:
    """A part of the course a stage reads: an entry of `LmsCourseLink.area_reads` (M09 表 5c)."""

    name: str
    # The provider's feature it is read by (None: every provider's). Without it the part is
    # `unsupported` in every round, whether or not its stage runs (table 2, row 15).
    feature: LmsFeature | None = None
    # The part it only adds to: that one closed, or not offered, so is it.
    within: str | None = None
    # When the teacher closes it, the panel names it with the content kept of it (row 8). Not
    # so the files and the pages: their items are each read on their own, found from the front
    # page, the modules and the pages, and listed one by one when not got (row 9).
    closable: bool = False
    # Read in some rounds only, as the stage records it itself (the way to the front page).
    optional: bool = False
    # Still read once the course's term ended long ago (§4.8).
    after_term: bool = False


@dataclass(frozen=True)
class SyncStage:
    """One stage of every course sync; `stages.STAGES` has them in the order they run.

    `run(ctx, link, b, round)` reads the platform through the round (`SyncRound.area`, `.judge`,
    `.read_many`), then writes in `ctx`'s transaction (committed after it returns; rolled back if
    it raises), taking the write lock with `hold` before it reads what it compares, and saving
    what it read with `round.save`."""

    name: str
    run: StageRun
    # What it reads, in the order the panel names it. A round in which the stage raises, or that
    # ends before it, records them unread (but the `optional`); the other stages still run (5b).
    parts: tuple[Part, ...]
    # Skips the stage for a course by its settings, its parts left as they were. One whose
    # provider offers none of its parts is skipped anyway (`on`).
    enabled: StageEnabled | None = None
    # The provider reads the stage makes of every course (its lists): once the course is read,
    # those of all the stages are made side by side, and each stage is given its answers as it
    # asks (`engine._prefetch`).
    reads: StageReads | None = None
    # Names the items it could not read or write, for the panel (表 5c, row 4).
    names: StageNames | None = None
    # Still runs for a course whose term ended long ago (§4.8).
    after_term: bool = False

    @property
    def part_names(self) -> tuple[str, ...]:
        return tuple(p.name for p in self.parts if not p.optional)

    def unsupported(self, b: Bound) -> set[str]:
        """Its parts the provider does not offer."""
        offered = {None, *b.provider.features}
        missing = {p.name for p in self.parts if p.feature not in offered}
        return missing | {p.name for p in self.parts if p.within in missing}

    def on(self, ctx: SyncCtx, link: LmsCourseLink, b: Bound) -> bool:
        """Whether it runs for the course."""
        if len(self.unsupported(b)) == len(self.parts):
            return False
        return self.enabled is None or self.enabled(ctx, link, b)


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
