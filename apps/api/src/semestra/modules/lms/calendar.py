"""The platform's calendar events of linked courses (M09 §4.8): lectures, office hours, exam
sittings. Assignments are not among them: their due dates reach the calendar through the task or
assessment they are imported as.

The course sync's `calendar` stage reads all of a course's events, of any date, and keeps them in
`lms_calendar_events`, following the platform's edits and deletions; the `lms.events` calendar
source reads the stored rows only, so the calendar shows them without asking the platform. How
the list read is noted in `area_reads["calendar"]` (表 3c). Courses with sync off are left out.
They are reminded as events (M18): a change here publishes `calendar.changed`, which replans.
"""

from datetime import date, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import Select, func, select

from semestra.core.context import SyncCtx
from semestra.modules.academics import service as academics
from semestra.modules.academics.schemas import Course
from semestra.modules.lms import html
from semestra.modules.lms.connection import link_rows
from semestra.modules.lms.models import LmsCalendarEvent, LmsCourseLink
from semestra.modules.schedule.calendar import (
    Occurrence,
    OccurrenceMeta,
    OccurrenceQuery,
    OccurrenceRef,
    calendar_source,
    stamp,
)
from semestra.modules.schedule.rules import local_midnight

SOURCE = "lms.events"
AREA = "calendar"
KIND = "calendar_event"
# An all-day event's day starts at midnight in the Program's time zone, up to a day away from
# the platform's `start_at`: the query reaches that much further, then each is checked.
_DAY = timedelta(days=1)


# --- the calendar source --------------------------------------------------------------------


def lms_events_version(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Select[str]]:
    """The stored events of the Program's courses that sync. Not the links themselves: the sync
    writes its progress on them every round; what the source reads of them (which course,
    whether it syncs) shows in which events are counted."""
    return [
        stamp(ctx, LmsCalendarEvent)
        .join(LmsCourseLink, LmsCourseLink.id == LmsCalendarEvent.link_id)
        .where(
            LmsCalendarEvent.user_id == ctx.user_id,
            LmsCourseLink.program_id == q.program_id,
            LmsCourseLink.sync_enabled.is_(True),
        ),
    ]


@calendar_source(SOURCE, kinds=("event",), version=lms_events_version)
def lms_events(ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame) -> list[Occurrence]:
    links = {
        li.id: li
        for li in link_rows.program_links(ctx, q.program_id)
        if li.sync_enabled and q.wants_course(li.course_id)
    }
    if not links:
        return []
    rows = list(
        ctx.db.scalars(
            select(LmsCalendarEvent).where(
                LmsCalendarEvent.link_id.in_(links),
                LmsCalendarEvent.start_at < q.range_end + _DAY,
                func.coalesce(LmsCalendarEvent.end_at, LmsCalendarEvent.start_at)
                >= q.range_start - _DAY,
            )
        )
    )
    if not rows:
        return []
    zone = frame.tz
    out: list[Occurrence] = []
    for row in rows:
        link = links[row.link_id]
        course = frame.course(link.course_id)
        if course is None or (q.term_id is not None and q.term_id not in course.term_ids):
            continue
        occurrence = _occurrence(row, link, course, zone)
        if _overlaps(occurrence, q):
            out.append(occurrence)
    return out


def _overlaps(o: Occurrence, q: OccurrenceQuery) -> bool:
    """In the range when it overlaps it: one that began before and is still on (across a week's
    start, a multi-day one) is in it too (§4.8)."""
    if o.start_at >= q.range_end:
        return False
    if o.end_at is None:
        return o.start_at >= q.range_start
    return o.end_at > q.range_start


def _occurrence(
    row: LmsCalendarEvent, link: LmsCourseLink, course: Course, zone: ZoneInfo
) -> Occurrence:
    start, end = row.start_at, row.end_at
    if row.all_day and row.all_day_date is not None:
        # The platform's day, at midnight in the Program's time zone (as every all-day item).
        first: date = row.all_day_date
        start, end = local_midnight(first, zone), local_midnight(first + _DAY, zone)
    if end is not None and end <= start:
        end = None
    return Occurrence(
        id=f"{SOURCE}:{link.id}:{row.external_id}",
        source=SOURCE,
        kind="event",
        title=f"{course.alias or course.code or course.title} · {row.title}",
        start_at=start,
        end_at=end,
        all_day=row.all_day,
        course_id=link.course_id,
        location=row.location,
        color_ref=course.resolved_color,
        ref=OccurrenceRef(entity="lms.calendar_event", id=row.external_id),
        meta=OccurrenceMeta(note=html.to_text(row.html), url=row.web_url),
    )
