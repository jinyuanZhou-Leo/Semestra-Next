"""One-off events: exams, make-up classes, a single extra office hour (M04 §2). Weekly office
hours are a section (type OH)."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.schedule import rules
from semestra.modules.schedule.common import announce, columns, program_tz
from semestra.modules.schedule.event_types import require_known_type, type_rows
from semestra.modules.schedule.models import (
    ScheduleEvent,
)
from semestra.modules.schedule.schemas import (
    EventCreateInput,
    EventCreateManyResult,
    EventFields,
    EventListInput,
    EventRef,
    EventUpdateInput,
    OneOffEvent,
)


def _event_row(ctx: SyncCtx, event_id: str) -> ScheduleEvent:
    row = ctx.db.get(ScheduleEvent, event_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("event", event_id)
    return row


def preview_event_delete(ctx: SyncCtx, inp: EventRef) -> dict[str, Any]:
    """The event as the calendar shows it: when (in the Program's time), where, which course."""
    row = _event_row(ctx, inp.event_id)
    zone = program_tz(academics.get_program_row(ctx, row.program_id))

    def local(moment: datetime | None) -> str | None:
        return moment.astimezone(zone).strftime("%Y-%m-%dT%H:%M") if moment else None

    course = academics.get_course_row(ctx, row.course_id) if row.course_id else None
    values: dict[str, Any] = {
        "start_date": row.start_date.isoformat() if row.all_day and row.start_date else None,
        "end_date": row.end_date.isoformat()
        if row.all_day and row.end_date and row.end_date != row.start_date
        else None,
        "start_at": None if row.all_day else local(row.start_at),
        "end_at": None if row.all_day else local(row.end_at),
        "location": row.location,
        "course": (course.code or course.title) if course else None,
        "note": row.note,
    }
    changes = [{"field": k, "after": v} for k, v in values.items() if v]
    return {"target": row.title, "changes": changes}


def _aware(value: datetime, tz: ZoneInfo) -> datetime:
    """Datetimes without an offset are read in the Program's time zone."""
    return (value.replace(tzinfo=tz) if value.tzinfo is None else value).astimezone(UTC)


Span = tuple[datetime | None, datetime | None, date | None, date | None]
"""What an event stores of its time: (start_at, end_at) when timed, (start_date, end_date) when
all day."""


def _timed(start: datetime, end: datetime, tz: ZoneInfo) -> Span:
    start, end = _aware(start, tz), _aware(end, tz)
    if end < start:
        raise AppError("schedule.time_range_invalid", 422)
    return start, end, None, None


def _days(first: date, last: date | None) -> Span:
    """An all-day event's days in the Program's zone, both included."""
    last = first if last is None else last
    if last < first:
        raise AppError("schedule.time_range_invalid", 422)
    return None, None, first, last


def _missing(*fields: str) -> AppError:
    return AppError(
        "common.validation", 422, errors=[{"loc": [f], "code": "missing"} for f in fields]
    )


def event_moments(row: ScheduleEvent, tz: ZoneInfo) -> tuple[datetime, datetime]:
    """When the event starts and ends: an all-day one from its first day's midnight to the
    midnight after its last day in the Program's zone now."""
    if row.all_day and row.start_date is not None and row.end_date is not None:
        return (
            rules.local_midnight(row.start_date, tz),
            rules.local_midnight(row.end_date + timedelta(days=1), tz),
        )
    assert row.start_at is not None
    assert row.end_at is not None
    return row.start_at, row.end_at


def _set_span(row: ScheduleEvent, span: Span, all_day: bool) -> None:
    row.start_at, row.end_at, row.start_date, row.end_date = span
    row.all_day = all_day


@dataclass(frozen=True)
class _Links:
    """What events of a Program may link to, read once for a batch of them (`_links`): the
    courses asked for (their Program and terms), the terms asked for (their Program) and the
    Program's type codes. `check` then tells each event's links apart without reading."""

    program_id: str
    courses: dict[str, tuple[str, set[str]]]
    terms: dict[str, str]
    type_codes: set[str]

    def check(self, course_id: str | None, term_id: str | None, type_code: str | None) -> None:
        if course_id is not None:
            if course_id not in self.courses:
                raise not_found("course", course_id)
            program_id, term_ids = self.courses[course_id]
            if program_id != self.program_id:
                raise not_found()
            if term_id is not None and term_id not in term_ids:
                raise AppError("schedule.term_not_in_course", 422)
        if term_id is not None:
            if term_id not in self.terms:
                raise not_found("term", term_id)
            if self.terms[term_id] != self.program_id:
                raise not_found()
        require_known_type(type_code, self.type_codes)


def _links(
    ctx: SyncCtx, program_id: str, wanted: Iterable[tuple[str | None, str | None]]
) -> _Links:
    """Reads what `_Links.check` needs for these (course_id, term_id) pairs, in four queries
    however many events there are."""
    pairs = list(wanted)
    course_ids = list({c for c, _ in pairs if c is not None})
    term_ids = {t for _, t in pairs if t is not None}
    courses = academics.courses_by_id(ctx, course_ids)
    links = academics.course_links(ctx, [c.id for c in courses])
    terms = {t.id: t.program_id for t in academics.terms_by_id(ctx, list(term_ids))}
    return _Links(
        program_id,
        {c.id: (c.program_id, links.get(c.id, set())) for c in courses},
        terms,
        {t.code for t in type_rows(ctx, program_id)},
    )


def event_out(row: ScheduleEvent, tz: ZoneInfo) -> OneOffEvent:
    start_at, end_at = event_moments(row, tz)
    return OneOffEvent.model_validate({**columns(row), "start_at": start_at, "end_at": end_at})


def list_events(ctx: SyncCtx, inp: EventListInput) -> list[OneOffEvent]:
    program = academics.get_program_row(ctx, inp.program_id)
    tz = program_tz(program)
    q = select(ScheduleEvent).where(
        ScheduleEvent.user_id == ctx.user_id, ScheduleEvent.program_id == inp.program_id
    )
    if inp.course_id is not None:
        q = q.where(ScheduleEvent.course_id == inp.course_id)
    if inp.term_id is not None:
        q = q.where(ScheduleEvent.term_id == inp.term_id)
    if inp.source_refs is not None:
        q = q.where(
            ScheduleEvent.source_kind == inp.source_kind,
            ScheduleEvent.source_ref.in_(inp.source_refs),
        )
    outs = [event_out(r, tz) for r in ctx.db.scalars(q)]
    return sorted(outs, key=lambda e: (e.start_at, e.id))


def get_event(ctx: SyncCtx, event_id: str) -> OneOffEvent:
    row = _event_row(ctx, event_id)
    program = academics.get_program_row(ctx, row.program_id)
    return event_out(row, program_tz(program))


def _write_event(
    ctx: SyncCtx,
    program: AcademicsProgram,
    links: _Links,
    inp: EventFields,
    row: ScheduleEvent | None = None,
) -> ScheduleEvent:
    """A new event, or `row` updated with what `inp` sets (a repeated import: fields the
    importer leaves out, such as the user's note, stay as they are)."""
    sent = inp.model_fields_set if row is not None else set(EventFields.model_fields)
    fields = {
        name: getattr(inp, name) if name in sent or row is None else getattr(row, name)
        for name in ("course_id", "term_id", "type_code")
    }
    course_id, term_id, type_code = fields["course_id"], fields["term_id"], fields["type_code"]
    links.check(course_id, term_id, type_code)
    if row is None:
        row = ScheduleEvent(id=new_id(), user_id=ctx.user_id, created_at=ctx.now)
        ctx.db.add(row)
    if sent & {"start_at", "end_at", "start_date", "end_date", "all_day"}:
        # The input's own check makes sure the kind's fields are there.
        if inp.all_day:
            assert inp.start_date is not None
            span = _days(inp.start_date, inp.end_date)
        else:
            assert inp.start_at is not None
            assert inp.end_at is not None
            span = _timed(inp.start_at, inp.end_at, program_tz(program))
        _set_span(row, span, inp.all_day)
    row.program_id = program.id
    row.course_id, row.term_id, row.type_code = course_id, term_id, type_code
    for name in ("title", "location", "note", "source_kind", "source_ref"):
        if name in sent:
            setattr(row, name, getattr(inp, name))
    row.updated_at = ctx.now
    return row


def create_event(ctx: SyncCtx, inp: EventCreateInput) -> OneOffEvent:
    program = academics.get_program_row(ctx, inp.program_id)
    links = _links(ctx, program.id, [(inp.course_id, inp.term_id)])
    row = _write_event(ctx, program, links, inp)
    ctx.db.flush()
    announce(ctx, program.id, "schedule.event.created", {"event_id": row.id})
    return event_out(row, program_tz(program))


def create_events(
    ctx: SyncCtx, program_id: str, items: Sequence[EventFields]
) -> EventCreateManyResult:
    """Import: an item whose (source_kind, source_ref) is already in the Program updates it."""
    program = academics.get_program_row(ctx, program_id)
    refs = [i.source_ref for i in items if i.source_ref is not None]
    existing = {
        (r.source_kind, r.source_ref): r
        for r in (
            ctx.db.scalars(
                select(ScheduleEvent).where(
                    ScheduleEvent.user_id == ctx.user_id,
                    ScheduleEvent.program_id == program.id,
                    ScheduleEvent.source_ref.in_(refs),
                )
            )
        ).all()
    }
    # What an item keeps of an existing event's links counts too (a repeated import).
    links = _links(
        ctx,
        program.id,
        [(i.course_id, i.term_id) for i in items]
        + [(r.course_id, r.term_id) for r in existing.values()],
    )
    rows: list[ScheduleEvent] = []
    created: list[str] = []
    updated: list[str] = []
    for item in items:
        key = (item.source_kind, item.source_ref)
        found = existing.get(key) if item.source_ref is not None else None
        row = _write_event(ctx, program, links, item, found)
        if found is None:
            created.append(row.id)
            if item.source_ref is not None:
                existing[key] = row
        elif row.id not in created and row.id not in updated:
            updated.append(row.id)
        rows.append(row)
    ctx.db.flush()
    for name, ids in (("schedule.event.created", created), ("schedule.event.updated", updated)):
        for event_id in ids:
            events.publish(ctx, name, {"event_id": event_id, "program_id": program.id})
    if created or updated:
        events.publish(ctx, "calendar.changed", {"program_id": program.id})
    unique = list({r.id: r for r in rows}.values())
    return EventCreateManyResult(
        items=[event_out(r, program_tz(program)) for r in unique],
        created_ids=created,
        updated_ids=updated,
    )


_NULLABLE_EVENT = {"course_id", "term_id", "type_code", "location", "note"}


def update_event(ctx: SyncCtx, inp: EventUpdateInput) -> OneOffEvent:
    row = _event_row(ctx, inp.event_id)
    program = academics.get_program_row(ctx, row.program_id)
    sent = inp.model_fields_set - {"event_id"}
    bad = sorted(f for f in sent if getattr(inp, f) is None and f not in _NULLABLE_EVENT)
    if bad:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad]
        )
    course_id = inp.course_id if "course_id" in sent else row.course_id
    term_id = inp.term_id if "term_id" in sent else row.term_id
    links = _links(ctx, program.id, [(course_id, term_id)])
    links.check(course_id, term_id, inp.type_code if "type_code" in sent else None)
    for field in ("title", "course_id", "term_id", "type_code", "location", "note"):
        if field in sent:
            setattr(row, field, getattr(inp, field))
    tz = program_tz(program)
    if sent & {"start_at", "end_at", "start_date", "end_date", "all_day"}:
        all_day = inp.all_day if inp.all_day is not None else row.all_day
        _set_span(row, _updated_span(row, inp, all_day, tz), all_day)
    row.updated_at = ctx.now
    ctx.db.flush()
    announce(
        ctx, program.id, "schedule.event.updated", {"event_id": row.id, "fields": sorted(sent)}
    )
    return event_out(row, tz)


def _updated_span(row: ScheduleEvent, inp: EventUpdateInput, all_day: bool, tz: ZoneInfo) -> Span:
    """An all-day event takes days, a timed one times; switching from one to the other needs
    the new kind's start. Moving only the start keeps the number of days, or the duration."""
    if all_day:
        if inp.start_at is not None or inp.end_at is not None:
            raise AppError("schedule.time_range_invalid", 422)
        was = (row.start_date, row.end_date) if row.all_day else (None, None)
        first = inp.start_date or was[0]
        if first is None:
            raise _missing("start_date")
        if inp.end_date is not None:
            return _days(first, inp.end_date)
        if was[0] is not None and was[1] is not None:
            return _days(first, first + (was[1] - was[0]))
        return _days(first, None)
    if inp.start_date is not None or inp.end_date is not None:
        raise AppError("schedule.time_range_invalid", 422)
    if not row.all_day:
        assert row.start_at is not None
        assert row.end_at is not None
        start = inp.start_at or row.start_at
        if inp.start_at is not None and inp.end_at is None:
            return _timed(start, _aware(start, tz) + (row.end_at - row.start_at), tz)
        return _timed(start, inp.end_at or row.end_at, tz)
    if inp.start_at is None or inp.end_at is None:
        raise _missing(*(f for f in ("start_at", "end_at") if getattr(inp, f) is None))
    return _timed(inp.start_at, inp.end_at, tz)


def delete_event(ctx: SyncCtx, event_id: str) -> None:
    row = _event_row(ctx, event_id)
    ctx.db.delete(row)
    ctx.db.flush()
    announce(ctx, row.program_id, "schedule.event.deleted", {"event_id": row.id})
