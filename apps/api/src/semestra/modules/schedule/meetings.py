"""Weekly times of a section, their cancelled or moved dates, conflicts.

A meeting is one weekly time (weekday, hours, room) of a section; the weeks it runs in are the
section's (`sections.py`)."""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import date, time
from typing import Any

from sqlalchemy import delete, select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.academics.schemas import Course
from semestra.modules.schedule import rules
from semestra.modules.schedule.common import TermInfo, columns, term_info
from semestra.modules.schedule.models import (
    ScheduleMeeting,
    ScheduleMeetingException,
    ScheduleSection,
)
from semestra.modules.schedule.schemas import (
    ConflictPair,
    ExceptionRef,
    ExceptionUpsertInput,
    Meeting,
    MeetingCreateInput,
    MeetingException,
    MeetingRef,
    MeetingUpdateInput,
    Section,
)

# --- rows -----------------------------------------------------------------------------------


def section_row(ctx: SyncCtx, section_id: str) -> ScheduleSection:
    row = ctx.get_owned(ScheduleSection, section_id)
    if row is None:
        raise not_found("section", section_id)
    return row


def meeting_row(ctx: SyncCtx, meeting_id: str) -> tuple[ScheduleMeeting, ScheduleSection]:
    """A meeting with its section."""
    row = ctx.get_owned(ScheduleMeeting, meeting_id)
    if row is None:
        raise not_found("meeting", meeting_id)
    return row, section_row(ctx, row.section_id)


def meetings_of(ctx: SyncCtx, section_ids: Iterable[str]) -> dict[str, list[ScheduleMeeting]]:
    """The sections' meetings, by weekday and start time."""
    ids = list(section_ids)
    out: dict[str, list[ScheduleMeeting]] = defaultdict(list)
    if not ids:
        return out
    rows = (
        ctx.db.scalars(
            select(ScheduleMeeting)
            .where(ScheduleMeeting.user_id == ctx.user_id, ScheduleMeeting.section_id.in_(ids))
            .order_by(ScheduleMeeting.weekday, ScheduleMeeting.start_time, ScheduleMeeting.id)
        )
    ).all()
    for r in rows:
        out[r.section_id].append(r)
    return out


def exceptions_of(
    ctx: SyncCtx, meeting_ids: Iterable[str]
) -> dict[str, list[ScheduleMeetingException]]:
    ids = list(meeting_ids)
    out: dict[str, list[ScheduleMeetingException]] = defaultdict(list)
    if not ids:
        return out
    rows = (
        ctx.db.scalars(
            select(ScheduleMeetingException)
            .where(
                ScheduleMeetingException.user_id == ctx.user_id,
                ScheduleMeetingException.meeting_id.in_(ids),
            )
            .order_by(ScheduleMeetingException.original_date)
        )
    ).all()
    for r in rows:
        out[r.meeting_id].append(r)
    return out


def _meeting_out(
    row: ScheduleMeeting, exceptions: dict[str, list[ScheduleMeetingException]]
) -> Meeting:
    return Meeting.model_validate(
        {
            **columns(row),
            "exceptions": [
                MeetingException.model_validate(columns(e)) for e in exceptions.get(row.id, [])
            ],
        }
    )


def meetings_out(ctx: SyncCtx, rows: Sequence[ScheduleMeeting]) -> list[Meeting]:
    exceptions = exceptions_of(ctx, [r.id for r in rows])
    return [_meeting_out(r, exceptions) for r in rows]


def sections_out(ctx: SyncCtx, rows: Sequence[ScheduleSection]) -> list[Section]:
    meetings = meetings_of(ctx, [r.id for r in rows])
    exceptions = exceptions_of(ctx, [m.id for ms in meetings.values() for m in ms])
    return [
        Section.model_validate(
            {
                **columns(r),
                "meetings": [_meeting_out(m, exceptions) for m in meetings.get(r.id, [])],
            }
        )
        for r in rows
    ]


# --- checks and dates -----------------------------------------------------------------------


def check_meeting(row: ScheduleMeeting) -> None:
    if row.start_time >= row.end_time:
        raise AppError("schedule.time_range_invalid", 422)


def check_section_weeks(row: ScheduleSection) -> None:
    if row.end_week is not None and row.end_week < row.start_week:
        raise AppError("schedule.week_range_invalid", 422)
    if row.recurrence == "weekly":
        row.anchor_week = row.start_week


def course_with_term(ctx: SyncCtx, course_id: str, term_id: str) -> Course:
    course = academics.course_out(ctx, academics.get_course_row(ctx, course_id))
    if term_id not in course.term_ids:
        raise AppError("schedule.term_not_in_course", 422)
    return course


def recurrence(section: ScheduleSection, meeting: ScheduleMeeting) -> rules.Recurrence:
    return rules.Recurrence(
        weekday=meeting.weekday,
        recurrence=section.recurrence,
        anchor_week=section.anchor_week,
        start_week=section.start_week,
        end_week=section.end_week,
        skip_breaks=section.skip_breaks,
    )


def meeting_dates(
    ctx: SyncCtx,
    section: ScheduleSection,
    meeting: ScheduleMeeting,
    info: TermInfo | None = None,
    within: tuple[date, date] | None = None,
) -> list[rules.MeetingDate]:
    """The meeting's dates (`rules.meeting_dates`); `within` limits them to those days."""
    if info is None:
        term = academics.get_term_row(ctx, section.term_id)
        info = term_info(term, academics.weeks_of(ctx, term))
    return rules.meeting_dates(
        recurrence(section, meeting),
        info.term.start_date,
        info.term.end_date,
        info.weeks,
        info.breaks,
        within,
    )


def drop_stale_exceptions(
    ctx: SyncCtx, section: ScheduleSection, meetings: Sequence[ScheduleMeeting]
) -> None:
    """After a weeks or weekday edit, exceptions on dates a meeting no longer has would linger in
    its list and come back if the edit is undone."""
    if not meetings:
        return
    term = academics.get_term_row(ctx, section.term_id)
    info = term_info(term, academics.weeks_of(ctx, term))
    for row in meetings:
        days = [d.day for d in meeting_dates(ctx, section, row, info)]
        ctx.db.execute(
            delete(ScheduleMeetingException).where(
                ScheduleMeetingException.meeting_id == row.id,
                ScheduleMeetingException.original_date.not_in(days),
            )
        )


def announce_sections(
    ctx: SyncCtx,
    course: Any,
    *,
    created: Sequence[str] = (),
    updated: Sequence[str] = (),
    deleted: Sequence[str] = (),
) -> None:
    """Sections written in one change, and that the Program's calendar changed."""
    for event_type, ids in (
        ("schedule.section.created", created),
        ("schedule.section.updated", updated),
        ("schedule.section.deleted", deleted),
    ):
        if ids:
            events.publish(
                ctx,
                event_type,
                {"course_id": course.id, "section_ids": list(ids), "program_id": course.program_id},
            )
    if created or updated or deleted:
        events.publish(ctx, "calendar.changed", {"program_id": course.program_id})


def delete_sections(ctx: SyncCtx, section_ids: Sequence[str]) -> None:
    """Sections with their meetings and the meetings' exceptions."""
    if not section_ids:
        return
    meeting_ids = select(ScheduleMeeting.id).where(ScheduleMeeting.section_id.in_(section_ids))
    ctx.db.execute(
        delete(ScheduleMeetingException).where(ScheduleMeetingException.meeting_id.in_(meeting_ids))
    )
    ctx.db.execute(delete(ScheduleMeeting).where(ScheduleMeeting.section_id.in_(section_ids)))
    ctx.db.execute(delete(ScheduleSection).where(ScheduleSection.id.in_(section_ids)))


def delete_meetings(ctx: SyncCtx, meeting_ids: Sequence[str]) -> None:
    if not meeting_ids:
        return
    ctx.db.execute(
        delete(ScheduleMeetingException).where(ScheduleMeetingException.meeting_id.in_(meeting_ids))
    )
    ctx.db.execute(delete(ScheduleMeeting).where(ScheduleMeeting.id.in_(meeting_ids)))


# --- meetings -------------------------------------------------------------------------------


def new_meeting_row(ctx: SyncCtx, section: ScheduleSection, **values: Any) -> ScheduleMeeting:
    row = ScheduleMeeting(
        id=new_id(),
        user_id=ctx.user_id,
        section_id=section.id,
        created_at=ctx.now,
        updated_at=ctx.now,
        **values,
    )
    check_meeting(row)
    ctx.db.add(row)
    return row


def create_meeting(ctx: SyncCtx, inp: MeetingCreateInput) -> Meeting:
    section = section_row(ctx, inp.section_id)
    course = academics.get_course_row(ctx, section.course_id)
    row = new_meeting_row(ctx, section, **inp.model_dump(exclude={"section_id"}))
    section.updated_at = ctx.now
    ctx.db.flush()
    announce_sections(ctx, course, updated=[section.id])
    return (meetings_out(ctx, [row]))[0]


_NULLABLE_MEETING = {"location", "title"}


def update_meeting(ctx: SyncCtx, inp: MeetingUpdateInput) -> Meeting:
    row, section = meeting_row(ctx, inp.meeting_id)
    sent = inp.model_fields_set - {"meeting_id"}
    bad = sorted(f for f in sent if getattr(inp, f) is None and f not in _NULLABLE_MEETING)
    if bad:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad]
        )
    changed = sorted(f for f in sent if getattr(row, f) != getattr(inp, f))
    for field in changed:
        setattr(row, field, getattr(inp, field))
    check_meeting(row)
    if "weekday" in changed:
        drop_stale_exceptions(ctx, section, [row])
    if changed:
        row.updated_at = ctx.now
        ctx.db.flush()
        course = academics.get_course_row(ctx, section.course_id)
        announce_sections(ctx, course, updated=[section.id])
    return (meetings_out(ctx, [row]))[0]


def delete_meeting(ctx: SyncCtx, meeting_id: str) -> None:
    """Deletes one weekly time; a section's last time goes with the section."""
    row, section = meeting_row(ctx, meeting_id)
    course = academics.get_course_row(ctx, section.course_id)
    others = (meetings_of(ctx, [section.id]))[section.id]
    if len(others) <= 1:
        delete_sections(ctx, [section.id])
        ctx.db.flush()
        announce_sections(ctx, course, deleted=[section.id])
        return
    delete_meetings(ctx, [row.id])
    section.updated_at = ctx.now
    ctx.db.flush()
    announce_sections(ctx, course, updated=[section.id])


def set_enabled(
    ctx: SyncCtx,
    course_id: str,
    meeting_ids: Sequence[str],
    enabled: bool,
    other_ids: Sequence[str] = (),
) -> list[Meeting]:
    """The meetings whose state changed (none when they all already were). `other_ids` get the
    opposite state in the same change ("keep only this section")."""
    course = academics.get_course_row(ctx, course_id)
    wanted = {**{i: not enabled for i in other_ids}, **{i: enabled for i in meeting_ids}}
    rows = (
        ctx.db.scalars(
            select(ScheduleMeeting)
            .join(ScheduleSection, ScheduleSection.id == ScheduleMeeting.section_id)
            .where(
                ScheduleMeeting.user_id == ctx.user_id,
                ScheduleSection.course_id == course.id,
                ScheduleMeeting.id.in_(list(wanted)),
            )
        )
    ).all()
    if len(rows) != len(wanted):
        raise not_found()
    changed = [r for r in rows if r.enabled != wanted[r.id]]
    for r in changed:
        r.enabled = wanted[r.id]
        r.updated_at = ctx.now
    if changed:
        ctx.db.flush()
        announce_sections(ctx, course, updated=sorted({r.section_id for r in changed}))
    return meetings_out(ctx, sorted(changed, key=lambda r: (r.weekday, r.start_time, r.id)))


# --- exceptions -----------------------------------------------------------------------------


def _moved_times(
    row: ScheduleMeeting, inp: ExceptionUpsertInput
) -> tuple[time | None, time | None]:
    """The start and end a moved class gets: neither when only its day or room changes (it goes on
    following the weekly time), otherwise both. One given alone keeps the other as it is now, so
    changing the weekly time later cannot leave the class ending before it starts."""
    if inp.kind != "moved" or (inp.new_start_time is None and inp.new_end_time is None):
        return None, None
    return inp.new_start_time or row.start_time, inp.new_end_time or row.end_time


def upsert_exception(ctx: SyncCtx, inp: ExceptionUpsertInput) -> Meeting:
    row, section = meeting_row(ctx, inp.meeting_id)
    course = academics.get_course_row(ctx, section.course_id)
    if inp.original_date not in {d.day for d in meeting_dates(ctx, section, row)}:
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["original_date"], "code": "no_class"}]
        )
    start, end = _moved_times(row, inp)
    if start is not None and end is not None and start >= end:
        raise AppError("schedule.time_range_invalid", 422)
    exc = _exception_row(ctx, row.id, inp.original_date)
    # Only an import marks its changes (it calls in as the app); the assistant and MCP clients
    # cannot, so what they write stays the user's.
    imported = inp.imported and not ctx.delegated
    if exc is not None and imported and not exc.imported:
        # The user changed this class themselves: their change stays.
        return (meetings_out(ctx, [row]))[0]
    if exc is None:
        exc = ScheduleMeetingException(
            id=new_id(), user_id=ctx.user_id, meeting_id=row.id, original_date=inp.original_date
        )
        ctx.db.add(exc)
    exc.imported = imported
    moved = inp.kind == "moved"
    exc.kind = inp.kind
    exc.new_date = inp.new_date if moved else None
    exc.new_start_time = start
    exc.new_end_time = end
    exc.new_location = inp.new_location if moved else None
    exc.note = inp.note
    row.updated_at = ctx.now  # one of its dates changed: calendar feeds see the meeting changed
    ctx.db.flush()
    _announce_exception(ctx, course, row, "schedule.exception.upserted", inp.original_date)
    return (meetings_out(ctx, [row]))[0]


def delete_exception(ctx: SyncCtx, meeting_id: str, original_date: date) -> Meeting:
    row, section = meeting_row(ctx, meeting_id)
    course = academics.get_course_row(ctx, section.course_id)
    result = ctx.db.execute(
        delete(ScheduleMeetingException).where(
            ScheduleMeetingException.user_id == ctx.user_id,
            ScheduleMeetingException.meeting_id == row.id,
            ScheduleMeetingException.original_date == original_date,
        )
    )
    if not getattr(result, "rowcount", 0):
        raise not_found("exception", str(original_date))
    row.updated_at = ctx.now
    ctx.db.flush()
    _announce_exception(ctx, course, row, "schedule.exception.deleted", original_date)
    return (meetings_out(ctx, [row]))[0]


def _announce_exception(
    ctx: SyncCtx, course: Any, row: ScheduleMeeting, event_type: str, original_date: date
) -> None:
    events.publish(
        ctx,
        event_type,
        {
            "meeting_id": row.id,
            "section_id": row.section_id,
            "course_id": course.id,
            "original_date": original_date.isoformat(),
            "program_id": course.program_id,
        },
    )
    events.publish(ctx, "calendar.changed", {"program_id": course.program_id})


# --- conflicts ------------------------------------------------------------------------------


def conflicts(ctx: SyncCtx, term_id: str) -> list[ConflictPair]:
    """Pairs of enabled meetings of the term that share at least one date and overlap in time."""
    term = academics.get_term_row(ctx, term_id)
    info = term_info(term, academics.weeks_of(ctx, term))
    pairs = (
        ctx.db.execute(
            select(ScheduleMeeting, ScheduleSection)
            .join(ScheduleSection, ScheduleSection.id == ScheduleMeeting.section_id)
            .where(
                ScheduleMeeting.user_id == ctx.user_id,
                ScheduleSection.term_id == term.id,
                ScheduleMeeting.enabled.is_(True),
            )
        )
    ).all()
    rows = sorted(pairs, key=lambda p: (p[0].weekday, p[0].start_time, p[0].id))
    dates = {m.id: {d.day for d in meeting_dates(ctx, s, m, info)} for m, s in rows}
    out: list[ConflictPair] = []
    for i, (a, _) in enumerate(rows):
        for b, _ in rows[i + 1 :]:
            if a.weekday != b.weekday or not rules.times_overlap(
                a.start_time, a.end_time, b.start_time, b.end_time
            ):
                continue
            shared = sorted(dates[a.id] & dates[b.id])
            if shared:
                out.append(
                    ConflictPair(
                        meeting_id=a.id, other_meeting_id=b.id, weekday=a.weekday, dates=shared
                    )
                )
    return out


# --- labels and previews --------------------------------------------------------------------


def section_label(ctx: SyncCtx, section: ScheduleSection) -> str:
    """A section as people name it: its type and code, then its course ("LEC 0101 · APS105
    Intro")."""
    course = academics.get_course_row(ctx, section.course_id)
    name = " ".join(p for p in (section.type_code, section.section_code) if p)
    label = f"{course.code} {course.title}" if course.code else course.title
    return f"{name} · {label}" if name else label


def meeting_label(ctx: SyncCtx, meeting_id: str) -> str:
    """A meeting by its section; also what the assistant shows for a meeting id."""
    _, section = meeting_row(ctx, meeting_id)
    return section_label(ctx, section)


def _meeting_record(meeting: ScheduleMeeting) -> dict[str, Any]:
    return {
        "weekday": meeting.weekday,
        "start_time": meeting.start_time.strftime("%H:%M"),
        "end_time": meeting.end_time.strftime("%H:%M"),
        "location": meeting.location,
    }


def going_meetings(ctx: SyncCtx, meetings: Sequence[ScheduleMeeting]) -> list[dict[str, Any]]:
    """The class times a delete removes, one row each, and the class changes that go with
    them (worded like a course leaving a term: `term_usage`)."""
    if not meetings:
        return []
    changes: list[dict[str, Any]] = [
        {"field": "meetings", "after": [_meeting_record(m) for m in meetings]}
    ]
    changed = len(
        ctx.db.scalars(
            select(ScheduleMeetingException.id).where(
                ScheduleMeetingException.user_id == ctx.user_id,
                ScheduleMeetingException.meeting_id.in_([m.id for m in meetings]),
            )
        ).all()
    )
    if changed:
        usage = [{"kind": "schedule.exceptions", "count": changed}]
        changes.append({"field": "term_usage", "after": usage})
    return changes


def preview_meeting_delete(ctx: SyncCtx, inp: MeetingRef) -> dict[str, Any]:
    meeting, _ = meeting_row(ctx, inp.meeting_id)
    return {"target": meeting_label(ctx, inp.meeting_id), "changes": going_meetings(ctx, [meeting])}


def _exception_row(
    ctx: SyncCtx, meeting_id: str, original_date: date
) -> ScheduleMeetingException | None:
    return ctx.db.scalar(
        select(ScheduleMeetingException).where(
            ScheduleMeetingException.user_id == ctx.user_id,
            ScheduleMeetingException.meeting_id == meeting_id,
            ScheduleMeetingException.original_date == original_date,
        )
    )


_EXCEPTION_FIELDS = ("new_date", "new_start_time", "new_end_time", "new_location", "note")


def _clock(value: time | None) -> str | None:
    return value.isoformat(timespec="minutes") if value is not None else None


def _exception_values(row: ScheduleMeetingException | None) -> dict[str, Any]:
    if row is None:
        return {}
    return {
        "exception": row.kind,
        "new_date": row.new_date.isoformat() if row.new_date else None,
        "new_start_time": _clock(row.new_start_time),
        "new_end_time": _clock(row.new_end_time),
        "new_location": row.new_location,
        "note": row.note,
    }


def preview_exception_upsert(ctx: SyncCtx, inp: ExceptionUpsertInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): the class on its date, cancelled or moved,
    with what the date's change was before (if it had one)."""
    target = meeting_label(ctx, inp.meeting_id)
    before = _exception_values(_exception_row(ctx, inp.meeting_id, inp.original_date))
    start, end = _moved_times(meeting_row(ctx, inp.meeting_id)[0], inp)
    after = {
        "exception": inp.kind,
        "new_date": inp.new_date.isoformat() if inp.new_date else None,
        "new_start_time": _clock(start),
        "new_end_time": _clock(end),
        "new_location": inp.new_location,
        "note": inp.note,
    }
    changes: list[dict[str, Any]] = [
        {"field": "original_date", "after": inp.original_date.isoformat()}
    ]
    # A cancelled class has no new date, time or place, only a note.
    shown = ("exception", "note") if inp.kind == "cancelled" else ("exception", *_EXCEPTION_FIELDS)
    for field in shown:
        new, old = after[field], before.get(field)
        if new is None and old is None:
            continue
        change: dict[str, Any] = {"field": field, "after": new}
        if before and old != new:
            change["before"] = old
        changes.append(change)
    return {"target": target, "changes": changes}


def preview_exception_delete(ctx: SyncCtx, inp: ExceptionRef) -> dict[str, Any]:
    """The card for undoing a date's change: the class goes back to its regular time."""
    target = meeting_label(ctx, inp.meeting_id)
    row = _exception_row(ctx, inp.meeting_id, inp.original_date)
    changes: list[dict[str, Any]] = [
        {"field": "original_date", "after": inp.original_date.isoformat()}
    ]
    if row is not None:
        changes.append({"field": "exception", "before": row.kind, "after": None})
    return {"target": target, "changes": changes}
