"""Committing an import (M08 §5): items are written in order, each in its own savepoint, or with
others of their kind and scope in one (falling back to one at a time when it fails)."""

from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel
from sqlalchemy import select, update

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.storage import delete_after_commit, discard_on_error, get_storage
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.imports import dates, deps, paste
from semestra.modules.imports.build import shared_source_ref, written_source_kind
from semestra.modules.imports.models import ImportsItem, ImportsSession, ImportsUpload
from semestra.modules.imports.schemas import (
    AssessmentData,
    AssessmentPatchData,
    CategoryData,
    ClassChangeData,
    CommitInput,
    CourseData,
    CoursePatchData,
    EventData,
    EventPatchData,
    FieldChange,
    ImportSessionDetail,
    MeetingData,
    TaskData,
    TaskPatchData,
    draft,
    every_type,
)
from semestra.modules.imports.service.context import revalidate, target_of, term_dates_of
from semestra.modules.imports.service.patches import (
    class_day,
    event_fields,
    same_day,
    same_value,
)
from semestra.modules.imports.service.rows import detail, for_agent, get_session_row, session_items
from semestra.modules.imports.service.uploads import session_uploads
from semestra.modules.imports.sources import source
from semestra.modules.imports.states import CLOSED, can_move, move

log = structlog.get_logger()


# Called inside the commit transaction after every item was written; raising rolls back the
# whole commit (M08 §5). `created` maps item ids to the ids written in the target modules.
CommitHook = (
    Callable[[Ctx, ImportsSession, dict[str, str]], Awaitable[None]]
    | Callable[[SyncCtx, ImportsSession, dict[str, str]], None]
)


_commit_hooks: dict[str, list[CommitHook]] = {}


def register_commit_hook(source_kind: str, fn: CommitHook) -> CommitHook:
    _commit_hooks.setdefault(source_kind, []).append(fn)
    return fn


class _Commit:
    """State of one commit: what each item wrote, and how refs resolve."""

    def __init__(self, ctx: SyncCtx, row: ImportsSession, items: Sequence[ImportsItem]) -> None:
        self.ctx = ctx
        self.row = row
        self.target = target_of(row)
        self.by_id = {i.id: i for i in items}
        self.items = items
        self.counts: dict[str, int] = {}
        self.term_id: str | None = self.target.term_id
        self.categories: dict[str, dict[str, str]] = {}  # course id → key → category id
        self.terms: dict[str, Any] = {}
        self.course_terms: dict[str, list[str]] = {}  # course id → its term ids
        self.pending: list[ImportsItem] = []  # the items this pass writes, in order
        # Meeting item id → (its meeting as written, whether it was created), for the items of
        # a section written together.
        self.placed: dict[str, tuple[dict[str, Any], bool]] = {}
        # Meeting item id → its course and section entry, worked out once per commit.
        self.entries: dict[str, tuple[str, dict[str, Any]]] = {}

    @contextmanager
    def savepoint(self) -> Iterator[None]:
        """A savepoint whose rollback also takes back what this commit learned inside it: the
        categories it made and the sections it placed are gone with the rows, so a later item
        makes or places them again instead of naming rows that no longer exist. State added to
        `_Commit` later that is changed inside a savepoint goes into this snapshot too."""
        categories = {course_id: dict(keys) for course_id, keys in self.categories.items()}
        placed = dict(self.placed)
        try:
            with events.savepoint(self.ctx):  # its events go back with it
                yield
        except AppError:
            self.categories, self.placed = categories, placed
            raise

    def written(self, item_id: str) -> str | None:
        item = self.by_id.get(item_id)
        if item is None or item.decision == "reject" or not item.result:
            return None
        return item.result.get("created_id") or item.result.get("updated_id")

    def course_id(self, ref: str | None) -> str | None:
        if ref is None:
            return None
        if ref.startswith("course:"):
            return ref.removeprefix("course:")
        found = self.written(ref.removeprefix("item:"))
        if found is None:
            raise AppError("import.course_ref_missing", 422)
        return found

    def term(self, ref: str | None, course_id: str | None, day: date | None) -> str:
        if ref is not None:
            return ref.removeprefix("term:")
        course_terms: list[str] | None = None
        if course_id is not None:
            if course_id not in self.course_terms:
                course = academics.course_out(
                    self.ctx, academics.get_course_row(self.ctx, course_id)
                )
                self.course_terms[course_id] = list(course.term_ids)
            course_terms = self.course_terms[course_id]
        spans = {t: self.term_dates(t) for t in course_terms or []}
        found = dates.pick_term(self.term_id, course_terms, day, spans)
        if found is None:
            raise AppError("import.term_unresolved", 422)
        return found

    def term_dates(self, term_id: str) -> dates.TermDates:
        if term_id not in self.terms:
            self.terms[term_id] = term_dates_of(self.ctx, academics.get_term_row(self.ctx, term_id))
        return self.terms[term_id]

    def meeting_weeks(self, item: ImportsItem) -> tuple[str, str, int, int | None]:
        """A meeting item's course, term and weeks; raises when it cannot be placed (validation
        flags most of these)."""
        d = _data(item, MeetingData)
        course_id = self.course_id(d.course_ref)
        assert course_id is not None
        term_id = self.term(d.term_ref, course_id, d.first_date)
        weeks = (self.term_dates(term_id)).weeks
        start_week, end_week, problem = dates.meeting_weeks(
            d.first_date, d.last_date, d.start_week, d.end_week, weeks
        )
        if problem:
            # Never placed in the term's first week instead.
            raise AppError(problem, 422, term_id=term_id)
        return course_id, term_id, start_week or 1, end_week

    def category_ids(self, course_id: str) -> dict[str, str]:
        if course_id not in self.categories:
            book = deps.call(self.ctx, "grading.gradebook.get", {"course_id": course_id})
            self.categories[course_id] = {c["key"]: c["id"] for c in book["categories"]}
        return self.categories[course_id]


def _local_iso(day: date, at: time | None) -> str:
    return datetime.combine(day, at or time(0, 0)).isoformat()


def _data[M: BaseModel](item: ImportsItem, model: type[M]) -> M:
    """The item's draft as its type's model (`schemas.draft`): fields are read by name."""
    found = draft(item.type, item.data)
    assert isinstance(found, model), f"{item.type} is not {model.__name__}"
    return found


def _write_course(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Creates a course in the session's Program."""
    d = _data(item, CourseData)
    term_ids = d.term_ids or ([c.term_id] if c.term_id else [])
    if not term_ids:
        raise AppError("import.term_unresolved", 422)
    # Every field but the one only the review reads (a course of that code exists already).
    fields = d.model_dump(mode="json", exclude_none=True, exclude={"term_ids", *_REVIEW["course"]})
    out = deps.call(
        c.ctx,
        "academics.course.create",
        {"program_id": c.row.program_id, "term_ids": term_ids, **fields},
    )
    return {"created_id": out["id"]}


def _applied[K: str](changes: Mapping[K, FieldChange]) -> dict[K, Any]:
    """The changes the user kept, by field."""
    return {name: change.new for name, change in changes.items() if change.apply}


def _write_course_patch(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Applies the accepted field changes to an existing course."""
    d = _data(item, CoursePatchData)
    changes = _applied(d.changes)
    if not changes:
        return {"updated_id": d.course_id, "reused": True}
    out = deps.call(c.ctx, "academics.course.update", {"course_id": d.course_id, **changes})
    return {"updated_id": out["id"]}


def _write_category(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Reuses the course's category with the item's key; an item without a key, or with one the
    course does not have, creates a category (a free key is picked when there is none)."""
    d = _data(item, CategoryData)
    course_id = c.course_id(d.course_ref)
    assert course_id is not None
    known = c.category_ids(course_id)
    if d.key in known:
        return {"created_id": known[d.key], "reused": True}
    out = deps.call(
        c.ctx,
        "grading.category.create",
        {"course_id": course_id, "name": d.name, **({"key": d.key} if d.key else {})},
    )
    known[out["key"]] = out["id"]
    return {"created_id": out["id"]}


def _assessment_source(c: _Commit) -> str:
    return source(c.row.source_kind).assessment


def _category_of(c: _Commit, course_id: str, ref: str | None) -> str | None:
    """An assessment item's category: a written item, or a built-in key (made when the course
    does not have it yet)."""
    if ref is not None and ref.startswith("item:"):
        return c.written(ref.removeprefix("item:"))
    if ref is None or not ref.startswith("key:"):
        return None
    key = ref.removeprefix("key:")
    known = c.category_ids(course_id)
    if key not in known:
        name = next((t["name"] for t in _builtin_categories() if t["key"] == key), key.title())
        out = deps.call(
            c.ctx, "grading.category.create", {"course_id": course_id, "name": name, "key": key}
        )
        known[key] = out["id"]
    return known[key]


def _write_bound_assessment(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Binds an assessment made by hand: it takes the source, its values stay (M09 offers the
    platform's differing ones as updates)."""
    d = _data(item, AssessmentData)
    course_id = c.course_id(d.course_ref)
    bound = d.existing_assessment_id
    assert bound is not None
    row = grading.find_assessment_rows(c.ctx, [bound]).get(bound)
    if not d.source_ref or row is None or row.course_id != course_id:
        raise not_found("assessment", bound)
    grading.set_source(c.ctx, bound, (_assessment_source(c), d.source_ref))
    return {"updated_id": bound, "bound": True}


def _assessment_entry(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    d = _data(item, AssessmentData)
    course_id = c.course_id(d.course_ref)
    assert course_id is not None
    return {
        "title": d.title,
        "category_id": _category_of(c, course_id, d.category_ref),
        "weight": d.weight or 0,
        "due_date": d.due_date,
        "due_time": d.due_time if d.due_date else None,
        "note": d.note,
        "points_earned": d.points_earned,
        "points_possible": d.points_possible,
        "dropped": d.dropped,
        "source_kind": _assessment_source(c),
        "source_ref": d.source_ref or f"import:{item.id}",
    }


def _assessment_results(out: dict[str, Any], entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    created = {a["source_ref"]: a["id"] for a in out["created"]}
    reused = {a["source_ref"]: a["assessment_id"] for a in out["skipped"]}
    return [
        {"created_id": created[e["source_ref"]]}
        if e["source_ref"] in created
        else {"created_id": reused[e["source_ref"]], "reused": True}
        for e in entries
    ]


def _section_entry(c: _Commit, item: ImportsItem) -> tuple[str, dict[str, Any]]:
    """A meeting item's course and its `schedule.section.create_many` entry: the time with its
    own weeks, under its section code."""
    d = _data(item, MeetingData)
    course_id, term_id, start_week, end_week = c.meeting_weeks(item)
    section: dict[str, Any] = {
        "term_id": term_id,
        "type_code": d.type_code,
        "section_code": d.section_code.strip(),
        "weeks": {"recurrence": d.recurrence, "start_week": start_week, "end_week": end_week},
        "meetings": [
            {
                "weekday": d.weekday,
                "start_time": d.start_time.isoformat(),
                "end_time": d.end_time.isoformat(),
                "location": d.location,
                "source_kind": c.row.source_kind,
                "source_ref": d.source_ref or f"import:{item.id}",
            }
        ],
    }
    if d.instructor:
        section["instructor"] = d.instructor
    return course_id, section


def _entry(c: _Commit, item: ImportsItem) -> tuple[str, dict[str, Any]]:
    if item.id not in c.entries:
        c.entries[item.id] = _section_entry(c, item)
    return c.entries[item.id]


def _sections(group: list[tuple[ImportsItem, dict[str, Any]]]) -> list[dict[str, Any]]:
    """The group's `schedule.section.create_many` entries: one per item under a code (the
    schedule joins them), else one section holding all of the times."""
    entries = [e for _, e in group]
    if entries[0]["section_code"] or len(entries) == 1:
        return entries
    return [{**entries[0], "meetings": [m for e in entries for m in e["meetings"]]}]


def _place_section(c: _Commit, item: ImportsItem) -> None:
    """Writes the meeting item with the other items of its section in this pass, in one call,
    so a repeated import of a whole section whose weeks changed keeps it one section. When that
    call fails, each item is written on its own and keeps its own error."""
    course_id, entry = _entry(c, item)
    group = [(item, entry)]
    # A section is named by its code; times without one are one section when they have the
    # same instructor and weeks (a TA's office hours on two days), else each its own.
    keys = ("term_id", "type_code", "section_code")
    if not entry["section_code"]:
        keys += ("instructor", "weeks")
    if entry["section_code"] or entry.get("instructor"):
        for other in c.pending:
            if other.type != "meeting" or other.id == item.id or other.id in c.placed:
                continue
            try:
                other_course, other_entry = _entry(c, other)
            except AppError:
                continue  # fails on its own turn
            if other_course == course_id and all(other_entry.get(k) == entry.get(k) for k in keys):
                group.append((other, other_entry))
    try:
        with c.savepoint():
            out = deps.call(
                c.ctx,
                "schedule.section.create_many",
                {"course_id": course_id, "sections": _sections(group)},
            )
    except AppError:
        if len(group) == 1:
            raise
        group = group[:1]
        out = deps.call(
            c.ctx, "schedule.section.create_many", {"course_id": course_id, "sections": [entry]}
        )
    meetings = {m["source_ref"]: m for s in out["items"] for m in s["meetings"]}
    for member, e in group:
        meeting = meetings[e["meetings"][0]["source_ref"]]
        c.placed[member.id] = (meeting, meeting["id"] in out["created_ids"])


def _write_meeting(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Adds a weekly time with its own weeks and cancelled days to its section, found by its
    code; a time of that code that runs in other weeks becomes a section of its own
    (`schedule.section.create_many`), so no class the file does not have is added."""
    d = _data(item, MeetingData)
    if item.id not in c.placed:
        _place_section(c, item)
    meeting, created = c.placed[item.id]
    meeting_id = meeting["id"]
    cancelled = [day.isoformat() for day in d.exceptions]
    # A repeated import takes back the cancellations it wrote before that the file no longer
    # has; the user's own changes stay.
    for exc in meeting["exceptions"]:
        day = str(exc["original_date"])
        if exc["imported"] and day not in cancelled:
            deps.call(
                c.ctx,
                "schedule.exception.delete",
                {"meeting_id": meeting_id, "original_date": day},
            )
    skipped: list[dict[str, str]] = []
    for day in cancelled:
        try:
            deps.call(
                c.ctx,
                "schedule.exception.upsert",
                {
                    "meeting_id": meeting_id,
                    "original_date": day,
                    "kind": "cancelled",
                    "imported": True,
                },
            )
        except AppError as exc:
            # Not a class day of the meeting (a break week, outside its weeks): reported so
            # the user is told which dates were left out.
            skipped.append({"date": day, "code": exc.code})
    result: dict[str, Any] = {"created_id": meeting_id} if created else {"updated_id": meeting_id}
    if skipped:
        result["skipped_exceptions"] = skipped
    return result


def _event_entry(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """A calendar event (course or term scoped)."""
    d = _data(item, EventData)
    course_id = c.course_id(d.course_ref)
    if d.date is None:
        raise AppError("import.date_unresolved", 422)
    end_day = d.end_date or d.date
    all_day = d.all_day or d.start_time is None
    if all_day or d.start_time is None:
        when: dict[str, Any] = {"start_date": d.date.isoformat(), "end_date": end_day.isoformat()}
    else:
        when = {
            "start_at": _local_iso(d.date, d.start_time),
            "end_at": _local_iso(end_day, d.end_time or d.start_time),
        }
    term_id = d.term_ref.removeprefix("term:") if d.term_ref else c.term_id
    return {
        "title": d.title,
        **when,
        "all_day": all_day,
        "course_id": course_id,
        "term_id": term_id if course_id is None else None,
        "type_code": d.type_code,
        "location": d.location,
        "source_kind": written_source_kind("event", c.row.source_kind),
        "source_ref": shared_source_ref("event", item.data, item.id, course_id),
    }


def _event_results(out: dict[str, Any], entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # One event per entry, in order (a batch never holds two entries of one source).
    created = set(out["created_ids"])
    return [
        {"created_id": e["id"]} if e["id"] in created else {"updated_id": e["id"]}
        for e in out["items"]
    ]


def _task_entry(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """A task; one with the same source is reused (one read again with changes is a
    `task_patch` instead)."""
    d = _data(item, TaskData)
    course_id = c.course_id(d.course_ref)
    task: dict[str, Any] = {
        "title": d.title,
        "notes": d.notes or "",
        "location": d.location,
        "due_date": d.due_date,
        "due_time": d.due_time if d.due_date else None,
        "priority": d.priority if d.priority != "none" else None,
        "course_id": course_id,
        "source_kind": written_source_kind("task", c.row.source_kind),
        "source_ref": shared_source_ref("task", item.data, item.id, course_id),
    }
    if c.row.source_kind == paste.KIND:
        task |= paste.task_fields(c.row)
    return task


def _task_results(out: dict[str, Any], entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    reused = {s["index"]: s["task_id"] for s in out["skipped"]}
    created = iter(out["created"])  # the entries not reused, in order
    return [
        {"created_id": reused[i], "reused": True}
        if i in reused
        else {"created_id": next(created)["id"]}
        for i in range(len(entries))
    ]


def _unchanged_since_read[K: str](changes: Mapping[K, FieldChange], now: dict[str, Any]) -> None:
    """A change replaces the value it was read against, never a newer one: when a field it would
    write holds something else now (the sync followed the platform, the user edited it), the item
    fails with `import.changed_since_read` and nothing of it is written (M08 §6.2)."""
    for name, change in changes.items():
        if change.apply and not same_value(now.get(name), change.old):
            raise AppError("import.changed_since_read", 409, field=name)


def _write_assessment_patch(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Gives an assessment of the course the new deadline the user kept (its to-do follows)."""
    d = _data(item, AssessmentPatchData)
    changes = _applied(d.changes)
    if not changes:
        return {"updated_id": d.assessment_id, "reused": True}
    course_id = c.row.target.get("course_id")
    page = deps.call(c.ctx, "grading.assessment.list", {"course_id": course_id, "limit": 500})
    now = next((a for a in page.get("items", []) if a["id"] == d.assessment_id), None)
    if now is None:
        raise not_found()
    _unchanged_since_read(d.changes, now)
    deps.call(c.ctx, "grading.assessment.update", {"assessment_id": d.assessment_id, **changes})
    return {"updated_id": d.assessment_id}


def _write_class_change(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """One class cancelled or moved. Written as the user's own change (not `imported`), so a
    later ICS import of the timetable does not take it back; upserting one day's change again
    replaces it."""
    d = _data(item, ClassChangeData)
    sections = deps.call(
        c.ctx, "schedule.section.list", {"course_id": c.row.target.get("course_id")}
    )
    meeting = next(
        (m for sec in sections["items"] for m in sec["meetings"] if m["id"] == d.meeting_id),
        None,
    )
    if meeting is None:
        raise not_found()
    day = d.original_date.isoformat()
    # That day as it was read (held, or the change already on it): never over a newer one.
    now = class_day(meeting.get("exceptions") or [], day)
    read = d.before.day.model_dump(mode="json") if d.before.day else None
    if not same_day(now, read):
        raise AppError("import.changed_since_read", 409, field="original_date")
    change: dict[str, Any] = {
        "meeting_id": d.meeting_id,
        "original_date": day,
        "kind": "cancelled" if d.cancelled else "moved",
    }
    if not d.cancelled:
        change |= {
            "new_date": (d.new_date or d.original_date).isoformat(),
            "new_start_time": d.start_time,
            "new_end_time": d.end_time,
            "new_location": d.location,
        }
    out = deps.call(c.ctx, "schedule.exception.upsert", change)
    return {"updated_id": out["id"]}


def _write_task_patch(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Gives a to-do an earlier import made the changes the user kept; the user's own fields
    (priority, notes, done) stay."""
    d = _data(item, TaskPatchData)
    changes = _applied(d.changes)
    if not changes:
        return {"updated_id": d.task_id, "reused": True}
    _unchanged_since_read(d.changes, deps.call(c.ctx, "tasks.item.get", {"task_id": d.task_id}))
    deps.call(c.ctx, "tasks.item.update", {"task_id": d.task_id, **changes})
    return {"updated_id": d.task_id}


def _write_event_patch(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Gives an event an earlier import made the changes the user kept, on top of what it says
    now (a new start without an end keeps its length)."""
    d = _data(item, EventPatchData)
    ctx, event_id = c.ctx, d.event_id
    changes = _applied(d.changes)
    if not changes:
        return {"updated_id": event_id, "reused": True}
    update: dict[str, Any] = {"event_id": event_id}
    event = deps.call(ctx, "schedule.event.get", {"event_id": event_id})
    program = academics.get_program_row(ctx, c.row.program_id)
    now = event_fields(event, ZoneInfo(program.timezone))
    _unchanged_since_read(d.changes, now)
    for name in ("title", "location"):
        if name in changes:
            update[name] = changes[name]
    if changes.keys() & {"date", "start_time", "end_time"}:
        day = date.fromisoformat(changes.get("date", now["date"]))
        start = changes.get("start_time", now["start_time"])
        if start is None:  # stays a whole-day event, on its new day (as many days long)
            update["start_date"] = day.isoformat()
        else:
            update |= {"start_at": _local_iso(day, time.fromisoformat(start)), "all_day": False}
            # It ends when it said (or now says) on its day; one past midnight keeps its length
            # (a whole-day event becoming timed needs its end: its start then).
            end = changes.get("end_time") or (start if event["all_day"] else now["end_time"])
            if time.fromisoformat(end) >= time.fromisoformat(start) or event["all_day"]:
                update["end_at"] = _local_iso(
                    day, max(time.fromisoformat(end), time.fromisoformat(start))
                )
    deps.call(ctx, "schedule.event.update", update)
    return {"updated_id": event_id}


@dataclass(frozen=True)
class _Together:
    """Items written with others of their kind in one `create_many` call: `group` is the call's
    scope (the course for assessments, the Program otherwise), `entry` an item's entry,
    `results` each entry's item result from the call's answer."""

    capability: str
    limit: int  # the capability's max_length
    group: Callable[[_Commit, ImportsItem], str]
    entry: Callable[[_Commit, ImportsItem], dict[str, Any]]
    args: Callable[[_Commit, str, list[dict[str, Any]]], dict[str, Any]]
    results: Callable[[dict[str, Any], list[dict[str, Any]]], list[dict[str, Any]]]


def _in_program(c: _Commit, item: ImportsItem) -> str:
    return c.row.program_id


def _in_course(c: _Commit, item: ImportsItem) -> str:
    course_id = c.course_id(item.data.get("course_ref"))
    assert course_id is not None
    return course_id


Writer = Callable[[_Commit, ImportsItem], dict[str, Any]]


@dataclass(frozen=True)
class _Kind:
    """How the commit writes one item type: `order` (courses first, then what hangs off them,
    M08 §2), and `write` (one item at a time) and/or `together` (with others of its kind and
    scope in one call; `write` then serves the items `alone` picks out)."""

    order: int
    write: Writer | None = None
    together: _Together | None = None
    alone: Callable[[ImportsItem], bool] = lambda item: False


# One row per item type (checked against `ImportItem` when the module loads).
_KINDS: Mapping[str, _Kind] = every_type(
    {
        "course": _Kind(0, _write_course),
        "course_patch": _Kind(0, _write_course_patch),
        "category": _Kind(1, _write_category),
        "assessment": _Kind(
            2,
            # Bound to one made by hand: its own write.
            _write_bound_assessment,
            _Together(
                "grading.assessment.create_many",
                200,
                _in_course,
                _assessment_entry,
                lambda c, course_id, entries: {"course_id": course_id, "assessments": entries},
                _assessment_results,
            ),
            alone=lambda item: bool(item.data.get("existing_assessment_id")),
        ),
        "meeting": _Kind(2, _write_meeting),
        "event": _Kind(
            2,
            together=_Together(
                "schedule.event.create_many",
                100,
                _in_program,
                _event_entry,
                lambda c, program_id, entries: {"program_id": program_id, "events": entries},
                _event_results,
            ),
        ),
        "task": _Kind(
            2,
            together=_Together(
                "tasks.item.create_many",
                200,
                _in_program,
                _task_entry,
                lambda c, program_id, entries: {"program_id": program_id, "items": entries},
                _task_results,
            ),
        ),
        "task_patch": _Kind(2, _write_task_patch),
        "event_patch": _Kind(2, _write_event_patch),
        "assessment_patch": _Kind(2, _write_assessment_patch),
        "class_change": _Kind(2, _write_class_change),
    },
    "committing._KINDS",
)

# Draft fields the commit does not write: only the review reads them (to warn, to show where a
# value came from, or to keep what switching an item's kind leaves aside). Every other field of
# a type's draft reaches its target (`test_every_draft_field_is_written_or_named_here`).
_REVIEW: Mapping[str, frozenset[str]] = every_type(
    {
        "course": frozenset({"existing_course_id", "source_ref"}),
        "course_patch": frozenset(),
        "category": frozenset({"weight_total"}),
        "assessment": frozenset({"due_text", "held"}),
        "meeting": frozenset({"weeks_text"}),
        "event": frozenset({"kind", "date_text"}),
        "task": frozenset({"due_text", "held"}),
        "task_patch": frozenset({"label"}),
        "event_patch": frozenset({"label"}),
        "assessment_patch": frozenset({"label"}),
        "class_change": frozenset({"label"}),
    },
    "committing._REVIEW",
)


def _together(item: ImportsItem) -> _Together | None:
    kind = _KINDS[item.type]
    return None if kind.alone(item) else kind.together


def _write(c: _Commit, item: ImportsItem) -> dict[str, Any]:
    """Writes one item through its target capability; returns the item's result."""
    if (together := _together(item)) is not None:
        return (_write_together(c, together, [item]))[0]
    writer = _KINDS[item.type].write
    assert writer is not None
    return writer(c, item)


def _write_together(c: _Commit, kind: _Together, items: list[ImportsItem]) -> list[dict[str, Any]]:
    """Writes items of one kind and scope in as few calls as the capability allows, in order:
    a call never holds two entries of one source, so a later one finds the earlier one written
    (reused or updated) as it would one at a time."""
    scope = kind.group(c, items[0])
    entries = [kind.entry(c, item) for item in items]
    results: list[dict[str, Any]] = []

    def send(call: list[dict[str, Any]]) -> None:
        out = deps.call(c.ctx, kind.capability, kind.args(c, scope, call))
        results.extend(kind.results(out, call))

    call: list[dict[str, Any]] = []
    sources: set[tuple[Any, Any]] = set()
    for entry in entries:
        source = (entry.get("source_kind"), entry.get("source_ref"))
        if source in sources or len(call) == kind.limit:
            send(call)
            call, sources = [], set()
        call.append(entry)
        sources.add(source)
    send(call)
    return results


def _builtin_categories() -> list[dict[str, str]]:
    from semestra.modules.grading.presets import BUILTIN_CATEGORIES

    return BUILTIN_CATEGORIES


async def commit(ctx: Ctx, inp: CommitInput) -> tuple[ImportSessionDetail, dict[str, int]]:
    c, created = await ctx.run(_begin_commit, inp)
    # Called inside the commit transaction after every item was written; raising rolls back the
    # whole commit (M08 §5).
    for hook in _commit_hooks.get(c.row.source_kind, []):
        await ctx.call(hook, c.row, created)
    await _file_uploads(ctx, c.row, c)
    return await ctx.run(_finish, c)


def _begin_commit(ctx: SyncCtx, inp: CommitInput) -> tuple[_Commit, dict[str, str]]:
    row = get_session_row(ctx, inp.session_id)
    if not can_move(row.status, "committing"):
        closed = row.status in (*CLOSED, "committing")
        code = "import.session_closed" if closed else "import.session_not_ready"
        raise AppError(code, 409, state=row.status)
    _claim(ctx, row)
    items = session_items(ctx, row.id)
    c = _Commit(ctx, row, items)
    _apply_wizard_courses(ctx, row, items, inp, c)
    created, counts = _write_items(c, items, inp.item_ids)
    c.counts = counts
    return c, created


def _finish(ctx: SyncCtx, c: _Commit) -> tuple[ImportSessionDetail, dict[str, int]]:
    row, items = c.row, c.items
    row.committed_at = row.committed_at or ctx.now
    row.text = None
    move(ctx, row, "committed", c.counts)
    revalidate(ctx, row, items)
    failed = {i.id for i in items if i.result and i.result.get("error_code")}
    return detail(ctx, row, item_ids=failed if for_agent(ctx) else None), c.counts


def _claim(ctx: SyncCtx, row: ImportsSession) -> None:
    """Claims the session with a conditional write: a second commit sent at the same time (a
    double click, a repeated tool call) finds it taken instead of writing every item again.
    It is also the write before the first SAVEPOINT: SQLite (pysqlite) would otherwise make that
    savepoint the outer transaction and commit it on release, so a failing hook could not roll
    back."""
    claimed = ctx.db.execute(
        update(ImportsSession)
        .where(
            ImportsSession.id == row.id,
            ImportsSession.status == row.status,
            ImportsSession.updated_at == row.updated_at,
        )
        .values(status="committing", updated_at=ctx.now)
        .execution_options(synchronize_session=False)
    )
    if claimed.rowcount != 1:  # pyright: ignore[reportAttributeAccessIssue]
        now = ctx.db.scalar(select(ImportsSession.status).where(ImportsSession.id == row.id))
        if now != row.status:  # another commit took it (or the session was discarded)
            raise AppError("import.session_closed", 409, state=now)
        # Same status, newer version: an item was edited while this commit was sent. Nothing
        # was written; sending it again commits what the session holds now.
        raise AppError("import.session_changed", 409)
    move(ctx, row, "committing")
    row.updated_at = ctx.now


def _apply_wizard_courses(
    ctx: SyncCtx, row: ImportsSession, items: list[ImportsItem], inp: CommitInput, c: _Commit
) -> None:
    """The term wizard created (or picked) the courses itself: their items count as written,
    and course items it left out are rejected with what belongs to them."""
    if inp.wizard_courses is None:
        if target_of(row).kind == "term_wizard":
            raise AppError("import.term_unresolved", 422)
        return
    if target_of(row).kind != "term_wizard":
        raise AppError("common.validation", 422, errors=[{"loc": ["wizard_courses"]}])
    mapped = {w.item_id: w.course_id for w in inp.wizard_courses}
    for item_id, course_id in mapped.items():
        item = c.by_id.get(item_id)
        if item is None or item.type != "course":
            raise not_found()
        course = academics.course_out(ctx, academics.get_course_row(ctx, course_id))
        if course.program_id != row.program_id:
            raise not_found()
        item.result = {"created_id": course_id, "reused": True}
        item.decision = "accept"
        if c.term_id is None and course.term_ids:
            c.term_id = course.term_ids[-1]
    # Course items the wizard did not create were removed there, with what belongs to them.
    dropped = {
        f"item:{i.id}" for i in items if i.type == "course" and i.id not in mapped and not i.result
    }
    for item in items:
        if f"item:{item.id}" in dropped or item.data.get("course_ref") in dropped:
            item.decision = "reject"
    if c.term_id is not None:
        target = dict(row.target)
        target["term_id"] = c.term_id
        row.target = target


def _write_items(
    c: _Commit, items: list[ImportsItem], item_ids: Sequence[str] | None
) -> tuple[dict[str, str], dict[str, int]]:
    """Writes the accepted items not written yet (only `item_ids` if given), each in its own
    savepoint (`_Commit.savepoint`) or with the others of its kind and scope in one, so a
    failing one keeps its error and the rest go on. Returns the written ids by item id, and
    the counts."""
    wanted = set(item_ids) if item_ids is not None else None
    todo = sorted(
        (
            i
            for i in items
            if i.decision == "accept"
            and not (i.result and not i.result.get("error_code"))
            and (wanted is None or i.id in wanted)
        ),
        key=lambda i: (_KINDS[i.type].order, i.position),
    )
    c.pending = todo
    created: dict[str, str] = {}
    counts = {"created": 0, "updated": 0, "failed": 0}

    def done(item: ImportsItem, result: dict[str, Any]) -> None:
        item.result = result
        target_id = result.get("created_id") or result.get("updated_id")
        if target_id:
            created[item.id] = target_id
        counts["updated" if result.get("updated_id") or result.get("reused") else "created"] += 1

    def failed(item: ImportsItem, exc: AppError) -> None:
        item.result = {"error_code": exc.code, "error_params": _jsonable(exc.params)}
        counts["failed"] += 1

    written: set[str] = set()
    for item in todo:
        if item.id in written:
            continue
        group = _group_of(c, item, todo, written)
        if len(group) > 1:
            # Items of one kind and scope go in one call, at the place of the first; when it
            # fails, each is written on its own below and keeps its own error.
            kind = _together(item)
            assert kind is not None
            try:
                with c.savepoint():
                    results = _write_together(c, kind, group)
            except AppError:
                pass
            else:
                for member, result in zip(group, results, strict=True):
                    done(member, result)
                    written.add(member.id)
                continue
        written.add(item.id)
        try:
            with c.savepoint():
                result = _write(c, item)
        except AppError as exc:
            failed(item, exc)
            continue
        done(item, result)
    for item in items:
        if item.result and not item.result.get("error_code"):
            target_id = item.result.get("created_id") or item.result.get("updated_id")
            if target_id:
                created.setdefault(item.id, target_id)
    return created, counts


def _group_of(
    c: _Commit, item: ImportsItem, todo: list[ImportsItem], written: set[str]
) -> list[ImportsItem]:
    """The items still to write that go in one call with `item`: same kind and scope."""
    kind = _together(item)
    if kind is None:
        return [item]
    try:
        scope = kind.group(c, item)
    except AppError:
        return [item]  # fails on its own

    def same(other: ImportsItem) -> bool:
        if other.id in written or _together(other) is not kind:
            return False
        try:
            return kind.group(c, other) == scope
        except AppError:
            return False

    return [other for other in todo if other is item or same(other)]


def _jsonable(params: dict[str, Any]) -> dict[str, Any]:
    return {
        k: v for k, v in params.items() if isinstance(v, str | int | float | bool | list | dict)
    }


async def _file_uploads(ctx: Ctx, row: ImportsSession, c: _Commit) -> None:
    """A syllabus becomes a file of its course (M07), once that course exists, unless the user
    unticked "Also save to the course files" (`source_meta.keep_files: false`) or the course
    already has a file with the same bytes (said in the session's notes)."""
    if row.source_kind != "syllabus" or row.source_meta.get("keep_files") is False:
        return
    uploads = await ctx.run(session_uploads, row.id)
    if not uploads:
        return
    target = target_of(row)
    course_ids = [target.course_id] if target.course_id else []
    if not course_ids:
        course_ids = [
            cid
            for i in c.by_id.values()
            if i.type in ("course", "course_patch") and (cid := c.written(i.id))
        ]
    if len(course_ids) != 1:
        return  # several courses from several files: which file is whose is not tracked
    storage = get_storage(ctx)
    refs = [dict(r) for r in row.source_refs]
    for upload in uploads:
        key = upload.storage_key
        if await ctx.run(_drop_if_filed, course_ids[0], upload):
            for ref in refs:
                if ref.get("upload_id") == upload.id:
                    ref["warning_code"] = "import.upload_already_filed"
            continue
        try:
            # The copy is not counted against the quota on top of the upload it replaces.
            staged = await deps.stage_course_file(
                ctx,
                course_id=course_ids[0],
                filename=upload.filename,
                chunks=storage.open(key),
                replaces=upload.size_bytes,
            )
            if staged is None:
                raise AppError("import.target_unavailable", 422, capability="files")
            async with discard_on_error(ctx, [staged.stored.key]):
                await ctx.run(_file_upload, course_ids[0], upload, staged)
        except AppError as exc:
            log.info("import_upload_not_filed", code=exc.code)
            for ref in refs:
                if ref.get("upload_id") == upload.id:
                    ref["warning_code"] = "import.upload_not_filed"
            continue
        delete_after_commit(ctx, [key])
    row.source_refs = refs


def _drop_if_filed(ctx: SyncCtx, course_id: str, upload: ImportsUpload) -> bool:
    """The course already has this file: no second copy, and the upload goes as it would once
    filed (it is not kept taking storage)."""
    if not deps.course_has_file(ctx, course_id, upload.filename, upload.size_bytes, upload.sha256):
        return False
    key = upload.storage_key
    ctx.db.delete(upload)
    delete_after_commit(ctx, [key])
    return True


def _file_upload(ctx: SyncCtx, course_id: str, upload: ImportsUpload, staged: Any) -> None:
    """The upload becomes the course's file: its row goes first, so the quota check counts the
    bytes once; the savepoint brings it back if the file is refused."""
    with events.savepoint(ctx):
        ctx.db.delete(upload)
        ctx.db.flush()
        deps.add_course_file(ctx, course_id, staged)
