"""Tasks as iCalendar VTODOs and back (RFC 5545). Pure: no database access.

A client's own text is kept (`CaldavItem.ical`) and sent back with only the properties Semestra
owns rewritten, so what Semestra cannot store (extra alerts, X-APPLE-*) survives a round trip.
Semestra owns the title, notes, location, due date and time, repeat, priority and completion,
plus the one alert at the due time; everything else is left as the client wrote it. A repeat
Semestra cannot keep ("the first Monday of the month", a count) is dropped, so the device shows
what Semestra does; single dates added or skipped (RDATE, EXDATE) are dropped too.
"""

from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from icalendar import Alarm, Calendar, Todo, vRecur

from semestra.core.when import in_range, nearest_moment
from semestra.modules.tasks import rules
from semestra.modules.tasks.rules import RepeatRule

PRODID = "-//Semestra//Semestra//EN"
# Properties written from the task; the rest of a client's VTODO is kept.
OWNED = (
    "SUMMARY",
    "DESCRIPTION",
    "LOCATION",
    "DUE",
    "DTSTART",
    "RRULE",
    "PRIORITY",
    "STATUS",
    "COMPLETED",
    "PERCENT-COMPLETE",
    "DTSTAMP",
    "LAST-MODIFIED",
)
# Single repeat dates added or skipped: Semestra has no such thing.
REPEAT = ("RDATE", "EXDATE")
TITLE_MAX = 300
NOTES_MAX = 20_000
LOCATION_MAX = 200

# iCalendar priority: 1-4 high, 5 medium, 6-9 low, 0 or missing none (RFC 5545 §3.8.1.9).
# Apple Reminders writes 1, 5 and 9.
_OUT = {"high": 1, "medium": 5, "low": 9, "none": 0}


class InvalidTodo(ValueError):
    """The body is not one VTODO this server can store."""


@dataclass(frozen=True)
class TaskState:
    """What a task looks like to the conversion: the fields of `TasksItem` that a VTODO has."""

    title: str
    notes: str
    location: str | None
    due_date: date | None
    due_time: time | None
    priority: str
    # An RRULE value (tasks.rules), on an open task with a due date.
    repeat_rule: str | None
    completed_at: datetime | None
    updated_at: datetime
    created_at: datetime


@dataclass(frozen=True)
class TodoFields:
    uid: str
    title: str
    notes: str
    location: str | None
    due_date: date | None
    due_time: time | None
    # One of high/medium/low/none.
    priority: str
    repeat: RepeatRule | None
    completed: bool


def priority_class(value: int) -> str:
    if 1 <= value <= 4:
        return "high"
    if value == 5:
        return "medium"
    if 6 <= value <= 9:
        return "low"
    return "none"


def _due_moment(due_date: date, due_time: time, zone: ZoneInfo) -> datetime:
    """The due time in the Program's time zone. Written with its TZID (and a VTIMEZONE), not as
    UTC: a repeat counts from DTSTART in DTSTART's own zone (RFC 5545 §3.3.10), so a UTC start
    would move a 17:00 task to 18:00 once daylight saving time changes."""
    return datetime.combine(due_date, due_time, zone)


def _is_due_alarm(alarm: Any, due: datetime | None) -> bool:
    """The alert at the due time, which Semestra writes itself (absolute, or 0 before the due)."""
    trigger = alarm.get("TRIGGER")
    if trigger is None or isinstance(trigger, list):  # more than one is not what Semestra writes
        return False
    value = trigger.dt
    if isinstance(value, timedelta):
        return value == timedelta(0)
    return due is not None and isinstance(value, datetime) and value == due


def parse(body: bytes, zone: ZoneInfo) -> tuple[TodoFields, str]:
    """The task fields of one VTODO and the calendar text to keep. Times are converted to the
    Program's time zone; a floating time is taken to be in it."""
    try:
        calendar = Calendar.from_ical(body)
    except Exception as e:
        raise InvalidTodo(str(e)) from e
    if not isinstance(calendar, Calendar):
        raise InvalidTodo("not a calendar")
    todos = [c for c in calendar.subcomponents if isinstance(c, Todo)]
    others = [c for c in calendar.subcomponents if c.name not in ("VTODO", "VTIMEZONE")]
    if len(todos) != 1 or others:
        raise InvalidTodo("expected exactly one VTODO")
    todo = todos[0]
    uid = str(todo.get("UID") or "").strip()
    if not uid:
        raise InvalidTodo("missing UID")
    due_date, due_time = _due_in(todo, zone)
    status = str(todo.get("STATUS") or "").upper()
    completed = status == "COMPLETED" or "COMPLETED" in todo
    if status in ("NEEDS-ACTION", "IN-PROCESS"):
        completed = False
    title = " ".join(str(todo.get("SUMMARY") or "").split())[:TITLE_MAX]
    notes = str(todo.get("DESCRIPTION") or "")[:NOTES_MAX]
    location = " ".join(str(todo.get("LOCATION") or "").split())[:LOCATION_MAX] or None
    try:
        priority = priority_class(int(todo.get("PRIORITY") or 0))
    except TypeError, ValueError:
        priority = "none"
    fields = TodoFields(
        uid=uid,
        repeat=_repeat_in(todo, zone) if due_date is not None else None,
        title=title,
        notes=notes,
        location=location,
        due_date=due_date,
        due_time=due_time,
        priority=priority,
        completed=completed,
    )
    due = _due_moment(due_date, due_time, zone) if due_date and due_time else None
    todo.subcomponents = [
        c for c in todo.subcomponents if not (isinstance(c, Alarm) and _is_due_alarm(c, due))
    ]
    for name in (*OWNED, *REPEAT):
        todo.pop(name, None)
    return fields, calendar.to_ical().decode()


def _repeat_in(todo: Todo, zone: ZoneInfo) -> RepeatRule | None:
    value = todo.get("RRULE")
    if value is None or isinstance(value, list):
        return None
    rule = rules.parse_rule(value.to_ical().decode())
    until = (value.get("UNTIL") or [None])[0]
    if rule is not None and isinstance(until, datetime):
        # A UTC time ends the repeat on that day in the Program's time zone (Reminders writes the
        # end of the local day).
        until = nearest_moment(until)
        local = until.astimezone(zone) if until.tzinfo else until
        rule = replace(rule, until=local.date())
    return rule


def _repeat_out(text: str, due: date | datetime, zone: ZoneInfo) -> vRecur | None:
    rule = rules.parse_rule(text)
    if rule is None:
        return None
    day = due.astimezone(zone).date() if isinstance(due, datetime) else due
    # A rule stored before the month-end anchor existed takes it from the due date, so the
    # device repeats the way Semestra does.
    anchored = rule if rule.month_day is not None else rules.anchored(rule, day)
    recur = vRecur.from_ical(rules.rule_text(replace(anchored, until=None)))
    if rule.until is not None:
        # UNTIL has the type of DTSTART: a date, or the end of that day as a UTC time.
        recur["UNTIL"] = (
            datetime.combine(rule.until, time(23, 59, 59), zone).astimezone(UTC)
            if isinstance(due, datetime)
            else rule.until
        )
    return recur


def _due_in(todo: Todo, zone: ZoneInfo) -> tuple[date | None, time | None]:
    if "DUE" not in todo:
        return None, None
    value = todo.decoded("DUE")
    if isinstance(value, date) and not in_range(
        value.date() if isinstance(value, datetime) else value
    ):
        raise InvalidTodo("due date out of range")
    if isinstance(value, datetime):
        local = value.astimezone(zone) if value.tzinfo else value
        return local.date(), local.time().replace(second=0, microsecond=0, tzinfo=None)
    if isinstance(value, date):
        return value, None
    return None, None


def render(task: TaskState, uid: str, kept: str | None, zone: ZoneInfo) -> bytes:
    """The VTODO of a task: the client's kept text with Semestra's properties written over it,
    or a new one. Stamped with the task's last change, so the same task gives the same bytes."""
    calendar: Calendar | None = None
    if kept:
        try:
            calendar = Calendar.from_ical(kept)
        except Exception:
            calendar = None
    todo = None
    if isinstance(calendar, Calendar):
        todo = next((c for c in calendar.subcomponents if isinstance(c, Todo)), None)
    if calendar is not None and todo is not None:
        # Text kept before Semestra owned a property (location came later) may still carry it.
        for name in (*OWNED, *REPEAT):
            todo.pop(name, None)
    if calendar is None or todo is None:
        calendar = Calendar()
        calendar.add("PRODID", PRODID)
        calendar.add("VERSION", "2.0")
        todo = Todo()
        todo.add("UID", uid)
        todo.add("CREATED", task.created_at.astimezone(UTC))
        calendar.add_component(todo)
    todo.add("DTSTAMP", task.updated_at.astimezone(UTC))
    todo.add("LAST-MODIFIED", task.updated_at.astimezone(UTC))
    todo.add("SUMMARY", task.title)
    if task.notes:
        todo.add("DESCRIPTION", task.notes)
    if task.location:
        todo.add("LOCATION", task.location)
    if task.due_date is not None:
        due_value: date | datetime = (
            _due_moment(task.due_date, task.due_time, zone)
            if task.due_time is not None
            else task.due_date
        )
        repeat = _repeat_out(task.repeat_rule, due_value, zone) if task.repeat_rule else None
        if repeat is not None:
            # A repeat counts from DTSTART (RFC 5545 §3.8.5.3): the due date.
            todo.add("DTSTART", due_value)
            todo.add("RRULE", repeat)
        if task.due_time is not None:
            due = _due_moment(task.due_date, task.due_time, zone)
            todo.add("DUE", due)
            alarm = Alarm()
            alarm.add("ACTION", "DISPLAY")
            alarm.add("DESCRIPTION", task.title)
            # An absolute trigger is always UTC (RFC 5545 §3.8.6.3).
            alarm.add("TRIGGER", due.astimezone(UTC), parameters={"VALUE": "DATE-TIME"})
            todo.subcomponents.insert(0, alarm)
        else:
            todo.add("DUE", task.due_date)
    priority = _OUT.get(task.priority, 0)
    if priority:
        todo.add("PRIORITY", priority)
    if task.completed_at is not None:
        todo.add("STATUS", "COMPLETED")
        todo.add("COMPLETED", task.completed_at.astimezone(UTC))
        todo.add("PERCENT-COMPLETE", 100)
    else:
        todo.add("STATUS", "NEEDS-ACTION")
    if task.due_date is not None:
        # The zone's rules for the years around the due date keep the text short; Semestra
        # writes only the current task of a repeat and rewrites it when the next one comes.
        calendar.add_missing_timezones(
            first_date=date(task.due_date.year - 1, 1, 1),
            last_date=date(task.due_date.year + 5, 1, 1),
        )
    return calendar.to_ical()
