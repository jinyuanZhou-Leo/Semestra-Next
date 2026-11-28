"""What a new announcement changes (M09 §4.3): a deadline, a class, a calendar event.

Teachers often move a date only in an announcement ("Lab 3 is now due Monday", "no lecture this
Thursday", "the midterm is in EX100"), not in the fields the sync reads. When the sync keeps a new
announcement of a course (`announcements.stage`) that mentions a day, a time or a change, and the
user lets Semestra read announcements (`lms.read_announcements`) with a model for reading
documents, a background job reads it: the model only says which of the course's deadlines,
classes and events it changes and how, as written; which object that is and what day "next
Monday" means is worked out here. What it finds becomes one import (M08, source
`lms_announcement`) of changes to the user's own objects, each with the old value and the
sentence it was read from; the sync panel lists it and nothing is written before the user goes
through its review. The reading is a background AI call: it stops at the user's monthly limit
(M06 §7.1), and an announcement not read then is not read later.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Any, Literal
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel, Field
from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.core.errors import AppError
from semestra.core.jobs import JobCtx, enqueue, job_handler
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.grading.schemas import AssessmentListInput
from semestra.modules.imports import dates
from semestra.modules.imports import service as imports
from semestra.modules.imports.models import ImportsSession
from semestra.modules.imports.schemas import (
    Confidence,
    Evidence,
    NewItem,
    SessionCreateInput,
    SessionTarget,
)
from semestra.modules.imports.service.context import term_dates_of
from semestra.modules.lms import html
from semestra.modules.lms.models import LmsAnnouncement, LmsCourseLink
from semestra.modules.lms.settings import reads_announcements
from semestra.modules.schedule.one_off import list_events
from semestra.modules.schedule.schemas import EventListInput
from semestra.modules.schedule.sections import list_sections
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.schemas import TaskQueryInput

log = structlog.get_logger()

SOURCE_KIND = "lms_announcement"
PURPOSE = "extraction"
MAX_TEXT = 12_000
# The course's objects offered to the model: what can still change (not long past).
MAX_CANDIDATES = 80
PAST_DAYS = 7
WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

# Only an announcement that mentions a day, a time or a change is read (and paid for).
_WORDS = (
    r"\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day)?\b",
    r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b",
    r"\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b",
    r"\b\d{4}-\d{1,2}-\d{1,2}\b",
    r"\b\d{1,2}/\d{1,2}\b",
    r"\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)",
    r"\b\d{1,2}:\d{2}\b",
    r"\b(?:today|tonight|tomorrow|next week|this week)\b",
    r"\b(?:cancel(?:l?ed|s)?|postpone[ds]?|resched\w*|moved?|extend(?:ed|s)?|extension|"
    r"delay(?:ed)?|deadline|due|room|location)\b",
    r"(?:周|星期|礼拜)[一二三四五六日天]",
    r"\d{1,2}\s*月\s*\d{1,2}\s*[日号]",
    r"今天|明天|后天|下周|本周|这周|截止|延期|推迟|改到|改为|调到|停课|取消|教室|地点|考场",
)
_MENTIONS = re.compile("|".join(_WORDS), re.IGNORECASE)


def mentions_dates(text: str) -> bool:
    """Whether an announcement is worth reading: it names a day, a time, or a change."""
    return bool(_MENTIONS.search(text))


# --- what the model reads -------------------------------------------------------------------

E = ai.Evidenced
ChangeKind = Literal["deadline", "class_cancelled", "class_moved", "event_changed", "new_event"]
Day = date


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
        description="The key of the listed item it changes (A1, T2, C1, E1); null for new_event",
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
- When no change is stated, return an empty list."""


# --- the course's objects -------------------------------------------------------------------


@dataclass
class Candidate:
    key: str
    kind: Literal["assessment", "task", "meeting", "event"]
    id: str
    label: str
    line: str  # what the model is shown
    before: dict[str, Any]
    weekday: int | None = None  # a meeting's


@dataclass
class Course:
    link: LmsCourseLink
    course_id: str
    program_id: str
    tz: ZoneInfo
    posted: date  # the announcement's day, in the Program's time zone
    term: dates.TermDates | None
    candidates: dict[str, Candidate] = field(default_factory=lambda: {})


def _iso(value: date | time | None) -> str | None:
    return value.isoformat() if value is not None else None


def _hm(value: time | None) -> str:
    return value.strftime("%H:%M") if value is not None else ""


async def _course(ctx: Ctx, link: LmsCourseLink, posted_at: datetime | None) -> Course:
    program = await academics.get_program_row(ctx, link.program_id)
    tz = ZoneInfo(program.timezone)
    posted = (posted_at or ctx.now).astimezone(tz).date()
    course = await academics.course_out(ctx, await academics.get_course_row(ctx, link.course_id))
    spans = [
        await term_dates_of(ctx, await academics.get_term_row(ctx, t)) for t in course.term_ids
    ]
    term = next((s for s in spans if s.contains(posted)), spans[-1] if spans else None)
    out = Course(link, link.course_id, link.program_id, tz, posted, term)
    await _candidates(ctx, out)
    return out


async def _candidates(ctx: Ctx, c: Course) -> None:
    """The course's deadlines, weekly classes and events that can still change, keyed for the
    model (A1, T1, C1, E1)."""
    since = date.fromordinal(c.posted.toordinal() - PAST_DAYS)
    found: list[Candidate] = []
    page = await grading.list_assessments(
        ctx, AssessmentListInput(course_id=c.course_id, limit=500)
    )
    for a in page.items:
        if a.dropped or a.status == "graded" or (a.due_date and a.due_date < since):
            continue
        due = f"due {a.due_date} {_hm(a.due_time)}".rstrip() if a.due_date else "no due date"
        found.append(
            Candidate(
                f"A{len(found) + 1}", "assessment", a.id, a.title, f"{a.title} ({due})",
                {"due_date": _iso(a.due_date), "due_time": _iso(a.due_time)},
            )
        )  # fmt: skip
    todo = await tasks.query_tasks(
        ctx, TaskQueryInput(program_id=c.program_id, course_id=c.course_id, limit=500)
    )
    for t in todo.items:
        # A to-do of an assessment follows it: the assessment is offered instead.
        if t.assessment_id is not None or (t.due_date and t.due_date < since):
            continue
        due = f"due {t.due_date} {_hm(t.due_time)}".rstrip() if t.due_date else "no due date"
        found.append(
            Candidate(
                f"T{len(found) + 1}", "task", t.id, t.title, f"{t.title} ({due})",
                {"due_date": _iso(t.due_date), "due_time": _iso(t.due_time)},
            )
        )  # fmt: skip
    for section in await list_sections(ctx, c.course_id, None):
        name = section.section_code or section.type_code
        for m in section.meetings:
            day = WEEKDAYS[m.weekday - 1]
            label = f"{name} · {day}"
            where = f", {m.location}" if m.location else ""
            found.append(
                Candidate(
                    f"C{len(found) + 1}", "meeting", m.id, label,
                    f"{name} class every {day} {_hm(m.start_time)}-{_hm(m.end_time)}{where}",
                    {
                        "start_time": _iso(m.start_time),
                        "end_time": _iso(m.end_time),
                        "location": m.location,
                    },
                    weekday=m.weekday,
                )
            )  # fmt: skip
    events = await list_events(ctx, EventListInput(program_id=c.program_id, course_id=c.course_id))
    for e in events:
        start, end = e.start_at.astimezone(c.tz), e.end_at.astimezone(c.tz)
        if end.date() < since:
            continue
        when = f"{start.date()}" if e.all_day else f"{start.date()} {_hm(start.time())}"
        if not e.all_day:
            when += f"-{_hm(end.time())}"
        where = f", {e.location}" if e.location else ""
        found.append(
            Candidate(
                f"E{len(found) + 1}", "event", e.id, e.title, f"{e.title} ({when}{where})",
                {
                    "date": start.date().isoformat(),
                    "start_time": None if e.all_day else start.time().isoformat(),
                    "end_time": None if e.all_day else end.time().isoformat(),
                    "all_day": e.all_day,
                    "location": e.location,
                },
            )
        )  # fmt: skip
    # Keys are per kind's letter but numbered over all, so each is unique.
    c.candidates = {x.key: x for x in found[:MAX_CANDIDATES]}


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


def _day(c: Course, full: ai.Evidenced[date], text: ai.Evidenced[str]) -> date | None:
    """A day the announcement names: written in full, or worked out from how it is written
    against the course's term ("Week 5 Friday", "Dec 1") or the day it was posted ("next
    Monday")."""
    if full.value is not None:
        return full.value
    written = (text.value or "").strip()
    return dates.resolve(written, c.term) or dates.relative(written, c.posted)


def _item(
    type_: str,
    data: dict[str, Any],
    change: ChangeX,
    confidence: Mapping[str, Confidence],
) -> NewItem:
    quote = _quote(change)
    return NewItem(
        type=type_,  # pyright: ignore[reportArgumentType]
        data=data,
        evidence={"change": quote} if quote else {},
        confidence=dict(confidence),
    )


def _changed(data: dict[str, Any], before: dict[str, Any], names: Sequence[str]) -> bool:
    return any(data.get(n) != before.get(n) for n in names)


def build_items(c: Course, reading: AnnouncementChanges) -> list[NewItem]:
    """The import items of what the model read: each change matched to the course's object it
    names, with its new values; one that changes nothing (the sync already took the platform's
    new date, say) is left out."""
    out: list[NewItem] = []
    seen: set[str] = set()
    for change in reading.changes:
        kind = change.kind.value
        if kind is None:
            continue
        target = c.candidates.get((change.item.value or "").strip().upper())
        day = _day(c, change.day, change.day_text)
        start, end = change.start_time.value, change.end_time.value
        if kind == "new_event":
            title = (change.title.value or "").strip()
            if not title:
                continue
            data = {
                "course_ref": f"course:{c.course_id}",
                "title": title[:200],
                "date": _iso(day),
                "date_text": None if day else change.day_text.value,
                "start_time": _iso(start),
                "end_time": _iso(end or start),
                "all_day": start is None,
                "location": change.location.value,
                "source_ref": f"{SOURCE_KIND}:{title.lower()[:150]}:{_iso(day)}",
            }
            confidence: dict[str, Confidence] = {
                "date": _conf(change.day, change.day_text),
                "start_time": _conf(change.start_time),
            }
            out.append(_item("event", data, change, confidence))
            continue
        if target is None:
            target = _only_class(c, kind, change)
        if target is None:
            continue
        if kind == "deadline" and target.kind in ("assessment", "task"):
            data = {
                "label": target.label,
                "due_date": _iso(day) or target.before.get("due_date"),
                "due_time": _iso(start) or target.before.get("due_time"),
                "due_text": None if day else change.day_text.value,
                "before": target.before,
            }
            if day is None and start is None:
                continue
            if not _changed(data, target.before, ("due_date", "due_time")):
                continue
            id_field = "assessment_id" if target.kind == "assessment" else "task_id"
            type_ = f"{target.kind}_update"
            confidence: dict[str, Confidence] = {"due_date": _conf(change.day, change.day_text)}
            if start is not None:
                confidence["due_time"] = _conf(change.start_time)
            item = _item(type_, {id_field: target.id, **data}, change, confidence)
        elif kind in ("event_changed", "deadline") and target.kind == "event":
            before = target.before
            data = {
                "event_id": target.id,
                "label": target.label,
                "date": _iso(day) or before.get("date"),
                "start_time": _iso(start) or before.get("start_time"),
                "end_time": _iso(end) or (None if start else before.get("end_time")),
                "all_day": bool(before.get("all_day")) and start is None,
                "location": change.location.value or before.get("location"),
                "before": before,
            }
            if data["start_time"] and not data["end_time"]:
                data["end_time"] = data["start_time"]
            names = ("date", "start_time", "end_time", "location")
            if not _changed(data, before, names):
                continue
            confidence: dict[str, Confidence] = {
                "date": _conf(change.day, change.day_text),
                "location": _conf(change.location),
            }
            item = _item("event_update", data, change, confidence)
        elif kind in ("class_cancelled", "class_moved") and target.kind == "meeting":
            original = _day(c, change.class_day, change.class_day_text)
            if original is None and kind == "class_cancelled":
                original = day  # "no class on Thursday": the one day named
            if original is not None and original.isoweekday() != target.weekday:
                original = None  # not a day of that class: the user picks it
            moved = kind == "class_moved"
            data = {
                "meeting_id": target.id,
                "label": target.label,
                "original_date": _iso(original),
                "original_text": (
                    None if original else change.class_day_text.value or change.day_text.value
                ),
                "cancelled": not moved,
                "new_date": _iso(day) if moved else None,
                "start_time": (_iso(start) or target.before.get("start_time")) if moved else None,
                "end_time": (_iso(end) or target.before.get("end_time")) if moved else None,
                "location": (change.location.value or target.before.get("location"))
                if moved
                else None,
                "before": target.before,
            }
            if moved and not (day or start or change.location.value):
                continue
            confidence: dict[str, Confidence] = {
                "original_date": _conf(change.class_day, change.class_day_text)
            }
            item = _item("class_change", data, change, confidence)
        else:
            continue
        key = f"{item.type}:{target.id}:{item.data.get('original_date')}"
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def _only_class(c: Course, kind: str, change: ChangeX) -> Candidate | None:
    """A class change that names no class: the course's one class on that weekday."""
    if kind not in ("class_cancelled", "class_moved"):
        return None
    day = _day(c, change.class_day, change.class_day_text) or (
        _day(c, change.day, change.day_text) if kind == "class_cancelled" else None
    )
    if day is None:
        return None
    on_day = [
        x for x in c.candidates.values() if x.kind == "meeting" and x.weekday == day.isoweekday()
    ]
    return on_day[0] if len(on_day) == 1 else None


# --- the job --------------------------------------------------------------------------------


class ReadPayload(BaseModel):
    link_id: str
    announcement_ids: list[str]


class ReadResult(BaseModel):
    sessions: int
    skipped: int


async def queue(ctx: Ctx, link: LmsCourseLink, rows: Sequence[LmsAnnouncement]) -> None:
    """After the sync kept new announcements of a course: reads the ones that mention a day or a
    change, when the user lets it and has a model for it."""
    worth = [r for r in rows if mentions_dates(_text(r))]
    if not worth or not await reads_announcements(ctx) or not await ai.available(ctx, PURPOSE):
        return
    await enqueue(
        ctx,
        "lms.announcement.read",
        ReadPayload(link_id=link.id, announcement_ids=[r.id for r in worth]),
    )


def _text(row: LmsAnnouncement) -> str:
    return f"{row.title}\n\n{html.to_text(row.html) or ''}".strip()[:MAX_TEXT]


async def _reading(ctx: Ctx, link: LmsCourseLink, row: LmsAnnouncement) -> list[NewItem]:
    """What one announcement changes, as import items. Only reads the database."""
    c = await _course(ctx, link, row.posted_at)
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
        background=True,
    )
    return build_items(c, extraction.value)


async def _save(
    ctx: Ctx, link: LmsCourseLink, row: LmsAnnouncement, new: Sequence[NewItem]
) -> None:
    """The import of one announcement's changes, ready for review."""
    detail = await imports.create_session(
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
    await imports.add_items(ctx, await imports.get_session_row(ctx, detail.id), new)


async def _session_of(ctx: Ctx, announcement_id: str) -> ImportsSession | None:
    rows = await ctx.db.scalars(
        select(ImportsSession).where(
            ImportsSession.user_id == ctx.user_id, ImportsSession.source_kind == SOURCE_KIND
        )
    )
    return next(
        (r for r in rows if (r.source_meta.get("announcement") or {}).get("id") == announcement_id),
        None,
    )


@job_handler("lms.announcement.read", max_attempts=2, listed=False)
async def read(ctx: JobCtx, payload: ReadPayload) -> ReadResult:
    """Reads each announcement on its own, so one that fails (the model's error, the monthly
    limit) leaves the others; nothing is written until all are read, so the database is not held
    while the model answers."""
    link = await ctx.db.get(LmsCourseLink, payload.link_id)
    total = len(payload.announcement_ids)
    if link is None or link.user_id != ctx.user_id or not link.sync_enabled:
        return ReadResult(sessions=0, skipped=total)
    if not await reads_announcements(ctx):
        return ReadResult(sessions=0, skipped=total)
    found: list[tuple[LmsAnnouncement, list[NewItem]]] = []
    for announcement_id in payload.announcement_ids:
        row = await ctx.db.get(LmsAnnouncement, announcement_id)
        if row is None or row.link_id != link.id or await _session_of(ctx, row.id) is not None:
            continue  # gone, or read before (a job that ran again)
        try:
            new = await _reading(ctx, link, row)
        except AppError as exc:
            log.info("lms_announcement_not_read", code=exc.code, announcement_id=row.id)
            continue
        if new:
            found.append((row, new))
    for row, new in found:
        await _save(ctx, link, row, new)
    return ReadResult(sessions=len(found), skipped=total - len(found))
