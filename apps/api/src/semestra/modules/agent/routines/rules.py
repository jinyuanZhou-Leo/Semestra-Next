"""When a routine runs (M12 自动任务): its schedule in wall-clock time of the Program's time zone,
expanded with `dateutil.rrule` (as repeating to-dos are), turned into UTC.

A time the clocks skip (spring forward) moves later by the length of the gap (02:30 on the
night clocks go from 02:00 to 03:00 runs at 03:30), as a clock read with the old offset would;
a time that happens twice (fall back) is the first of the two. A monthly day past the month's
end (31 in April) is that month's last day, as for repeating to-dos.
"""

from datetime import UTC, datetime, time, timedelta
from datetime import date as Date
from typing import Literal
from zoneinfo import ZoneInfo

from dateutil.rrule import DAILY, FR, MO, MONTHLY, SA, SU, TH, TU, WE, WEEKLY, rrule, weekday
from pydantic import BaseModel, Field, model_validator

from semestra.core.when import nearest_day

Kind = Literal["once", "daily", "weekly", "monthly"]
Weekday = Literal["mo", "tu", "we", "th", "fr", "sa", "su"]
WEEKDAYS: tuple[Weekday, ...] = ("mo", "tu", "we", "th", "fr", "sa", "su")
_WEEKDAY: dict[str, weekday] = dict(zip(WEEKDAYS, (MO, TU, WE, TH, FR, SA, SU), strict=True))
_FREQ: dict[str, Literal[1, 2, 3]] = {"monthly": MONTHLY, "weekly": WEEKLY, "daily": DAILY}

# A run missed while the server was down is made up once if it is no older than this.
CATCH_UP = timedelta(hours=24)


class Schedule(BaseModel):
    """When a routine runs, in the Program's time zone."""

    kind: Kind = Field(description="once, daily, weekly (on `weekdays`) or monthly (on `day`)")
    time: str = Field(
        pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="Wall-clock time, HH:MM (24-hour)"
    )
    date: Date | None = Field(default=None, description="`once` only: the day it runs")
    weekdays: list[Weekday] = Field(
        default_factory=list, max_length=7, description="`weekly` only: the days of the week"
    )
    day: int | None = Field(
        default=None,
        ge=1,
        le=31,
        description="`monthly` only: the day of the month (29 to 31: last day of shorter months)",
    )

    @model_validator(mode="after")
    def _fits(self) -> Schedule:
        if self.kind == "once" and self.date is None:
            raise ValueError("`once` needs `date`")
        if self.kind == "weekly" and not self.weekdays:
            raise ValueError("`weekly` needs at least one of `weekdays`")
        if self.kind == "monthly" and self.day is None:
            raise ValueError("`monthly` needs `day`")
        # Fields of other kinds are dropped, so a stored schedule says only what it means.
        if self.kind != "once":
            self.date = None
        if self.kind != "weekly":
            self.weekdays = []
        else:
            self.weekdays = [d for d in WEEKDAYS if d in self.weekdays]
        if self.kind != "monthly":
            self.day = None
        return self


def _wall_time(value: str) -> time:
    hours, minutes = value.split(":")
    return time(int(hours), int(minutes))


def to_utc(local: datetime, zone: ZoneInfo) -> datetime:
    """A naive wall-clock time in `zone` as UTC. `fold=0` reads a skipped time with the offset
    before the gap (so it lands as much after it as the gap is long) and a repeated one as the
    first of the two."""
    return local.replace(tzinfo=zone, fold=0).astimezone(UTC)


def next_run(schedule: Schedule, zone: ZoneInfo, after: datetime) -> datetime | None:
    """The first time (UTC) the schedule runs strictly after `after` (UTC), or None when a `once`
    schedule's time has passed."""
    at = _wall_time(schedule.time)
    local_after = after.astimezone(zone).replace(tzinfo=None)
    if schedule.kind == "once":
        assert schedule.date is not None
        when = to_utc(datetime.combine(nearest_day(schedule.date), at), zone)
        return when if when > after else None
    day = schedule.day or 1
    rule = rrule(
        _FREQ[schedule.kind],
        # A day back, so a time today that the zone's shift makes later than `after` is found.
        dtstart=datetime.combine(local_after.date() - timedelta(days=1), at),
        byweekday=[_WEEKDAY[d] for d in schedule.weekdays] or None,
        bymonthday=(list(range(28, day + 1)) if day > 28 else [day])
        if schedule.kind == "monthly"
        else None,
        bysetpos=-1 if schedule.kind == "monthly" and day > 28 else None,
    )
    for local in rule:
        when = to_utc(local, zone)
        if when > after:
            return when
    return None  # pragma: no cover  (a repeating rule never ends)


# --- when something happens -----------------------------------------------------------------

EventKind = Literal["announcement", "assignment", "grade", "due_changed", "file", "due_soon"]
EVENT_KINDS: tuple[EventKind, ...] = (
    "announcement",
    "assignment",
    "grade",
    "due_changed",
    "file",
    "due_soon",
)
Lead = Literal["1h", "3h", "1d", "2d", "7d"]
LEADS: dict[str, timedelta] = {
    "1h": timedelta(hours=1),
    "3h": timedelta(hours=3),
    "1d": timedelta(days=1),
    "2d": timedelta(days=2),
    "7d": timedelta(days=7),
}
# What happens within this of the first event joins its run; a run then starts.
GATHER = timedelta(minutes=5)
# An event's run waits, at most this long after it was queued, for the files it is about to be
# read (M07): Sem reads their text, not "still processing".
FILE_WAIT = timedelta(hours=2)
# An event's routine runs at most this many times a day (the Program's day).
DAILY_RUNS = 10
# What one run lists of what happened; the rest is counted.
MAX_ITEMS = 20


class EventTrigger(BaseModel):
    """What a routine runs on instead of a schedule (M12 自动任务 · 事件触发)."""

    kind: EventKind = Field(
        description="announcement: new announcements; assignment: new assignments on the "
        "learning platform; grade: new grades or teacher feedback there; due_changed: an "
        "assignment's due date changed there; file: course files the user uploads or the "
        "platform adds; due_soon: open to-dos (assessments' too) coming due within `lead`"
    )
    course_ids: list[str] | None = Field(
        default=None,
        max_length=50,
        description="Only these courses; null for every course of the Program. due_soon may "
        "list none with `inbox` for only the to-dos that belong to no course",
    )
    inbox: bool = Field(
        default=False,
        description="due_soon with course_ids: also the to-dos that belong to no course",
    )
    lead: Lead | None = Field(default=None, description="due_soon only: how long before")

    @model_validator(mode="after")
    def _fits(self) -> EventTrigger:
        if self.kind == "due_soon" and self.lead is None:
            raise ValueError("`due_soon` needs `lead`")
        if self.kind != "due_soon":
            self.lead = None
            self.inbox = False
        if self.course_ids is not None:
            if not self.course_ids and not self.inbox:
                raise ValueError(
                    "`course_ids` lists at least one course (or, for due_soon, sets `inbox`), "
                    "or is null"
                )
            self.course_ids = list(dict.fromkeys(self.course_ids))
        else:
            self.inbox = False
        return self

    def wants(self, course_id: str | None) -> bool:
        """Whether something of this course (None: of no course) is for the routine."""
        if self.course_ids is None:
            return True
        return course_id in self.course_ids if course_id is not None else self.inbox


# What a run may do without anyone confirming it (M12 自动任务 · 权限), set with the routine:
# read only, also prepare drafts the user reviews (`Capability.draft`: an import), also change
# data, or anything (deleting too). Nothing else asks during a run: what it may not do is skipped.
Permission = Literal["read", "draft", "write", "all"]

# A run's own tool: marks that it has nothing to tell (`capabilities.routine_quiet`).
QUIET_TOOL = "agent.routine.quiet"


def allows(permission: Permission, effect: str, *, draft: bool) -> bool:
    """Whether a run may make a call of this `effect` (`read`, `write`, `destructive`)."""
    if effect == "read":
        return True
    if effect == "destructive":
        return permission == "all"
    if draft:
        return permission != "read"
    return permission in ("write", "all")
