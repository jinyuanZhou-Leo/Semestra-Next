"""Pure task rules (M05 §3): overdue, ordering, fuzzy matching and repeats. No database access."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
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

from semestra.modules.academics.rules import normalize

PRIORITY_RANK = {"urgent": 0, "high": 1, "medium": 2, "low": 3, "none": 4}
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
# interval, weekdays for a weekly repeat and an end date.

WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
FREQUENCIES = ("daily", "weekly", "monthly", "yearly")


@dataclass(frozen=True)
class RepeatRule:
    frequency: str
    interval: int = 1
    # Weekly only; empty means the due date's weekday.
    weekdays: tuple[str, ...] = ()
    until: date | None = None


def rule_text(rule: RepeatRule) -> str:
    parts = [f"FREQ={rule.frequency.upper()}"]
    if rule.interval > 1:
        parts.append(f"INTERVAL={rule.interval}")
    if rule.frequency == "weekly" and rule.weekdays:
        days = sorted(set(rule.weekdays), key=WEEKDAYS.index)
        parts.append("BYDAY=" + ",".join(d.upper() for d in days))
    if rule.until is not None:
        parts.append(f"UNTIL={rule.until:%Y%m%d}")
    return ";".join(parts)


def parse_rule(text: str) -> RepeatRule | None:
    """The rule of an RRULE value, or None when it has parts the app cannot keep (a count,
    "first Monday of the month", several month days...)."""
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
            until = datetime.strptime(raw[:8], "%Y%m%d").date()
        except ValueError:
            return None
    if values:
        return None
    return RepeatRule(frequency, interval, weekdays, until)


def next_due(rule: RepeatRule, due: date, today: date) -> date | None:
    """The due date of the next task when one is completed: the first repeat date after its
    due date that is not already past, or None once the repeat has ended."""
    weekdays = [_WEEKDAY[d] for d in rule.weekdays] if rule.weekdays else None
    dates = rrule(
        _FREQ[rule.frequency],
        dtstart=datetime.combine(due, time()),
        interval=rule.interval,
        byweekday=weekdays,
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
