"""What a new announcement changes (M09 §4.3): a deadline, a class, a calendar event.

Teachers often move a date only in an announcement ("Lab 3 is now due Monday", "no lecture this
Thursday", "the midterm is in EX100"), not in the fields the sync reads. The tool
`lms.announcement.find_changes` reads announcements the user or a routine (M12 自动任务, the
preset on new announcements) asks for: the model only says which of the course's deadlines,
classes and events it changes and how, as written; which object that is and what day "next
Monday" means is worked out here. What it finds becomes one import (M08, source
`lms_announcement`) of changes to the user's own objects, each with the value it replaces and the
sentence it was read from; nothing is written before the user goes through its review. An event
on the platform's calendar follows the platform and is never changed here.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Annotated, Any, Literal
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel, Field
from sqlalchemy import select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.academics.schemas import Id
from semestra.modules.grading import service as grading
from semestra.modules.grading.schemas import AssessmentListInput
from semestra.modules.imports import dates
from semestra.modules.imports import service as imports
from semestra.modules.imports.schemas import (
    Confidence,
    Evidence,
    NewItem,
    SessionCreateInput,
    SessionTarget,
)
from semestra.modules.lms import html
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import LmsAnnouncement, LmsCalendarEvent, LmsCourseLink
from semestra.modules.lms.sync.stage import hold
from semestra.modules.schedule.one_off import list_events
from semestra.modules.schedule.schemas import EventListInput
from semestra.modules.schedule.sections import list_sections
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.schemas import TaskQueryInput

log = structlog.get_logger()

SOURCE_KIND = "lms_announcement"
PURPOSE = "extraction"
MAX_TEXT = 12_000
# The course's objects offered to the model: what can still change (not long past). Every weekly
# class, then the dated ones nearest the announcement, so a course with hundreds of assignments
# still shows its classes and events.
MAX_CANDIDATES = 150
PAST_DAYS = 7
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

# --- what the model reads -------------------------------------------------------------------

E = ai.Evidenced
ChangeKind = Literal["deadline", "class_cancelled", "class_moved", "event_changed", "new_event"]
Day = date
Shift = Literal["later", "earlier"]


class ChangeX(BaseModel):
    kind: E[ChangeKind] = Field(
        default_factory=E[ChangeKind],
        description="deadline: an item's due date or time changes; class_cancelled / "
        "class_moved: one class meeting does not happen / happens at another day, time or "
        "place; event_changed: a calendar event's day, time or place changes; new_event: a "
        "one-off session or exam that is not in the list",
    )
    item: E[str] = Field(
        default_factory=E[str],
        description="The key of the listed item it changes (A1, T2, C3, E4, L5); null for "
        "new_event",
    )
    shift: E[Shift] = Field(
        default_factory=E[Shift],
        description="Whether the new day is later or earlier than the item's current one, when "
        "the announcement says so (an extension or a postponement is later)",
    )
    class_day_text: E[str] = Field(
        default_factory=E[str],
        description="class_cancelled / class_moved: the day of the class that changes, exactly "
        "as written ('this Thursday', 'Dec 4')",
    )
    class_day: E[Day] = Field(
        default_factory=E[Day], description="That day as YYYY-MM-DD, only when written in full"
    )
    day_text: E[str] = Field(
        default_factory=E[str],
        description="The new day exactly as written ('Monday, December 1', 'next Friday')",
    )
    day: E[Day] = Field(
        default_factory=E[Day], description="The new day as YYYY-MM-DD, only when written in full"
    )
    start_time: E[time] = Field(
        default_factory=E[time], description="New due time or start time, HH:MM 24-hour"
    )
    end_time: E[time] = Field(default_factory=E[time], description="New end time, HH:MM 24-hour")
    location: E[str] = Field(default_factory=E[str], description="New room or place")
    title: E[str] = Field(default_factory=E[str], description="new_event: its name")


class AnnouncementChanges(BaseModel):
    changes: list[ChangeX] = Field(default_factory=list)


INSTRUCTIONS = """This is an announcement a teacher posted to a course. List only the changes it \
makes to the dates, times or places of the items below, and one-off sessions or exams it adds:
{items}

Rules:
- Report a change only when the announcement states it; leave out reminders that repeat the \
current date, general news, and anything about other courses.
- Refer to an item by its key. Give days exactly as written; give YYYY-MM-DD only when the text \
writes the full date. Never work out a date yourself.
- Say whether a moved date is later or earlier only when the announcement says so ("extended", \
"postponed", "moved up").
- When no change is stated, return an empty list."""


# --- the course's objects -------------------------------------------------------------------


@dataclass
class Candidate:
    key: str
    kind: Literal["assessment", "task", "meeting", "event", "platform"]
    id: str
    label: str
    line: str  # what the model is shown
    before: dict[str, Any]  # the fields a change replaces, as they are now
    weekday: int | None = None  # a meeting's
    exceptions: list[Any] = field(default_factory=lambda: [])  # a meeting's changed days


@dataclass
class Course:
    link: LmsCourseLink
    course_id: str
    program_id: str
    tz: ZoneInfo
    posted: date  # the announcement's day, in the Program's time zone
    term: dates.TermDates | None
    candidates: dict[str, Candidate] = field(default_factory=lambda: {})
    # Every event of the course, the platform's too, as (title, day): a "new" one already there
    # (even one not listed for the model) is not imported again.
    known: set[tuple[str, str]] = field(default_factory=lambda: set())


def _iso(value: date | time | None) -> str | None:
    return value.isoformat() if value is not None else None


def _hm(value: time | None) -> str:
    return value.strftime("%H:%M") if value is not None else ""


def _term_dates(ctx: SyncCtx, term_id: str) -> dates.TermDates:
    return imports.term_dates_of(ctx, academics.get_term_row(ctx, term_id))


def _course(ctx: SyncCtx, link: LmsCourseLink, posted_at: datetime | None) -> Course:
    program = academics.get_program_row(ctx, link.program_id)
    tz = ZoneInfo(program.timezone)
    posted = (posted_at or ctx.now).astimezone(tz).date()
    course = academics.course_out(ctx, academics.get_course_row(ctx, link.course_id))
    spans = [_term_dates(ctx, t) for t in course.term_ids]
    term = next((s for s in spans if s.contains(posted)), spans[-1] if spans else None)
    out = Course(link, link.course_id, link.program_id, tz, posted, term)
    _candidates(ctx, out)
    return out


@dataclass
class _Found:
    candidate: Candidate
    day: date | None  # what puts it near the announcement; None: no date (or every week)


def _key(title: str, day: date) -> tuple[str, str]:
    return (title.strip().casefold(), day.isoformat())


def _candidates(ctx: SyncCtx, c: Course) -> None:
    """The course's deadlines, weekly classes and events that can still change, keyed for the
    model (A1, T2, C3, E4, L5): every class, then the dated ones nearest the announcement's day,
    up to `MAX_CANDIDATES` (those without a date last)."""
    since = date.fromordinal(c.posted.toordinal() - PAST_DAYS)
    found: list[_Found] = []
    page = grading.list_assessments(ctx, AssessmentListInput(course_id=c.course_id, limit=500))
    for a in page.items:
        if a.dropped or a.status == "graded" or (a.due_date and a.due_date < since):
            continue
        due = f"due {a.due_date} {_hm(a.due_time)}".rstrip() if a.due_date else "no due date"
        found.append(_Found(
            Candidate(
                "A", "assessment", a.id, a.title, f"{a.title} ({due})",
                {"due_date": _iso(a.due_date), "due_time": _iso(a.due_time)},
            ),
            a.due_date,
        ))  # fmt: skip
    todo = tasks.query_tasks(
        ctx, TaskQueryInput(program_id=c.program_id, course_id=c.course_id, limit=500)
    )
    for t in todo.items:
        # A to-do of an assessment follows it: the assessment is offered instead.
        if t.assessment_id is not None or (t.due_date and t.due_date < since):
            continue
        due = f"due {t.due_date} {_hm(t.due_time)}".rstrip() if t.due_date else "no due date"
        found.append(_Found(
            Candidate(
                "T", "task", t.id, t.title, f"{t.title} ({due})",
                {"due_date": _iso(t.due_date), "due_time": _iso(t.due_time)},
            ),
            t.due_date,
        ))  # fmt: skip
    classes: list[Candidate] = []
    for section in list_sections(ctx, c.course_id, None):
        name = section.section_code or section.type_code
        for m in section.meetings:
            day = WEEKDAYS[m.weekday - 1]
            label = f"{name} · {day}"
            where = f", {m.location}" if m.location else ""
            classes.append(
                Candidate(
                    "C", "meeting", m.id, label,
                    f"{name} class every {day} {_hm(m.start_time)}-{_hm(m.end_time)}{where}",
                    {
                        "start_time": _iso(m.start_time),
                        "end_time": _iso(m.end_time),
                        "location": m.location,
                    },
                    weekday=m.weekday,
                    exceptions=list(m.exceptions),
                )
            )  # fmt: skip
    events = list_events(ctx, EventListInput(program_id=c.program_id, course_id=c.course_id))
    for e in events:
        c.known.add(_key(e.title, e.start_at.astimezone(c.tz).date()))
        if e.end_at.astimezone(c.tz).date() < since:
            continue
        now = imports.event_fields(e.model_dump(mode="json"), c.tz)
        line = _when(e.title, e.start_at, e.end_at, e.all_day, e.location, c.tz)
        found.append(
            _Found(
                Candidate("E", "event", e.id, e.title, line, now),
                e.start_at.astimezone(c.tz).date(),
            )
        )
    # The platform's own calendar (M09 §4.8): listed so a change to one of its events is not
    # read as a new event, and left out of the import, as these follow the platform.
    platform = ctx.db.scalars(select(LmsCalendarEvent).where(LmsCalendarEvent.link_id == c.link.id))
    for p in platform:
        c.known.add(_key(p.title, p.start_at.astimezone(c.tz).date()))
        end_at = p.end_at or p.start_at
        if end_at.astimezone(c.tz).date() < since:
            continue
        line = _when(p.title, p.start_at, end_at, p.all_day, p.location, c.tz)
        found.append(
            _Found(
                Candidate("L", "platform", p.id, p.title, line, {}),
                p.start_at.astimezone(c.tz).date(),
            )
        )
    room = max(MAX_CANDIDATES - len(classes), 0)
    near = sorted(
        found,
        key=lambda f: (f.day is None, abs((f.day - c.posted).days) if f.day else 0),
    )[:room]
    kept = {id(f.candidate) for f in near}
    # Listed by kind (deadlines, classes, events), keys numbered over all, so each is unique.
    order = ("assessment", "task", "meeting", "event", "platform")
    listed = [f.candidate for f in found if id(f.candidate) in kept] + classes
    listed.sort(key=lambda x: order.index(x.kind))
    c.candidates = {}
    for n, x in enumerate(listed, start=1):
        x.key = f"{x.key[0]}{n}"
        c.candidates[x.key] = x


def _when(
    title: str, start_at: datetime, end_at: datetime, all_day: bool, where: str | None, tz: ZoneInfo
) -> str:
    start, end = start_at.astimezone(tz), end_at.astimezone(tz)
    when = f"{start.date()}" if all_day else f"{start.date()} {_hm(start.time())}"
    if not all_day:
        when += f"-{_hm(end.time())}"
    return f"{title} ({when}{f', {where}' if where else ''})"


def _listing(c: Course) -> str:
    if not c.candidates:
        return "(none)"
    return "\n".join(f"- {x.key}: {x.line}" for x in c.candidates.values())


# --- the model's reading → import items -----------------------------------------------------


def _conf(*leaves: ai.Evidenced[Any]) -> Confidence:
    value = min((leaf.confidence for leaf in leaves if leaf.value is not None), default=1.0)
    return "high" if value >= 0.8 else "medium" if value >= 0.5 else "low"


def _quote(change: ChangeX) -> Evidence | None:
    for leaf in (change.kind, change.day_text, change.class_day_text, change.location):
        if leaf.evidence is not None and leaf.evidence.quote:
            return Evidence(quote=leaf.evidence.quote[:400])
    return None


@dataclass(frozen=True)
class _Resolved:
    day: date | None
    # A weekday alone, moving something to before its current day without the announcement
    # saying it moves earlier: perhaps meant after it ("extended to Monday"). Offered unticked.
    unsure: bool = False


def _day(
    c: Course,
    full: ai.Evidenced[date],
    text: ai.Evidenced[str],
    current: date | None = None,
    shift: Shift | None = None,
) -> _Resolved:
    """A day the announcement names: written in full, or worked out from how it is written
    against the course's term ("Week 5 Friday", "Dec 1") or the day it was posted ("next
    Monday"); a weekday alone moving something dated `current` goes the way the announcement
    says (`dates.relative`)."""
    if full.value is not None:
        return _Resolved(full.value)
    written = (text.value or "").strip()
    if (day := dates.resolve(written, c.term)) is not None:
        return _Resolved(day)
    day = dates.relative(written, c.posted, current=current, shift=shift)
    unsure = (
        day is not None
        and current is not None
        and shift is None
        and day < current
        and dates.weekday_alone(written)
    )
    return _Resolved(day, unsure)


def _current(target: Candidate | None) -> date | None:
    """The day a change moves: a deadline's due day, an event's day."""
    if target is None:
        return None
    raw = target.before.get("due_date") or target.before.get("date")
    return date.fromisoformat(raw) if raw else None


def _item(
    type_: str,
    data: dict[str, Any],
    change: ChangeX,
    confidence: Mapping[str, Confidence],
    unsure: str | None = None,
) -> NewItem:
    """`unsure`: a date field the review offers unticked and marked low, for the user to
    check (`_Resolved.unsure`)."""
    quote = _quote(change)
    confidence = dict(confidence)
    changes = data.get("changes")
    if unsure is not None and isinstance(changes, dict) and unsure in changes:
        changes[unsure]["apply"] = False
        confidence[unsure] = "low"
    return NewItem(
        type=type_,  # pyright: ignore[reportArgumentType]
        data=data,
        evidence={"change": quote} if quote else {},
        confidence={k: v for k, v in confidence.items() if k in data.get("changes", data)},
    )


def _patch(before: Mapping[str, Any], new: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """The fields a change sets to another value, each with the value it replaces."""
    return {
        name: {"old": before.get(name), "new": value, "apply": True}
        for name, value in new.items()
        if value is not None and not imports.same_value(before.get(name), value)
    }


def _short(value: str | None) -> str | None:
    """A place or a name as the model wrote it, cut to what the fields hold."""
    return value.strip()[:200] or None if value else None


# Which change an object takes, by what it is: the key names the object, while the kind is only
# how the model put it ("the midterm moves to Feb 14" read as an event change of the midterm
# assessment is still its new due day). A class can be cancelled; a deadline or an event is moved.
_MOVES = ("deadline", "event_changed", "class_moved")


def build_items(c: Course, reading: AnnouncementChanges) -> list[NewItem]:
    """The import items of what the model read: each change matched to the course's object it
    names, with the values it replaces; a change whose day cannot be worked out, that changes
    nothing (the sync already took the platform's new date, say), or that adds an event the
    course already has, is left out, and so is one to an event of the platform's calendar."""
    out: list[NewItem] = []
    seen: set[str] = set()
    for change in reading.changes:
        kind = change.kind.value
        if kind is None:
            continue
        target = c.candidates.get((change.item.value or "").strip().upper())
        if kind == "new_event":
            item = _new_event(c, change)
            if item is not None and (key := item.data["source_ref"]) not in seen:
                seen.add(key)
                out.append(item)
            continue
        if target is None:
            target = _only_class(c, kind, change)
        if target is None or target.kind == "platform":
            continue
        if target.kind == "meeting":
            item = _class_change(c, target, kind, change)
            key = f"class_change:{target.id}:{item.data['original_date']}" if item else ""
        elif kind in _MOVES:
            item = _patch_item(c, target, change)
            key = f"{target.kind}:{target.id}"
        else:
            continue  # a deadline or an event cannot be cancelled here
        if item is not None and key not in seen:
            seen.add(key)
            out.append(item)
    return out


def _new_event(c: Course, change: ChangeX) -> NewItem | None:
    title = _short(change.title.value)
    day = _day(c, change.day, change.day_text).day
    if not title or day is None or _key(title, day) in c.known:
        return None
    start, end = change.start_time.value, change.end_time.value
    data = {
        "course_ref": f"course:{c.course_id}",
        "title": title,
        "date": _iso(day),
        "start_time": _iso(start),
        "end_time": _iso(end or start),
        "all_day": start is None,
        "location": _short(change.location.value),
        # Within the course (`build.shared_source_ref` adds it when written).
        "source_ref": f"{SOURCE_KIND}:{title.lower()[:150]}:{_iso(day)}",
    }
    confidence: dict[str, Confidence] = {
        "date": _conf(change.day, change.day_text),
        "start_time": _conf(change.start_time),
    }
    return _item("event", data, change, confidence)


def _patch_item(c: Course, target: Candidate, change: ChangeX) -> NewItem | None:
    """A deadline's or an event's new day, times or place."""
    when = _day(c, change.day, change.day_text, _current(target), change.shift.value)
    start, end = change.start_time.value, change.end_time.value
    day_conf = _conf(change.day, change.day_text)
    if target.kind in ("assessment", "task"):
        changes = _patch(target.before, {"due_date": _iso(when.day), "due_time": _iso(start)})
        id_field = "assessment_id" if target.kind == "assessment" else "task_id"
        type_, day_field = f"{target.kind}_patch", "due_date"
        confidence: dict[str, Confidence] = {
            "due_date": day_conf,
            "due_time": _conf(change.start_time),
        }
    else:
        new = {"date": _iso(when.day), "start_time": _iso(start), "end_time": _iso(end)}
        changes = _patch(target.before, new | {"location": _short(change.location.value)})
        id_field, type_, day_field = "event_id", "event_patch", "date"
        confidence = {
            "date": day_conf,
            "start_time": _conf(change.start_time),
            "end_time": _conf(change.end_time),
            "location": _conf(change.location),
        }
    if not changes:
        return None
    data = {id_field: target.id, "label": target.label[:200], "changes": changes}
    return _item(type_, data, change, confidence, day_field if when.unsure else None)


def _class_change(c: Course, target: Candidate, kind: str, change: ChangeX) -> NewItem | None:
    """One day of a weekly class cancelled, or held at another day, time or place."""
    cancelled = kind == "class_cancelled"
    day = _day(c, change.day, change.day_text).day
    start, end = change.start_time.value, change.end_time.value
    location = _short(change.location.value)
    original = _day(c, change.class_day, change.class_day_text).day
    if original is None and (cancelled or (day is not None and day.isoweekday() == target.weekday)):
        # "No class on Thursday", "Thursday's lecture is in MY150": the one day named.
        original, day = day, (None if cancelled else day)
    if original is None or original.isoweekday() != target.weekday:
        return None  # no day of that class
    if not cancelled and not (day or start or location):
        return None
    data: dict[str, Any] = {
        "meeting_id": target.id,
        "label": target.label[:200],
        "original_date": _iso(original),
        "cancelled": cancelled,
        # The class's times and place, and what that day already says (M08 §6.2).
        "before": target.before
        | {"day": imports.class_day(target.exceptions, original.isoformat())},
    }
    if not cancelled:
        data |= {
            "new_date": _iso(day) if day != original else None,
            "start_time": _iso(start) or target.before.get("start_time"),
            "end_time": _iso(end) or target.before.get("end_time"),
            "location": location or target.before.get("location"),
        }
    if imports.same_day(data["before"]["day"], _as_day(data)):
        return None  # that day already says so
    confidence: dict[str, Confidence] = {
        "original_date": _conf(change.class_day, change.class_day_text)
    }
    return _item("class_change", data, change, confidence)


def _as_day(data: Mapping[str, Any]) -> dict[str, Any]:
    """A class change as the day it writes reads back (`class_day`)."""
    if data["cancelled"]:
        return {"kind": "cancelled"}
    return {
        "kind": "moved",
        "new_date": data.get("new_date") or data["original_date"],
        "new_start_time": data.get("start_time"),
        "new_end_time": data.get("end_time"),
        "new_location": data.get("location"),
    }


def _only_class(c: Course, kind: str, change: ChangeX) -> Candidate | None:
    """A class change that names no class: the course's one class on that weekday."""
    if kind not in ("class_cancelled", "class_moved"):
        return None
    # Only the day the class was on names it: a moved class's new day is no class of its own.
    day = _day(c, change.class_day, change.class_day_text).day
    if day is None and kind == "class_cancelled":
        day = _day(c, change.day, change.day_text).day
    if day is None:
        return None
    on_day = [
        x for x in c.candidates.values() if x.kind == "meeting" and x.weekday == day.isoweekday()
    ]
    return on_day[0] if len(on_day) == 1 else None


# --- the tool ---------------------------------------------------------------------------------

Status = Literal["changes", "nothing", "read_before", "not_found", "failed"]


class FoundChanges(BaseModel):
    ref: str = Field(description="As asked: `announcement:<id>`")
    title: str | None = None
    status: Status = Field(
        description="changes: what it changes waits for review at `review_url`; nothing: it "
        "changes no deadline, class or event; read_before: read before, its import (if any) is "
        "`import_id`; not_found: no such announcement of the course; failed: see `error_code`"
    )
    changes: int = Field(default=0, description="How many changes wait for review")
    import_id: str | None = None
    review_url: str | None = Field(
        default=None, description="Where the user reviews them (an app link), while they wait"
    )
    error_code: str | None = None


class FindChangesInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    refs: list[Annotated[str, Field(min_length=1, max_length=220)]] = Field(
        min_length=1,
        max_length=20,
        description="The announcements, as `announcement:<id>` (a routine's trigger `ref`, or "
        "lms.content.read's)",
    )


class FindChangesResult(BaseModel):
    announcements: list[FoundChanges]


def _text(row: LmsAnnouncement) -> str:
    return f"{row.title}\n\n{html.to_text(row.html) or ''}".strip()[:MAX_TEXT]


async def _reading(ctx: Ctx, link: LmsCourseLink, row: LmsAnnouncement) -> list[NewItem]:
    """What one announcement changes, as import items. Only reads the database."""
    c = await ctx.run(_course, link, row.posted_at)
    weekday = c.posted.strftime("%A")
    extraction = await ai.extract(
        ctx,
        PURPOSE,
        AnnouncementChanges,
        texts=[ai.PageText(page=1, text=_text(row))],
        instructions=INSTRUCTIONS.format(items=_listing(c))
        + f"\nThe announcement was posted on {weekday}, {c.posted.isoformat()}.",
        source_module="lms",
        source_ref=row.id,
        label="announcement",
    )
    return build_items(c, extraction.value)


def _add_items(ctx: SyncCtx, session_id: str, new: Sequence[NewItem]) -> None:
    imports.add_items(ctx, imports.get_session_row(ctx, session_id), new)


def _save(ctx: SyncCtx, link: LmsCourseLink, row: LmsAnnouncement, new: Sequence[NewItem]) -> str:
    """The import of one announcement's changes, ready for review."""
    detail = imports.open_session(
        ctx,
        SessionCreateInput(
            program_id=link.program_id,
            source_kind=SOURCE_KIND,
            target=SessionTarget(kind="course", course_id=link.course_id),
        ),
        module_meta={
            "lms": {"kind": "announcement", "link_id": link.id},
            "announcement": {
                "id": row.id,
                "title": row.title,
                "posted_at": row.posted_at.isoformat() if row.posted_at else None,
            },
        },
    )
    _add_items(ctx, detail.id, new)
    return detail.id


def _save_all(
    ctx: SyncCtx,
    link: LmsCourseLink,
    found: Sequence[tuple[FoundChanges, LmsAnnouncement, list[NewItem]]],
) -> None:
    """Each announcement's changes as its own import, in a savepoint of its own: one that cannot
    be saved leaves the others."""
    hold(ctx, link)  # the first write, before the savepoints (`events.savepoint`)
    for one, row, new in found:
        try:
            with events.savepoint(ctx):
                session_id = _save(ctx, link, row, new)
        except Exception:
            log.exception("lms_announcement_not_saved", announcement_id=row.id)
            one.status, one.error_code = "failed", "common.internal"
            continue
        one.status, one.changes = "changes", len(new)
        one.import_id, one.review_url = session_id, _review_url(link, session_id)


def waiting(ctx: SyncCtx, program_id: str) -> list[imports.ModuleSession]:
    """The Program's imports of announcements' changes waiting for review, newest first."""
    return imports.module_sessions(ctx, SOURCE_KIND, program_id=program_id, statuses=("ready",))


def discard_waiting(ctx: SyncCtx, program_id: str) -> None:
    """When the Program is unbound from the platform: its imports of announcements' changes
    still waiting for review go with the binding (M09 §4.3)."""
    for session in waiting(ctx, program_id):
        imports.discard(ctx, session.id)


def _review_url(link: LmsCourseLink, session_id: str) -> str:
    return f"/p/{link.program_id}/c/{link.course_id}?{urlencode({'import': session_id})}"


def _link_and_before(
    ctx: SyncCtx, course_id: str
) -> tuple[LmsCourseLink, dict[str, imports.ModuleSession]]:
    """The course's link, and the imports of its announcements' changes read before, by
    announcement."""
    academics.get_course_row(ctx, course_id)
    link = ctx.db.scalar(
        select(LmsCourseLink).where(
            LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id == course_id
        )
    )
    if link is None:
        raise lms_error("lms.course_not_linked")
    before = {
        str(s.meta.get("announcement", {}).get("id")): s
        for s in imports.module_sessions(ctx, SOURCE_KIND)
    }
    return link, before


def _announcement(ctx: SyncCtx, link_id: str, external_id: str) -> LmsAnnouncement | None:
    return ctx.db.scalar(
        select(LmsAnnouncement).where(
            LmsAnnouncement.link_id == link_id, LmsAnnouncement.external_id == external_id
        )
    )


async def find_changes(ctx: Ctx, course_id: str, refs: Sequence[str]) -> FindChangesResult:
    """Reads each announcement on its own and saves each one's changes as its own import, so one
    that fails (the model's error, the monthly limit, a change that cannot be saved) leaves the
    others. One read before is not read again: its import is given. Nothing is written until all
    are read, so the database is not held while the model answers."""
    link, before = await ctx.run(_link_and_before, course_id)
    out: list[FoundChanges] = []
    found: list[tuple[FoundChanges, LmsAnnouncement, list[NewItem]]] = []
    for ref in dict.fromkeys(refs):
        ext = ref.removeprefix("announcement:")
        row = await ctx.run(_announcement, link.id, ext)
        if row is None:
            out.append(FoundChanges(ref=ref, status="not_found"))
            continue
        one = FoundChanges(ref=ref, title=row.title, status="nothing")
        out.append(one)
        if (session := before.get(row.id)) is not None:
            one.status, one.import_id = "read_before", session.id
            if session.status == "ready":
                one.changes, one.review_url = session.items, _review_url(link, session.id)
            continue
        try:
            new = await _reading(ctx, link, row)
        except AppError as exc:  # the model's error, the monthly limit (M06 §7.1)
            log.info("lms_announcement_not_read", code=exc.code, announcement_id=row.id)
            one.status, one.error_code = "failed", exc.code
            continue
        if new:
            found.append((one, row, new))
    if found:
        await ctx.run(_save_all, link, found)
    return FindChangesResult(announcements=out)
