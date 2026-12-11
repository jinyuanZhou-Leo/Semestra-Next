"""Calendar aggregation (M04 §3): modules register sources, the backend merges them.

```python
from semestra.modules.schedule.calendar import calendar_source, Occurrence, OccurrenceQuery
from semestra.modules.schedule.calendar import stamp

def due_version(ctx: SyncCtx, q: OccurrenceQuery, frame: ProgramFrame) -> list[Select[str]]:
    return [stamp(ctx, TasksItem).where(TasksItem.program_id == q.program_id)]

@calendar_source("tasks.due", kinds=("task",), version=due_version)
def due_tasks(ctx: SyncCtx, q: OccurrenceQuery, frame: ProgramFrame) -> list[Occurrence]: ...
```
A source that waits on the network is `async def` taking a `Ctx` instead; a source that only reads
the database is a plain `def` taking a `SyncCtx`. The registry takes either (`collect` calls it with
`ctx.call`). `version=` only builds statements, so it is always a plain `def` taking a `SyncCtx`.
`kinds` lists what the source can return, so a query for other kinds skips it. `version` gives the
`stamp` of every table the source reads, so that `version` below changes whenever the source
could return something else for `q` (what `frame` holds is added there); covering the whole
Program rather than the range (and, through the change count, every row of the user's table), it
may change more often than the result, never less.

A source returns the occurrences of its Program that start in `[range_start, range_end)` (and,
with `include_overdue`, unfinished overdue items before the range: tasks). It publishes
`calendar.changed` with `{program_id}` whenever its data changes; the event is coalesced, so a
batch may publish it once per row. Term dates, breaks and the Program's time zone move every
source's occurrences: `subscribers.py` turns those changes into `calendar.changed` too.
"""

import hashlib
import json
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import Select, func, inspect, select

from semestra.core.changes import change_count
from semestra.core.context import Ctx, SyncCtx, is_async
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.schedule.rules import overlaps

CALENDAR_CHANGED = "calendar.changed"
events.coalesce(CALENDAR_CHANGED)
# On a transaction's session: the tables each `unchanged` call named, in call order.
UNCHANGED = "semestra_calendar_unchanged"


def unchanged(ctx: SyncCtx, table: Any, *more: Any) -> None:
    """Says that this transaction's writes so far to the named tables (models or table names),
    which the calendar reads, changed no occurrence (a to-do without a due date, the built-in
    types of a new Program), so they need no `calendar.changed`. It vouches for nothing else:
    not for other tables, and not for writes to these tables after the call (it flushes first,
    so pending writes count as made so far). A `calendar.changed` published in the transaction
    covers all of its writes. The tests check that every write to those tables is covered by one
    or the other (`testing.py`); nothing else reads this."""
    ctx.db.flush()
    names = frozenset(t if isinstance(t, str) else t.__tablename__ for t in (table, *more))
    ctx.db.info.setdefault(UNCHANGED, []).append(names)


def changed_everywhere(ctx: SyncCtx, tables: Sequence[str]) -> None:
    """`calendar.changed` for each of the user's Programs: after writes that touch every one
    (restoring a backup). None left: no calendar to change, so the writes to `tables` are
    `unchanged`."""
    programs = academics.program_rows(ctx)
    for program in programs:
        events.publish(ctx, CALENDAR_CHANGED, {"program_id": program.id})
    if not programs and tables:
        unchanged(ctx, *tables)


OccurrenceKind = Literal["class", "event", "task"]
OccurrenceStatus = Literal["cancelled", "moved", "done", "overdue"]


class OccurrenceRef(BaseModel):
    entity: str = Field(description="What the occurrence comes from, e.g. 'schedule.meeting'")
    id: str


class OccurrenceMeta(BaseModel):
    """Optional details; sources fill in what applies to them."""

    conflicts_with: list[str] = Field(
        default_factory=list, description="Ids of overlapping classes or events"
    )
    term_id: str | None = None
    meeting_id: str | None = None
    section_id: str | None = None
    original_date: date | None = Field(
        default=None, description="For a class: its regular date (also when moved)"
    )
    original_start_at: datetime | None = Field(
        default=None, description="For a moved class: when it would have been"
    )
    week_number: int | None = Field(default=None, description="Term week of a class")
    section_code: str | None = None
    instructor: str | None = None
    note: str | None = None
    url: str | None = Field(default=None, description="Link to the item elsewhere (e.g. the LMS)")
    assessment_id: str | None = Field(
        default=None, description="For a task that stands for an assessment: that assessment"
    )
    updated_at: datetime | None = Field(
        default=None, description="When the item (or, for a class, one of its dates) last changed"
    )


class Occurrence(BaseModel):
    id: str = Field(description="Stable: '<source>:<ref>[:<date>]'")
    source: str = Field(description="Registered source, e.g. 'schedule.meetings'")
    kind: OccurrenceKind
    title: str
    start_at: datetime = Field(description="UTC; local midnight of the day when all_day")
    end_at: datetime | None = Field(description="UTC, exclusive; null for a point in time")
    all_day: bool = False
    course_id: str | None = None
    type_code: str | None = None
    location: str | None = None
    color_ref: str | None = Field(
        default=None, description="'subject-<1..12>' or '#rrggbb', usually the course color"
    )
    status: OccurrenceStatus | None = None
    ref: OccurrenceRef
    meta: OccurrenceMeta = Field(default_factory=OccurrenceMeta)


@dataclass(frozen=True)
class OccurrenceQuery:
    program_id: str
    range_start: datetime
    range_end: datetime
    term_id: str | None = None
    course_ids: frozenset[str] | None = None
    include_overdue: bool = False

    def wants_course(self, course_id: str | None) -> bool:
        return self.course_ids is None or (course_id is not None and course_id in self.course_ids)


# A source gets the Program's terms and courses in `frame` (read once for all sources) and reads
# only its own data.
Source = (
    Callable[[Ctx, OccurrenceQuery, academics.ProgramFrame], Awaitable[list[Occurrence]]]
    | Callable[[SyncCtx, OccurrenceQuery, academics.ProgramFrame], list[Occurrence]]
)
# The `stamp`s of the rows a source reads (`version` below).
Version = Callable[[SyncCtx, OccurrenceQuery, academics.ProgramFrame], Sequence[Select[str]]]


class SourceRegistry:
    def __init__(self) -> None:
        self._items: dict[str, Source] = {}
        self._kinds: dict[str, frozenset[str] | None] = {}
        self._versions: dict[str, Version] = {}

    def register(
        self,
        name: str,
        fn: Source,
        kinds: Iterable[OccurrenceKind] | None = None,
        *,
        version: Version,
    ) -> None:
        if name in self._items:
            raise ValueError(f"duplicate calendar source {name!r}")
        if is_async(version):
            raise TypeError(f"{version!r}: a calendar source's version is synchronous")
        self._items[name] = fn
        self._kinds[name] = frozenset(kinds) if kinds is not None else None
        self._versions[name] = version

    def names(self) -> list[str]:
        return sorted(self._items)

    def get(self, name: str) -> Source | None:
        return self._items.get(name)

    def version_of(self, name: str) -> Version | None:
        return self._versions.get(name)

    def may_return(self, name: str, kinds: Iterable[str]) -> bool:
        """Whether the source can return any of `kinds` (unknown: it may)."""
        own = self._kinds.get(name)
        return own is None or not own.isdisjoint(kinds)


sources = SourceRegistry()


def calendar_source[S: Source](
    name: str, *, kinds: Iterable[OccurrenceKind] | None = None, version: Version
) -> Callable[[S], S]:
    def decorate(fn: S) -> S:
        sources.register(name, fn, kinds, version=version)
        return fn

    return decorate


def stamp(ctx: SyncCtx, model: Any) -> Select[str]:
    """What a source's rows of a table are, as one text; add the joins and conditions that pick
    them. The user's change count of the table (`core/changes.py`) moves with every committed
    insert, update and delete, whatever timestamps the writer set; the row count and newest id
    move when the joins or conditions pick other rows without a write to the table itself (a
    course that stops syncing). The table needs the change-count triggers (`count_changes_sql`
    in a migration)."""
    return select(
        func.printf("%d|%s|%d", func.count(), func.max(model.id), change_count(ctx.user_id, model))
    ).select_from(model)


def _columns(row: object) -> dict[str, object]:
    return {a.key: getattr(row, a.key) for a in inspect(row).mapper.column_attrs}


def frame_digest(frame: academics.ProgramFrame) -> list[object]:
    """Everything the frame holds, as plain values: what any source may read from it."""
    return [
        _columns(frame.program),
        [_columns(t) for t in frame.terms],
        [c.model_dump(mode="json") for c in frame.courses],
        frame.week_start,
    ]


def version(
    ctx: SyncCtx, q: OccurrenceQuery, wanted: Iterable[str], frame: academics.ProgramFrame
) -> str:
    """A digest that changes whenever `collect(ctx, q, wanted, frame=frame)` could return
    something else, read without building any occurrence: the query, the frame and each source's
    `version`. What follows the clock alone (a task becoming `overdue`) is not in it, so it suits
    readers that do not show that, such as the subscription feed."""
    names = [n for n in dict.fromkeys(wanted) if sources.get(n) is not None]
    stamps: list[Select[str]] = []
    for name in names:
        fn = sources.version_of(name)
        assert fn is not None
        stamps.extend(fn(ctx, q, frame))
    # All sources' tables in one statement.
    row = (ctx.db.execute(select(*(p.scalar_subquery() for p in stamps)))).one()
    parts: list[object] = [
        [q.program_id, q.range_start, q.range_end, q.term_id, sorted(q.course_ids or ())],
        q.course_ids is None,
        q.include_overdue,
        frame_digest(frame),
        names,
        list(row),
    ]
    text = json.dumps(parts, sort_keys=True, default=str)
    return hashlib.sha256(text.encode()).hexdigest()


_KIND_ORDER = {"class": 0, "event": 1, "task": 2}


def _sort_key(o: Occurrence) -> tuple[datetime, int, int, str]:
    return (o.start_at, 0 if o.all_day else 1, _KIND_ORDER[o.kind], o.title)


def mark_conflicts(items: Sequence[Occurrence]) -> None:
    """A class that overlaps another class or a timed event: both get each other's id."""
    timed = [
        o
        for o in items
        if o.kind in ("class", "event")
        and not o.all_day
        and o.end_at is not None
        and o.status != "cancelled"
    ]
    timed.sort(key=lambda o: o.start_at)
    for i, a in enumerate(timed):
        assert a.end_at is not None
        for b in timed[i + 1 :]:
            assert b.end_at is not None
            if b.start_at >= a.end_at:
                break
            if "class" not in (a.kind, b.kind):
                continue
            if overlaps(a.start_at, a.end_at, b.start_at, b.end_at):
                a.meta.conflicts_with.append(b.id)
                b.meta.conflicts_with.append(a.id)


async def collect(
    ctx: Ctx,
    q: OccurrenceQuery,
    wanted: Iterable[str] | None = None,
    kinds: Iterable[OccurrenceKind] | None = None,
    frame: academics.ProgramFrame | None = None,
) -> list[Occurrence]:
    """Occurrences of the wanted sources (all registered ones by default) and kinds (all by
    default), sorted, with conflicts marked among them. Sources that are not registered (e.g. a
    module that is not built yet) or cannot return the kinds are skipped. `frame` is the
    Program's, when the caller already loaded it."""
    names = sources.names() if wanted is None else [n for n in dict.fromkeys(wanted)]
    kept = frozenset(kinds) if kinds is not None else None
    if frame is None:
        frame = await ctx.run(academics.load_frame, q.program_id)
    elif frame.program.id != q.program_id:
        raise ValueError("the frame is of another Program than the query")
    items: list[Occurrence] = []
    for name in names:
        fn = sources.get(name)
        if fn is not None and (kept is None or sources.may_return(name, kept)):
            items.extend(await ctx.call(fn, q, frame))
    if kept is not None:
        items = [o for o in items if o.kind in kept]
    items.sort(key=_sort_key)
    mark_conflicts(items)
    return items
