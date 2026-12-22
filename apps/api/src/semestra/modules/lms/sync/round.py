"""What one course sync read (M09 §4.1, §4.2 table 3c): each area's list result, and the items
read on its own, within this round's budget (`rules.CHECKS_PER_RUN`).

Every stage of a course's sync reads the platform through the round (`area`, `judge`,
`read_many`), and the materials, the assignments and the announcements it did not find are judged
by `judge`: the one flow around `rules.presence` (M09 table 3c). The budget is spent in one place
(`spend`). The round keeps only plain values: each stage has a transaction (and a database
session) of its own, and writes what it read with `save` once it holds the write lock.
"""

from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select

from semestra.core.context import AnyCtx, Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.lms import rules
from semestra.modules.lms.answers import (
    AREA_HIDDEN,
    AREA_OF,
    BUG,
    OFF_NAV,
    STOPPING,
    AreaResult,
    Gone,
    ItemAnswer,
    Present,
    Unavailable,
    nav_closed,
    result_of,
)
from semestra.modules.lms.connection import calls
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import LmsCourseLink, LmsItemCheck
from semestra.modules.lms.rules import CHECKS_PER_RUN, Check, Presence, area_entry, presence

Key = tuple[str, str]
_UNREAD = object()
# Of two reads of one area, the one that tells less wins.
_WORSE: dict[AreaResult, int] = {
    "whole": 0,
    "unsupported": 0,
    "partial": 1,
    "hidden": 2,
    "unavailable": 3,
}


@dataclass
class _Read:
    result: str
    reason: str | None
    at: datetime
    params: dict[str, Any] = field(default_factory=lambda: {})


@dataclass(frozen=True)
class Asked:
    """An item `judge` is asked about: whether it was in one of this round's area lists, whether
    it can be read on its own, whether it is older than the window its list reads, and whether
    everything else that may bring it in (a text linking it) was read and kept in full."""

    kind: str
    external_id: str
    listed: bool = False
    readable: bool = True
    before_lookback: bool = False
    saw_everything: bool = True


@dataclass
class Judged:
    """What `judge` made of each item (by `(kind, external id)`), and the answers of the items it
    read on their own this time."""

    verdicts: dict[Key, Presence]
    answers: dict[Key, ItemAnswer]


# Several items of one kind read on their own: each one's data or the error it got.
ReadItems = Callable[[str, list[str]], Awaitable[Sequence[Any]]]


def one_by_one(read: Callable[[str, str], Awaitable[Any]]) -> ReadItems:
    """Reads items one at a time with `read(kind, external_id)`, for kinds without a batch read.
    An item's error is its answer; one about the account or the connection stops the stage."""

    async def items(kind: str, external_ids: list[str]) -> list[Any]:
        out: list[Any] = []
        for external_id in external_ids:
            try:
                out.append(await read(kind, external_id))
            except AppError as exc:
                if exc.code in STOPPING:
                    raise
                out.append(exc)
        return out

    return items


@dataclass
class SyncRound:
    """One course's sync round. `started` is when its first stage began (`begin`)."""

    started: datetime | None = None
    areas: dict[str, AreaResult] = field(default_factory=lambda: {})
    budget: int = CHECKS_PER_RUN
    # A single read was wanted but the budget was spent: what it would have told is not judged
    # this round, and a first sync of the course is not over (materials keep coming in quietly).
    out_of_budget: bool = False
    _nav: Any = _UNREAD
    _checks: dict[Key, Check] | None = None
    _new: dict[Key, _Read] = field(default_factory=lambda: {})
    # Parts whose stage could not write all it read (`unkept`).
    _unkept: set[str] = field(default_factory=lambda: set[str]())
    # Why a part was unavailable this round (an error code, with its params).
    _reasons: dict[str, tuple[str, dict[str, Any]]] = field(default_factory=lambda: {})
    # Parts whose record is forgotten (`drop`).
    _dropped: set[str] = field(default_factory=lambda: set[str]())
    # Reads that failed on a bug of Semestra's in the provider (M09 table 2, row 20), the parts
    # and the items read on their own: about that read only, and the stage they were read in
    # reports them (`engine.sync_course`, `sync_problems`), as every round will hit them again.
    bug_reads: list[str] = field(default_factory=lambda: [])
    bug_items: list[Key] = field(default_factory=lambda: [])

    def begin(self, now: datetime) -> None:
        if self.started is None:
            self.started = now

    # --- areas ----------------------------------------------------------------------------

    async def _nav_closed(self, ctx: Ctx, link: LmsCourseLink, b: Bound, area: str) -> bool | None:
        """Whether this round's navigation of the course leaves `area` out or hides it; None
        when it could not be read (or the provider has none)."""
        if self._nav is _UNREAD:
            self._nav = None
            if "navigation" in b.provider.features:
                ext = link.external_course_id
                try:
                    self._nav, _ = await calls.call(
                        ctx, b, lambda i: b.provider.navigation(i, b.cfg, b.creds, ext)
                    )
                except AppError as exc:
                    if exc.code in STOPPING:
                        raise  # about the connection: the stage stops and changes nothing
                    self._nav = None  # a bug is logged (`calls.provider_failure`)
        return nav_closed(self._nav, area)

    async def area[T](
        self,
        ctx: Ctx,
        link: LmsCourseLink,
        b: Bound,
        area: str,
        read: Callable[[], Awaitable[T]],
        truncated: Callable[[T], bool] = lambda got: bool(getattr(got, "truncated", False)),
        *,
        part: bool = False,
    ) -> T | None:
        """Reads one area's list and records its result (table 2): None when it gave nothing
        (closed, refused, not offered, not answered). An answer about the account or the
        connection (`STOPPING`: throttled, the token) is raised: the stage stops and changes
        nothing. `part`: one
        more read of the same area (a module's items): the area is whole only if every part is."""
        result: AreaResult
        got: T | None = None
        try:
            got = await read()
        except AppError as exc:
            if exc.code in STOPPING:
                raise
            self._note(exc, part=area)
            if exc.code == "lms.feature_unsupported":
                result = "unsupported"
            elif exc.code == AREA_HIDDEN:  # told apart by the read itself (`reads._read`)
                result = "hidden"
            else:
                closed = None if area in OFF_NAV else await self._nav_closed(ctx, link, b, area)
                result = b.provider.area_answer(exc, nav_closed=closed)
                if result == "unavailable":
                    self._reasons[area] = (exc.code, exc.params)
        else:
            result = "partial" if truncated(got) else "whole"
        before = self.areas.get(area)
        if part and before is not None and _WORSE[before] > _WORSE[result]:
            result = before
        self.areas[area] = result
        self._dropped.discard(area)
        return got

    def unsupported(self, area: str) -> None:
        """The provider does not offer the area: it is no place an item can be listed in."""
        self.areas[area] = "unsupported"

    def part(self, name: str, result: AreaResult, error: AppError | None = None) -> None:
        """Records a part read other than as an area's list (M09 表 5c): the course itself, a
        read that adds to the assignments list. `error`: why it gave nothing."""
        self.areas[name] = result
        self._reasons.pop(name, None)
        if error is not None:
            self._note(error, part=name)
            if result == "unavailable":
                self._reasons[name] = (error.code, error.params)

    def like(self, name: str, area: str) -> None:
        """Records part `name` as not read for the reason `area` was not (a read that adds to
        an area's list, not made as the list gave nothing). A closed list leaves it as it was:
        the closed area tells for both (M09 表 5c, row 8). One the provider does not offer stays
        `unsupported`."""
        if self.areas.get(name) == "unsupported":
            return
        if self.areas.get(area, "unavailable") != "unavailable":
            return
        self.areas[name] = "unavailable"
        if (reason := self._reasons.get(area)) is not None:
            self._reasons[name] = reason

    def results(self, areas: Iterable[str], *, kept: bool = True) -> list[AreaResult]:
        """This round's results of these areas, to judge by: one not read this round is not
        known, and neither is one its stage did not write in full (`unkept`), as the stages after
        it read what it holds from the mirror. Not `kept`: what the platform answered only."""
        return [
            "unavailable" if kept and a in self._unkept else self.areas.get(a, "unavailable")
            for a in areas
        ]

    def unkept(self, parts: Iterable[str]) -> None:
        """The stage of these parts skipped an item or raised: the mirror may lack something the
        platform has, so the stages after it judge nothing gone by it (M09 table 3c). What the
        platform answered stays as recorded (`areas`)."""
        self._unkept.update(parts)

    # --- single reads ---------------------------------------------------------------------

    def _load(self, ctx: SyncCtx, link: LmsCourseLink) -> dict[Key, Check]:
        if self._checks is None:
            self._checks = {
                (c.kind, c.external_id): Check(c.result, c.at, c.reason)  # type: ignore[arg-type]
                for c in ctx.db.scalars(select(LmsItemCheck).where(LmsItemCheck.link_id == link.id))
            }
        return self._checks

    def last(self, ctx: SyncCtx, link: LmsCourseLink, kind: str, external_id: str) -> Check | None:
        """The item's last single read: this round's, else the one before."""
        key = (kind, external_id)
        if (mine := self._new.get(key)) is not None:
            return Check(mine.result, mine.at, mine.reason)  # type: ignore[arg-type]
        return (self._load(ctx, link)).get(key)

    def oldest_first(self, ctx: SyncCtx, link: LmsCourseLink, keys: Iterable[Key]) -> list[Key]:
        """`keys` in the order the budget goes: never read on their own first, then by the time
        of their last single read."""
        checks = self._load(ctx, link)
        floor = datetime.min.replace(tzinfo=None)

        def when(key: Key) -> tuple[int, datetime]:
            c = checks.get(key)
            return (0, floor) if c is None else (1, c.at.replace(tzinfo=None))

        return sorted(dict.fromkeys(keys), key=when)

    def read_this_round(self, kind: str, external_id: str) -> ItemAnswer | None:
        """This round's single read of the item, if any (as an answer without its data)."""
        r = self._new.get((kind, external_id))
        if r is None:
            return None
        if r.result == "present":
            return Present()
        if r.result == "gone":
            return Gone()
        return Unavailable(r.reason or "")

    async def read_many[T](
        self,
        ctx: Ctx,
        b: Bound,
        kind: str,
        external_ids: Sequence[str],
        read: Callable[[list[str]], Awaitable[Sequence[T | AppError]]],
        *,
        budgeted: bool = True,
    ) -> dict[str, ItemAnswer]:
        """Reads items of one kind on their own, side by side (`reads.files_many`,
        `reads.pages_many`), and records what each got: those the budget allows, in the order
        given (`oldest_first`); the answer of each one read. `read` gives each one's data or the
        error it got; throttling, the platform down or the token failing is raised (the stage
        stops; the next round reads it again). Not `budgeted`: the contents of items a list
        showed changed (pages), read whatever the budget."""
        wanted = self.spend(list(external_ids)) if budgeted else list(external_ids)
        if not wanted:
            return {}
        got = await read(wanted)
        return {e: self._record(ctx, b, kind, e, one) for e, one in zip(wanted, got, strict=True)}

    def spend[K](self, wanted: list[K]) -> list[K]:
        """The round's budget rule, the one place it is applied: the first of `wanted` (in the
        order the budget goes) up to what is left, spent before reading; the rest wait for a
        later round (`out_of_budget`)."""
        if len(wanted) > self.budget:
            self.out_of_budget = True
            wanted = wanted[: max(self.budget, 0)]
        self.budget -= len(wanted)
        return wanted

    def _note(self, exc: AppError, *, part: str | None = None, key: Key | None = None) -> None:
        if exc.code != BUG:
            return
        if part is not None and part not in self.bug_reads:
            self.bug_reads.append(part)
        if key is not None and key not in self.bug_items:
            self.bug_items.append(key)

    def _record(
        self, ctx: AnyCtx, b: Bound, kind: str, external_id: str, got: object
    ) -> ItemAnswer:
        if isinstance(got, AppError):
            self._note(got, key=(kind, external_id))
            area = self.areas.get(AREA_OF.get(kind, ""))
            answer: ItemAnswer = b.provider.item_answer(got, area=area)
        else:
            answer = Present(got)
        reason = answer.reason if isinstance(answer, Unavailable) else None
        params = got.params if isinstance(got, AppError) and reason == got.code else {}
        self._new[(kind, external_id)] = _Read(
            result_of(answer), reason, ctx.now, rules.reason_params(params)
        )
        return answer

    def drop(self, part: str) -> None:
        """Forgets a part's record: not needed this round (the way to the front page when the
        pages list was read whole, M09 table 2 row 21), and not to be taken as read or not."""
        self.areas.pop(part, None)
        self._reasons.pop(part, None)
        self._dropped.add(part)

    def read_another_way(self, ctx: AnyCtx, kind: str, external_id: str) -> None:
        """Records an item got this round by a read not addressed by it (the front page by the
        way to it, M09 §4.6): its single read of this round (table 3c, row 4)."""
        self._new[(kind, external_id)] = _Read("present", None, ctx.now)

    def _verdicts(
        self, ctx: SyncCtx, link: LmsCourseLink, items: list[Asked], results: list[AreaResult]
    ) -> tuple[dict[Key, Presence], list[Key]]:
        """`judge`'s first step: each item judged by `rules.presence`, and those to read on
        their own, oldest first up to the round's budget (spent here)."""
        verdicts: dict[Key, Presence] = {}
        wanted: list[Key] = []
        for item in items:
            key = (item.kind, item.external_id)
            verdict = presence(
                listed=item.listed,
                areas=results,
                now=ctx.now,
                read=self.read_this_round(*key),
                last=self.last(ctx, link, *key),
                before_lookback=item.before_lookback,
                saw_everything=item.saw_everything,
            )
            if verdict == "check":
                if item.readable:
                    wanted.append(key)
                verdict = "unknown"
            verdicts[key] = verdict
        return verdicts, self.spend(self.oldest_first(ctx, link, wanted))

    async def judge(
        self,
        ctx: Ctx,
        link: LmsCourseLink,
        b: Bound,
        items: Iterable[Asked],
        *,
        areas: Iterable[str],
        read: ReadItems,
    ) -> Judged:
        """Whether each item is still on the platform (M09 table 3c), the same steps for every
        kind: judge each one by `rules.presence`; of those that need a read of their own (row 10)
        and can have one, take the oldest first up to the round's budget (spent before reading);
        read them, a kind at a time, with `read`; judge those again on what they answered. One
        not read this round is not judged (`unknown`). `areas`: the areas these items may be
        listed in."""
        results = self.results(areas)
        verdicts, ordered = await ctx.run(self._verdicts, link, list(items), results)
        answers: dict[Key, ItemAnswer] = {}
        for kind in dict.fromkeys(k for k, _ in ordered):
            ids = [e for k, e in ordered if k == kind]
            got = await self.read_many(
                ctx, b, kind, ids, lambda wanted, kind=kind: read(kind, wanted), budgeted=False
            )
            for external_id, answer in got.items():
                key = (kind, external_id)
                answers[key] = answer
                verdicts[key] = presence(listed=False, areas=results, now=ctx.now, read=answer)
        return Judged(verdicts, answers)

    # --- writing --------------------------------------------------------------------------

    def save(self, ctx: SyncCtx, link: LmsCourseLink, kinds: Iterable[str] | None = None) -> None:
        """Writes the single reads of these kinds (all when None) and the areas read so far:
        under the stage's write lock (`stage.hold`)."""
        wanted = set(kinds) if kinds is not None else None
        todo = {k: r for k, r in self._new.items() if wanted is None or k[0] in wanted}
        if todo:
            rows = {
                (c.kind, c.external_id): c
                for c in ctx.db.scalars(select(LmsItemCheck).where(LmsItemCheck.link_id == link.id))
            }
            for (kind, external_id), r in todo.items():
                row = rows.get((kind, external_id))
                if row is None:
                    row = LmsItemCheck(
                        user_id=ctx.user_id, link_id=link.id, kind=kind, external_id=external_id
                    )
                    ctx.db.add(row)
                if r.result == "unavailable":
                    if row.result != "unavailable" or row.unavailable_since is None:
                        row.unavailable_since = r.at
                else:
                    row.unavailable_since = None
                row.result, row.reason, row.at = r.result, r.reason, r.at
                row.reason_params = r.params
        if self.areas or self._dropped:
            merged: dict[str, Any] = dict(link.area_reads or {})
            for a in self._dropped:
                merged.pop(a, None)
            for a, r in self.areas.items():
                code, params = self._reasons.get(a, (None, None))
                merged[a] = area_entry(merged.get(a), r, ctx.now, code, params=params)
            if merged != link.area_reads:
                link.area_reads = merged
