"""Pure task rules (M05 §3): overdue, ordering, fuzzy matching, repeats and the term a task
belongs to. No database access."""

import calendar
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from difflib import SequenceMatcher
from typing import Literal

from dateutil.rrule import (
    DAILY,
    FR,
    MO,
    MONTHLY,
    SA,
    SU,
    TH,
    TU,
    WE,
    WEEKLY,
    YEARLY,
    rrule,
    weekday,
)

from semestra.core.when import nearest_day
from semestra.modules.academics.rules import normalize

PRIORITY_RANK = {"high": 0, "medium": 1, "low": 2, "none": 3}
POSITION_STEP = 1024.0


def is_overdue(
    due_date: date | None, due_time: time | None, completed: bool, now_local: datetime
) -> bool:
    """Unfinished and past its due moment. A date without a time is due until that day ends."""
    if completed or due_date is None:
        return False
    if due_date != now_local.date():
        return due_date < now_local.date()
    return due_time is not None and due_time < now_local.time().replace(tzinfo=None)


def next_overdue_change(now_local: datetime, earliest: time | None) -> datetime:
    """The instant (UTC) the overdue answer next changes by itself: a second after the earliest
    time still to come today (`earliest`: the due time of an unfinished task due today, not yet
    overdue), else when the day ends."""
    zone = now_local.tzinfo
    if earliest is not None:
        moment = datetime.combine(now_local.date(), earliest, tzinfo=zone) + timedelta(seconds=1)
    else:
        moment = datetime.combine(now_local.date() + timedelta(days=1), time(0), tzinfo=zone)
    return moment.astimezone(UTC)


def position_between(before: float | None, after: float | None) -> float:
    """A manual-order position that sorts between two neighbours (None = open end)."""
    if before is None and after is None:
        return POSITION_STEP
    if before is None:
        assert after is not None
        return after - POSITION_STEP
    if after is None:
        return before + POSITION_STEP
    return (before + after) / 2


def match_score(query: str, title: str, notes: str = "") -> float:
    """How well `query` names a task, 0 to 1 (used by `tasks.item.find`)."""
    q = normalize(query)
    n = normalize(title)
    if not q or not n:
        return 0.0
    if n == q:
        return 1.0
    scores = [0.0]
    if n.startswith(q):
        scores.append(0.9)
    elif q in n:
        scores.append(0.8)
    else:
        scores.append(0.6 * SequenceMatcher(None, q, n).ratio())
    words = query.casefold().split()
    title_words = title.casefold().split()
    if words and all(any(tw.startswith(w) for tw in title_words) for w in words):
        scores.append(0.85)
    if q in normalize(notes):
        scores.append(0.5)
    return round(max(scores), 3)


def auto_title(course_code: str | None, assessment_title: str) -> str:
    return f"{course_code} · {assessment_title}" if course_code else assessment_title


def fits_between(position: float, before: float | None, after: float | None) -> bool:
    """Whether a position from `position_between` still sorts strictly between its neighbours;
    halving the same gap again and again runs out of float precision."""
    return (before is None or position > before) and (after is None or position < after)


# --- repeating tasks (M05 §3.4) --------------------------------------------------------------
#
# A repeat is stored as an iCalendar RRULE value (RFC 5545 §3.3.10), the form CalDAV clients
# send, and read with dateutil. Only the shapes the app can edit are kept: a frequency, an
# interval, weekdays for a weekly repeat and an end date, plus the month-end anchor below.
#
# Month end: a monthly repeat due on the 29th, 30th or 31st falls on the last day of a month
# that has no such day, then returns to its own day (Jan 31 → Feb 28 → Mar 31), and a yearly
# one due on Feb 29 falls on Feb 28 outside leap years. This is what Outlook, Todoist and
# Things do for "every month"; plain RFC 5545 would skip those months instead. The rule keeps
# the anchor day in the standard iCalendar form for it ("the last of the 28th to 31st":
# BYMONTHDAY=28,29,30,31;BYSETPOS=-1), so a CalDAV device computes the same dates.

WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
FREQUENCIES = ("daily", "weekly", "monthly", "yearly")


@dataclass(frozen=True)
class RepeatRule:
    frequency: str
    interval: int = 1
    # Weekly only; empty means the due date's weekday.
    weekdays: tuple[str, ...] = ()
    until: date | None = None
    # Monthly: the day of the month (29 to 31) it falls on, or the month's last day when shorter;
    # yearly: 29 for Feb 29. None when the due date's own day exists in every period.
    month_day: int | None = None


def rule_text(rule: RepeatRule) -> str:
    parts = [f"FREQ={rule.frequency.upper()}"]
    if rule.interval > 1:
        parts.append(f"INTERVAL={rule.interval}")
    if rule.frequency == "weekly" and rule.weekdays:
        days = sorted(set(rule.weekdays), key=WEEKDAYS.index)
        parts.append("BYDAY=" + ",".join(d.upper() for d in days))
    month_days = _month_days(rule)
    if month_days:
        if rule.frequency == "yearly":
            parts.append("BYMONTH=2")
        parts.append("BYMONTHDAY=" + ",".join(str(d) for d in month_days))
        parts.append("BYSETPOS=-1")
    if rule.until is not None:
        parts.append(f"UNTIL={rule.until:%Y%m%d}")
    return ";".join(parts)


def parse_rule(text: str) -> RepeatRule | None:
    """The rule of an RRULE value, or None when it has parts the app cannot keep (a count,
    "first Monday of the month", several month days other than the month-end anchor...)."""
    values: dict[str, str] = {}
    for part in text.strip().removeprefix("RRULE:").split(";"):
        key, sep, value = part.partition("=")
        if not sep:
            return None
        values[key.strip().upper()] = value.strip().upper()
    frequency = values.pop("FREQ", "").lower()
    if frequency not in FREQUENCIES:
        return None
    values.pop("WKST", None)
    try:
        interval = int(values.pop("INTERVAL", "1"))
    except ValueError:
        return None
    if not 1 <= interval <= 99:
        return None
    weekdays: tuple[str, ...] = ()
    if "BYDAY" in values:
        days = tuple(d.lower() for d in values.pop("BYDAY").split(","))
        if frequency != "weekly" or any(d not in WEEKDAYS for d in days):
            return None
        weekdays = tuple(sorted(set(days), key=WEEKDAYS.index))
    until: date | None = None
    if "UNTIL" in values:
        raw = values.pop("UNTIL")
        try:
            until = nearest_day(datetime.strptime(raw[:8], "%Y%m%d").date())
        except ValueError:
            return None
    month_day: int | None = None
    if "BYMONTHDAY" in values:
        month_day = _anchor_of(frequency, values)
        if month_day is None:
            return None
    if values:
        return None
    return RepeatRule(frequency, interval, weekdays, until, month_day)


def repeat_fields(text: str | None) -> dict[str, object] | None:
    """A stored rule in the API's form (`schemas.Repeat`): frequency, interval, weekdays, until."""
    rule = parse_rule(text) if text else None
    if rule is None:
        return None
    return {
        "frequency": rule.frequency,
        "interval": rule.interval,
        "weekdays": list(rule.weekdays),
        "until": rule.until.isoformat() if rule.until else None,
    }


def _month_days(rule: RepeatRule) -> list[int]:
    if rule.month_day is None or rule.frequency not in ("monthly", "yearly"):
        return []
    return list(range(28, rule.month_day + 1))


def _anchor_of(frequency: str, values: dict[str, str]) -> int | None:
    """The anchor day of the month-end form `rule_text` writes (taking its parts out of
    `values`), or None for any other use of BYMONTHDAY."""
    days = values.pop("BYMONTHDAY")
    if values.pop("BYSETPOS", None) != "-1":
        return None
    if frequency == "yearly":
        if values.pop("BYMONTH", None) != "2":
            return None
        candidates = (29,)
    elif frequency == "monthly":
        candidates = (29, 30, 31)
    else:
        return None
    for day in candidates:
        if days == ",".join(str(d) for d in range(28, day + 1)):
            return day
    return None


def anchored(rule: RepeatRule, due: date, previous: RepeatRule | None = None) -> RepeatRule:
    """`rule` with the month-end anchor of a repeat due on `due`. A task that fell on the last
    day of a short month keeps the anchor of the rule it had (`previous`), so editing it, or
    the next task after it, returns to the 31st rather than staying on the 28th."""
    day: int | None = None
    if rule.frequency == "monthly" and due.day >= 29:
        day = due.day
    elif rule.frequency == "yearly" and (due.month, due.day) == (2, 29):
        day = 29
    kept = previous.month_day if previous and previous.frequency == rule.frequency else None
    last = calendar.monthrange(due.year, due.month)[1]
    if (
        kept is not None
        and due.day == last
        and kept > due.day
        and (rule.frequency == "monthly" or due.month == 2)
    ):
        day = kept
    return replace(rule, month_day=day)


def next_due(rule: RepeatRule, due: date, today: date) -> date | None:
    """The due date of the next task when one is completed: the first repeat date after its
    due date that is not already past, or None once the repeat has ended. A rule stored before
    the month-end anchor existed takes it from the due date."""
    if rule.month_day is None:
        rule = anchored(rule, due)
    weekdays = [_WEEKDAY[d] for d in rule.weekdays] if rule.weekdays else None
    month_days = _month_days(rule)
    dates = rrule(
        _FREQ[rule.frequency],
        dtstart=datetime.combine(due, time()),
        interval=rule.interval,
        byweekday=weekdays,
        bymonth=2 if month_days and rule.frequency == "yearly" else None,
        bymonthday=month_days or None,
        bysetpos=-1 if month_days else None,
        until=datetime.combine(rule.until, time()) if rule.until else None,
    )
    after = max(due, today - timedelta(days=1))
    found = dates.after(datetime.combine(after, time()))
    return found.date() if found else None


_FREQ: dict[str, Literal[0, 1, 2, 3]] = {
    "yearly": YEARLY,
    "monthly": MONTHLY,
    "weekly": WEEKLY,
    "daily": DAILY,
}
_WEEKDAY: dict[str, weekday] = dict(zip(WEEKDAYS, (MO, TU, WE, TH, FR, SA, SU), strict=True))


# --- the term a task belongs to -------------------------------------------------------------


@dataclass(frozen=True)
class TermSpan:
    id: str
    start: date
    end: date


@dataclass(frozen=True)
class DueWindow:
    """Due dates from `start` (inclusive) to `end` (exclusive); None is open-ended."""

    start: date | None
    end: date | None


@dataclass(frozen=True)
class TermScope:
    """What a term's view shows, as `TermPlan.of` decides (for the SQL filter): the courses
    whose tasks are in it when due in a window (or undated), and its own dates for tasks without
    a course."""

    course_windows: Mapping[str, DueWindow]
    courses_with_terms: frozenset[str]
    term: TermSpan | None
    terms: Sequence[TermSpan]


@dataclass(frozen=True)
class TermPlan:
    """The term a task belongs to (M05 §3), derived from its course and due date, never stored:
    it follows the course's terms and the terms' dates as they change.

    - A task of a course belongs to the course's term: for a course in several terms (full-year),
      the latest of them that started on or before the due date, or the first one when due
      earlier; an undated one to all of them. A course in no term gives no term.
    - A task without a course belongs to the term its due date falls in. Undated, or due outside
      every term, it belongs to no term.

    A task that belongs to no term shows in every term's view."""

    terms: Sequence[TermSpan]  # chronological
    course_terms: Mapping[str, Sequence[TermSpan]]  # each chronological

    def of(self, course_id: str | None, due: date | None) -> tuple[str, ...]:
        if course_id is not None:
            spans = self.course_terms.get(course_id, ())
            if due is None or not spans:
                return tuple(s.id for s in spans)
            chosen = spans[0]
            for span in spans:
                if span.start <= due:
                    chosen = span
            return (chosen.id,)
        if due is None:
            return ()
        return tuple(s.id for s in self.terms if s.start <= due <= s.end)

    def scope(self, term_id: str | None) -> TermScope:
        """For None: the tasks of no term only."""
        windows: dict[str, DueWindow] = {}
        for course_id, spans in self.course_terms.items():
            for n, span in enumerate(spans):
                if term_id is not None and span.id == term_id:
                    windows[course_id] = DueWindow(
                        span.start if n > 0 else None,
                        spans[n + 1].start if n + 1 < len(spans) else None,
                    )
        return TermScope(
            course_windows=windows,
            courses_with_terms=frozenset(c for c, spans in self.course_terms.items() if spans),
            term=next((t for t in self.terms if t.id == term_id), None),
            terms=self.terms,
        )
