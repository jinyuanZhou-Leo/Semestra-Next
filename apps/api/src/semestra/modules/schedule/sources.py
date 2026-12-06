"""The calendar (M04 §3): this module's two sources, the merged range and today."""

from collections.abc import Sequence
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import Select, and_, or_, select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.academics.rules import BreakSpan
from semestra.modules.schedule import rules
from semestra.modules.schedule.calendar import (
    Occurrence,
    OccurrenceMeta,
    OccurrenceQuery,
    OccurrenceRef,
    calendar_source,
    collect,
    stamp,
)
from semestra.modules.schedule.common import (
    MAX_RANGE_DAYS,
    UPCOMING_DAYS,
    course_label,
    program_tz,
    term_info,
)
from semestra.modules.schedule.event_types import type_rows
from semestra.modules.schedule.meetings import exceptions_of, meeting_dates
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleMeeting,
    ScheduleMeetingException,
    ScheduleSection,
)
from semestra.modules.schedule.one_off import event_moments
from semestra.modules.schedule.schemas import (
    CalendarBreak,
    CalendarWeek,
    Occurrences,
    OccurrencesInput,
    Today,
    TodayWeek,
)


def _range_terms(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[AcademicsTerm]:
    tz = frame.tz
    first = q.range_start.astimezone(tz).date()
    last = (q.range_end - timedelta(microseconds=1)).astimezone(tz).date()
    terms = frame.terms
    # A class can be moved to a date outside its term, so terms with such a move into the range
    # count too.
    moved_into = set(
        (
            ctx.db.scalars(
                select(ScheduleSection.term_id)
                .join(ScheduleMeeting, ScheduleMeeting.section_id == ScheduleSection.id)
                .join(ScheduleMeetingException)
                .where(
                    ScheduleMeetingException.user_id == ctx.user_id,
                    ScheduleMeetingException.kind == "moved",
                    ScheduleMeetingException.new_date >= first,
                    ScheduleMeetingException.new_date <= last,
                )
            )
        ).all()
    )
    return [
        t
        for t in terms
        if ((t.start_date <= last and t.end_date >= first) or t.id in moved_into)
        and (q.term_id is None or t.id == q.term_id)
    ]


def meetings_version(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Select[str]]:
    """The sections of the Program's terms, their meetings and the meetings' exceptions."""
    in_terms = ScheduleSection.term_id.in_([t.id for t in frame.terms])
    return [
        stamp(ctx, ScheduleSection).where(ScheduleSection.user_id == ctx.user_id, in_terms),
        stamp(ctx, ScheduleMeeting)
        .join(ScheduleSection, ScheduleSection.id == ScheduleMeeting.section_id)
        .where(ScheduleMeeting.user_id == ctx.user_id, in_terms),
        stamp(ctx, ScheduleMeetingException)
        .join(ScheduleMeeting, ScheduleMeeting.id == ScheduleMeetingException.meeting_id)
        .join(ScheduleSection, ScheduleSection.id == ScheduleMeeting.section_id)
        .where(ScheduleMeetingException.user_id == ctx.user_id, in_terms),
    ]


@calendar_source("schedule.meetings", kinds=("class",), version=meetings_version)
def meetings_source(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Occurrence]:
    tz = frame.tz
    terms = _range_terms(ctx, q, frame)
    if not terms:
        return []
    courses = {c.id: c for c in frame.courses}
    pairs = (
        ctx.db.execute(
            select(ScheduleMeeting, ScheduleSection)
            .join(ScheduleSection, ScheduleSection.id == ScheduleMeeting.section_id)
            .where(
                ScheduleMeeting.user_id == ctx.user_id,
                ScheduleSection.term_id.in_([t.id for t in terms]),
                ScheduleMeeting.enabled.is_(True),
            )
        )
    ).all()
    rows = [(m, s) for m, s in pairs if s.course_id in courses and q.wants_course(s.course_id)]
    exceptions = exceptions_of(ctx, [m.id for m, _ in rows])
    infos = {t.id: term_info(t, frame.weeks(t)) for t in terms}
    # The local days of the range: only those dates are expanded, unless one of the meeting's
    # classes was moved into the range from a day outside it.
    days = (q.range_start.astimezone(tz).date(), _day_after(q.range_end, tz) - timedelta(days=1))
    out: list[Occurrence] = []
    for row, section in rows:
        course = courses[section.course_id]
        by_date = {e.original_date: e for e in exceptions.get(row.id, [])}
        moved_in = any(
            e.new_date is not None
            and days[0] <= e.new_date <= days[1]
            and not days[0] <= e.original_date <= days[1]
            for e in by_date.values()
        )
        within = None if moved_in else days
        for md in meeting_dates(ctx, section, row, infos[section.term_id], within):
            exc = by_date.get(md.day)
            day, start_t, end_t, location = md.day, row.start_time, row.end_time, row.location
            status = None
            original_start = None
            if exc is not None and exc.kind == "cancelled":
                status = "cancelled"
            elif exc is not None:
                status = "moved"
                original_start = rules.local_to_utc(md.day, row.start_time, tz)
                day = exc.new_date or md.day
                start_t = exc.new_start_time or row.start_time
                end_t = exc.new_end_time or row.end_time
                # None keeps the meeting's room; an empty string clears it for this class.
                location = row.location if exc.new_location is None else exc.new_location or None
            start, end = rules.local_span(day, start_t, end_t, tz)
            if not q.range_start <= start < q.range_end:
                continue
            title = course_label(course)
            out.append(
                Occurrence(
                    id=f"schedule.meetings:{row.id}:{md.day.isoformat()}",
                    source="schedule.meetings",
                    kind="class",
                    title=f"{title} · {row.title}" if row.title else title,
                    start_at=start,
                    end_at=end,
                    course_id=course.id,
                    type_code=section.type_code,
                    location=location,
                    color_ref=course.resolved_color,
                    status=status,
                    ref=OccurrenceRef(entity="schedule.meeting", id=row.id),
                    meta=OccurrenceMeta(
                        term_id=section.term_id,
                        meeting_id=row.id,
                        section_id=section.id,
                        original_date=md.day,
                        original_start_at=original_start,
                        week_number=md.week_number,
                        section_code=section.section_code or None,
                        instructor=section.instructor,
                        note=exc.note if exc is not None else None,
                        # The weeks are the section's.
                        updated_at=max(row.updated_at, section.updated_at),
                    ),
                )
            )
    return out


def _day_after(moment: datetime, tz: ZoneInfo) -> date:
    """The first local day wholly after `moment` (exclusive end of a range, as days)."""
    local = moment.astimezone(tz)
    return local.date() if local.time() == time(0, 0) else local.date() + timedelta(days=1)


def events_version(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Select[str]]:
    """The Program's one-off events and its event types (their colors)."""
    return [
        stamp(ctx, ScheduleEvent).where(
            ScheduleEvent.user_id == ctx.user_id, ScheduleEvent.program_id == q.program_id
        ),
        stamp(ctx, ScheduleEventType).where(
            ScheduleEventType.user_id == ctx.user_id, ScheduleEventType.program_id == q.program_id
        ),
    ]


@calendar_source("schedule.events", kinds=("event",), version=events_version)
def events_source(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Occurrence]:
    tz = frame.tz
    rows = (
        ctx.db.scalars(
            select(ScheduleEvent).where(
                ScheduleEvent.user_id == ctx.user_id,
                ScheduleEvent.program_id == q.program_id,
                or_(
                    and_(
                        ScheduleEvent.start_at < q.range_end, ScheduleEvent.end_at >= q.range_start
                    ),
                    # All-day ones by their days, read in the Program's zone now.
                    and_(
                        ScheduleEvent.start_date < _day_after(q.range_end, tz),
                        ScheduleEvent.end_date >= q.range_start.astimezone(tz).date(),
                    ),
                ),
            )
        )
    ).all()
    if q.term_id is not None:
        rows = [r for r in rows if r.term_id in (None, q.term_id)]
    if q.course_ids is not None:
        rows = [r for r in rows if q.wants_course(r.course_id)]
    type_colors = {t.code: t.color for t in type_rows(ctx, q.program_id)}
    out: list[Occurrence] = []
    for r in rows:
        start_at, end_at = event_moments(r, tz)
        # Outside the range after all (an all-day one whose days only touch it), or a
        # point-in-time event that ends exactly at the range start.
        if start_at >= q.range_end or end_at < q.range_start:
            continue
        if end_at == q.range_start and start_at < q.range_start:
            continue
        course = frame.course(r.course_id) if r.course_id else None
        color = course.resolved_color if course else type_colors.get(r.type_code or "")
        out.append(
            Occurrence(
                id=f"schedule.events:{r.id}",
                source="schedule.events",
                kind="event",
                title=f"{course_label(course)} · {r.title}" if course else r.title,
                start_at=start_at,
                end_at=end_at,
                all_day=r.all_day,
                course_id=r.course_id,
                type_code=r.type_code,
                location=r.location,
                color_ref=color,
                ref=OccurrenceRef(entity="schedule.event", id=r.id),
                meta=OccurrenceMeta(term_id=r.term_id, note=r.note, updated_at=r.updated_at),
            )
        )
    return out


def _weeks_and_breaks(
    frame: academics.ProgramFrame, first: date, last: date, term_id: str | None
) -> tuple[list[CalendarWeek], list[CalendarBreak]]:
    weeks: list[CalendarWeek] = []
    breaks: list[CalendarBreak] = []
    for term in frame.terms:
        if term.start_date > last or term.end_date < first or term_id not in (None, term.id):
            continue
        info = term_info(term, frame.weeks(term))
        weeks.extend(
            CalendarWeek(
                term_id=term.id,
                start_date=w.start_date,
                end_date=w.end_date,
                number=w.number,
                break_name=w.break_.name if w.break_ else None,
            )
            for w in info.weeks
            if w.start_date <= last and w.end_date >= first
        )
        breaks.extend(
            CalendarBreak(
                term_id=term.id, name=b.name, start_date=b.start_date, end_date=b.end_date
            )
            for b in info.breaks
            if b.start_date <= last and b.end_date >= first
        )
    return weeks, breaks


def calendar_query(
    program: AcademicsProgram,
    start: date,
    end: date,
    term_id: str | None,
    course_ids: Sequence[str] | None,
    *,
    max_days: int,
) -> OccurrenceQuery:
    if end <= start:
        raise AppError("common.validation", 422, errors=[{"loc": ["end"], "code": "before_start"}])
    if (end - start).days > max_days:
        raise AppError("schedule.range_too_large", 422, max_days=max_days)
    tz = program_tz(program)
    return OccurrenceQuery(
        program_id=program.id,
        range_start=rules.local_midnight(start, tz),
        range_end=rules.local_midnight(end, tz),
        term_id=term_id,
        course_ids=frozenset(course_ids) if course_ids is not None else None,
    )


async def occurrences(
    ctx: Ctx, inp: OccurrencesInput, *, max_days: int = MAX_RANGE_DAYS
) -> Occurrences:
    frame = await ctx.run(academics.load_frame, inp.program_id)
    program = frame.program
    if inp.term_id is not None and frame.term(inp.term_id) is None:
        raise not_found()
    q = calendar_query(program, inp.start, inp.end, inp.term_id, inp.course_ids, max_days=max_days)
    items = await collect(ctx, q, inp.sources, inp.kinds, frame)
    weeks, breaks = _weeks_and_breaks(frame, inp.start, inp.end - timedelta(days=1), inp.term_id)
    return Occurrences(
        timezone=program.timezone,
        start=inp.start,
        end=inp.end,
        items=items,
        weeks=weeks,
        breaks=breaks,
    )


async def today(ctx: Ctx, program_id: str) -> Today:
    frame = await ctx.run(academics.load_frame, program_id)
    program, tz = frame.program, frame.tz
    day = frame.today(ctx)
    q = OccurrenceQuery(
        program_id=program.id,
        range_start=rules.local_midnight(day, tz),
        range_end=rules.local_midnight(day + timedelta(days=UPCOMING_DAYS), tz),
        include_overdue=True,
    )
    items = await collect(ctx, q, frame=frame)
    tomorrow = rules.local_midnight(day + timedelta(days=1), tz)
    week: TodayWeek | None = None
    for term in frame.terms:
        if term.start_date <= day <= term.end_date:
            found = frame.week_of(term, day)
            week = TodayWeek(
                term_id=term.id,
                term_name=term.name,
                number=found if isinstance(found, int) else None,
                break_name=found.name if isinstance(found, BreakSpan) else None,
            )
            break
    return Today(
        day=day,
        timezone=program.timezone,
        week=week,
        items=[o for o in items if o.kind in ("class", "event") and o.start_at < tomorrow],
        upcoming=[
            o
            for o in items
            if o.kind == "task" and o.status != "done" and o.start_at >= q.range_start
        ],
        tasks=[
            o
            for o in items
            if o.kind == "task"
            and o.status != "done"
            and (o.status == "overdue" or o.start_at < tomorrow)
        ],
    )
