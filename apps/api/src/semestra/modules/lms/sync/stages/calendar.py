"""The calendar stage of the course sync (M09 §4.8): keeps the course's calendar events as the
platform has them (`LmsCalendarEvent`); `calendar.py` shows them.
"""

from collections.abc import Sequence

from sqlalchemy import select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.events import events
from semestra.modules.lms.calendar import AREA, KIND
from semestra.modules.lms.connection import calls
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import LmsCalendarEvent, LmsCourseLink
from semestra.modules.lms.providers import Call
from semestra.modules.lms.rules import presence
from semestra.modules.lms.schemas.dto import LmsCalendarEvent as CalendarEvent
from semestra.modules.lms.sync.round import SyncRound
from semestra.modules.lms.sync.stage import (
    Notice,
    Part,
    StageResult,
    SyncStage,
    cleaned,
    cleaned_html,
    hold,
    mirror,
)


async def stage(ctx: Ctx, link: LmsCourseLink, b: Bound, this_round: SyncRound) -> StageResult:
    if "calendar" not in b.provider.features:
        this_round.unsupported(AREA)
        await ctx.run(_unsupported, link, this_round)
        return StageResult()
    ext = link.external_course_id
    read = await this_round.area(
        ctx,
        link,
        b,
        AREA,
        lambda: calls.call(ctx, b, lambda i: b.provider.calendar_events(i, b.cfg, b.creds, [ext])),
        truncated=lambda got: got[1],
    )
    found = [e for e in (read[0] if read is not None else []) if e.external_course_id == ext]
    html = await cleaned(b, found, ext, lambda e: e.html)
    return await ctx.run(_apply, link, this_round, found, html)


def _unsupported(ctx: SyncCtx, link: LmsCourseLink, this_round: SyncRound) -> None:
    hold(ctx, link)
    this_round.save(ctx, link)


def _apply(
    ctx: SyncCtx,
    link: LmsCourseLink,
    this_round: SyncRound,
    found: list[CalendarEvent],
    html: dict[str, str | Exception | None],
) -> StageResult:
    """What the stage read, written under the write lock."""
    hold(ctx, link)
    rows = {
        r.external_id: r
        for r in ctx.db.scalars(select(LmsCalendarEvent).where(LmsCalendarEvent.link_id == link.id))
    }
    result = StageResult()

    def write(e: CalendarEvent, row: LmsCalendarEvent | None) -> tuple[bool, list[Notice]]:
        return _write(ctx, link, e, cleaned_html(html, e.external_id), row), []

    # Gone from the platform: the one rule (表 3c). Events are only ever in this list and never
    # read on their own, so only a list read whole says so.
    areas = this_round.results([AREA])

    def gone(listed: set[str]) -> list[str]:
        return [e for e in rows if presence(listed=e in listed, areas=areas, now=ctx.now) == "gone"]

    changed = mirror(ctx, link, result, KIND, found, rows, write, gone, ctx.db.delete)
    this_round.save(ctx, link)
    if changed:
        events.publish(ctx, "calendar.changed", {"program_id": link.program_id})
    return result


def _write(
    ctx: SyncCtx,
    link: LmsCourseLink,
    e: CalendarEvent,
    html: str | None,
    row: LmsCalendarEvent | None,
) -> bool:
    """Keeps one listed event as the platform has it; whether anything changed."""
    values = {
        "title": e.title,
        "html": html,
        "location": e.location,
        "web_url": e.web_url,
        "start_at": e.start_at,
        "end_at": e.end_at,
        "all_day": e.all_day,
        "all_day_date": e.all_day_date if e.all_day else None,
    }
    if row is None:
        ctx.db.add(
            LmsCalendarEvent(
                user_id=ctx.user_id, link_id=link.id, external_id=e.external_id, **values
            )
        )
        return True
    changed = False
    for name, value in values.items():
        if getattr(row, name) != value:
            setattr(row, name, value)
            changed = True
    return changed


def _reads(link: LmsCourseLink, b: Bound, this_round: SyncRound) -> list[Call]:
    del this_round
    if "calendar" not in b.provider.features:
        return []
    return [Call("calendar_events", ([link.external_course_id],))]


def _names(
    ctx: SyncCtx, link: LmsCourseLink, kind: str, ids: Sequence[str]
) -> dict[str, str | None]:
    del kind
    rows = ctx.db.scalars(
        select(LmsCalendarEvent).where(
            LmsCalendarEvent.link_id == link.id, LmsCalendarEvent.external_id.in_(ids)
        )
    )
    return {r.external_id: r.title for r in rows}


CALENDAR = SyncStage(
    "calendar",
    stage,
    parts=(Part(AREA, after_term=True),),
    reads=_reads,
    names=_names,
    after_term=True,
)
