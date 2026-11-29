"""Turning dates as a syllabus writes them into calendar dates (M08 §4.2 step 4).

"Week 5, Friday", "第 5 周周五", "Oct 3", "10月3日": week numbers come from the target term's
calendar (`academics.term.get_weeks`, or plain weeks from the wizard's start date), month and
day without a year take the year that puts the date inside the term.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise
from typing import Literal

_WEEKDAY_WORDS: dict[str, int] = {
    "monday": 1, "mon": 1, "tuesday": 2, "tues": 2, "tue": 2, "wednesday": 3, "wed": 3,
    "thursday": 4, "thurs": 4, "thu": 4, "friday": 5, "fri": 5, "saturday": 6, "sat": 6,
    "sunday": 7, "sun": 7,
}  # fmt: skip
_ZH_WEEKDAYS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7}
_MONTHS: dict[str, int] = {
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3, "april": 4,
    "apr": 4, "may": 5, "june": 6, "jun": 6, "july": 7, "jul": 7, "august": 8, "aug": 8,
    "september": 9, "sept": 9, "sep": 9, "october": 10, "oct": 10, "november": 11, "nov": 11,
    "december": 12, "dec": 12,
}  # fmt: skip

_WEEK = re.compile(r"(?:\bweek|\bwk)\.?\s*(\d{1,2})\b|第\s*(\d{1,2})\s*周", re.IGNORECASE)
_EN_DAY = re.compile(r"\b(" + "|".join(sorted(_WEEKDAY_WORDS, key=len, reverse=True)) + r")\b\.?")
_ZH_DAY = re.compile(r"(?:周|星期|礼拜)([一二三四五六日天])")
_MONTH_DAY = re.compile(
    r"\b("
    + "|".join(sorted(_MONTHS, key=len, reverse=True))
    + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b"
    r"|\b(\d{1,2})(?:st|nd|rd|th)?\s+(" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + r")\b",
    re.IGNORECASE,
)
_ZH_MONTH_DAY = re.compile(r"(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]")
_ISO = re.compile(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b")


@dataclass(frozen=True)
class TermWeekSpan:
    number: int | None
    start_date: date
    end_date: date
    # A break week: no class unless the term counts it and the meeting runs through breaks.
    in_break: bool = False


@dataclass(frozen=True)
class TermDates:
    start: date
    end: date
    weeks: Sequence[TermWeekSpan]
    # (first, last) day of each break, single days (a public holiday) included.
    breaks: Sequence[tuple[date, date]] = ()

    def contains(self, day: date) -> bool:
        return self.start <= day <= self.end

    def class_days(self, weekday: int) -> dict[date, int | None]:
        """The days of `weekday` a class can be held on, with their week numbers: in the term,
        outside its breaks (how the schedule places a meeting that skips breaks, M04 §2)."""
        out: dict[date, int | None] = {}
        for week in self.weeks:
            if week.in_break:
                continue
            day = week.start_date + timedelta(days=(weekday - week.start_date.isoweekday()) % 7)
            if self.contains(day) and not any(a <= day <= b for a, b in self.breaks):
                out[day] = week.number
        return out


def plain_weeks(start: date, end: date) -> list[TermWeekSpan]:
    """Monday-based weeks numbered from the week of `start` (the wizard, before the term exists
    and its breaks are known)."""
    monday = start - timedelta(days=start.weekday())
    weeks: list[TermWeekSpan] = []
    number = 1
    while monday <= end and number <= 60:
        weeks.append(TermWeekSpan(number, monday, monday + timedelta(days=6)))
        monday += timedelta(days=7)
        number += 1
    return weeks


def weekday_of(text: str) -> int | None:
    match = _ZH_DAY.search(text)
    if match:
        return _ZH_WEEKDAYS[match.group(1)]
    match = _EN_DAY.search(text.lower())
    if match:
        return _WEEKDAY_WORDS[match.group(1)]
    return None


def near_term(day: date, term: TermDates) -> bool:
    """Whether a syllabus date can belong to the term: from two weeks before it starts (a
    first reading) to a month after it ends (the final exam)."""
    return term.start - timedelta(days=14) <= day <= term.end + timedelta(days=31)


def _in_term(month: int, day: int, term: TermDates) -> date | None:
    for year in (term.start.year, term.end.year, term.start.year + 1):
        try:
            candidate = date(year, month, day)
        except ValueError:
            continue
        if near_term(candidate, term):
            return candidate
    return None


def _from_week(text: str, term: TermDates) -> date | None:
    match = _WEEK.search(text)
    if match is None:
        return None
    number = int(match.group(1) or match.group(2))
    weekday = weekday_of(text)
    week = next((w for w in term.weeks if w.number == number), None)
    if week is None or weekday is None:
        return None
    day = week.start_date
    while day <= week.end_date:
        if day.isoweekday() == weekday:
            return day
        day += timedelta(days=1)
    return None


def resolve(text: str | None, term: TermDates | None) -> date | None:
    """A calendar date for `text`, or None when it cannot be pinned down."""
    if not text:
        return None
    if match := _ISO.search(text):
        try:
            return date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
        except ValueError:
            return None
    if term is None:
        return None
    if found := _from_week(text, term):
        return found
    if match := _ZH_MONTH_DAY.search(text):
        return _in_term(int(match.group(1)), int(match.group(2)), term)
    if match := _MONTH_DAY.search(text):
        if match.group(1):
            return _in_term(_MONTHS[match.group(1).lower()], int(match.group(2)), term)
        return _in_term(_MONTHS[match.group(4).lower()], int(match.group(3)), term)
    return None


def first_week_from(day: date, weeks: Sequence[TermWeekSpan]) -> int | None:
    """The week `day` falls in, else the next one (a day in a break, or before the term);
    None after the term."""
    return next((w.number for w in weeks if w.end_date >= day), None)


def last_week_until(day: date, weeks: Sequence[TermWeekSpan]) -> int | None:
    """The week `day` falls in, else the one before (a day in a break, or after the term);
    None before the term."""
    return next((w.number for w in reversed(weeks) if w.start_date <= day), None)


def meeting_weeks(
    first: date | None,
    last: date | None,
    start_week: int | None,
    end_week: int | None,
    weeks: Sequence[TermWeekSpan],
) -> tuple[int | None, int | None, str | None]:
    """A meeting's weeks in a term: explicit weeks win, else from its first and last dates.
    The third value is the error code when that leaves no teaching week: dates that miss the
    term (`import.outside_term`), or a range inside one break / reversed weeks
    (`import.no_teaching_weeks`)."""
    start = start_week or (first_week_from(first, weeks) if first else None)
    end = end_week or (last_week_until(last, weeks) if last else None)
    if (first and start is None) or (last and end is None):
        return start, end, "import.outside_term"
    if start and end and end < start:
        return start, end, "import.no_teaching_weeks"
    return start, end, None


def pick_term(
    target_term_id: str | None,
    course_term_ids: Sequence[str] | None,
    day: date | None,
    terms: Mapping[str, TermDates],
) -> str | None:
    """The term a meeting or event lands in: the course's term that contains `day` (a full-year
    course's fall meeting goes to fall, whatever the session's target), else the session's
    target term when its course runs then (or it has no course), else the course's only (or,
    without a day, last) term. None when that leaves no term. Validation and commit both use it,
    so the review flags exactly what the commit would refuse."""
    for term_id in course_term_ids or ():
        span = terms.get(term_id)
        if day is not None and span is not None and span.start <= day <= span.end:
            return term_id
    if target_term_id is not None and (
        course_term_ids is None or target_term_id in course_term_ids
    ):
        return target_term_id
    if not course_term_ids:
        return None
    if len(course_term_ids) == 1 or day is None:
        return course_term_ids[-1]
    return None


@dataclass(frozen=True)
class Rhythm:
    recurrence: str  # weekly | biweekly
    first: date
    last: date
    # Days the rule would hold the class that the source does not have.
    cancelled: list[date]


def rhythm(held: Sequence[date], weekday: int, term: TermDates) -> Rhythm:
    """How a class held on these days (all in `term`) repeats, and the days the rule would hold
    it between the first and last held day that the source leaves out (a cancelled or moved
    class). Every other week when every held week is an even number of teaching weeks after the
    one before (a reading week in between changes nothing), or, for a file that ignores the
    term's breaks, when the days are whole fortnights apart; any other spacing is weekly."""
    days = sorted(set(held))
    slots = term.class_days(weekday)
    first, last = days[0], days[-1]
    between = [d for d in slots if first < d < last and d not in days]
    numbers = [n for d in days if (n := slots.get(d)) is not None]
    week_gaps = [b - a for a, b in pairwise(numbers)]
    day_gaps = [(b - a).days for a, b in pairwise(days)]
    if week_gaps and len(numbers) == len(days) and all(g >= 2 and g % 2 == 0 for g in week_gaps):
        parity = numbers[0] % 2
        cancelled = [d for d in between if (n := slots[d]) is not None and n % 2 == parity]
        return Rhythm("biweekly", first, last, cancelled)
    if day_gaps and all(g >= 14 and g % 14 == 0 for g in day_gaps):
        cancelled = [d for d in between if (d - first).days % 14 == 0]
        return Rhythm("biweekly", first, last, cancelled)
    return Rhythm("weekly", first, last, between)


_NEXT_WEEK = re.compile(r"\bnext\s+(?:week\s*)?|下\s*(?:个)?\s*(?:周|星期|礼拜)", re.IGNORECASE)
_THIS_WEEK = re.compile(r"\bthis\s+|(?:本|这)\s*(?:个)?\s*(?:周|星期|礼拜)", re.IGNORECASE)
_TODAY = re.compile(r"\btoday\b|\btonight\b|今天|今晚", re.IGNORECASE)
_TOMORROW = re.compile(r"\btomorrow\b|明天|明晚", re.IGNORECASE)
_AFTER_TOMORROW = re.compile(r"后天")
# A calendar day or a week of the term written out ("Fri 2/13", "Friday the 12th", "周五 12月12日",
# "week 7"): the text is not relative to now even when it also names a weekday.
_NUMBERED_DAY = re.compile(
    r"\b\d{1,2}/\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|\d{1,2}\s*[日号]", re.IGNORECASE
)


def _names_a_day(text: str) -> bool:
    return any(
        pattern.search(text) for pattern in (_ISO, _MONTH_DAY, _ZH_MONTH_DAY, _WEEK, _NUMBERED_DAY)
    )


Shift = Literal["later", "earlier"]


def relative(
    text: str | None,
    posted: date,
    *,
    current: date | None = None,
    shift: Shift | None = None,
) -> date | None:
    """A day written relative to when a message was posted ("tomorrow", "this Friday", "next
    Monday", "下周三"): an announcement's dates (M09 §4.3). A weekday alone or with "this" is the
    next such day from the posting day on, never one before it, unless the message moves
    something dated `current` and says which way (`shift`, a weekday alone only): later (an
    extension, a postponement) is the first such day after `current`, earlier the last such day
    before it, not before the posting day (None when there is none). So "Lab 3 extension: now
    due Monday" moves a Friday deadline to the Monday after it, however long before that Friday
    it is posted. Text that also writes a calendar day or a week of the term is not relative:
    None."""
    if not text or _names_a_day(text):
        return None
    if _AFTER_TOMORROW.search(text):
        return posted + timedelta(days=2)
    if _TOMORROW.search(text):
        return posted + timedelta(days=1)
    weekday = weekday_of(text)
    if weekday is None:
        return posted if _TODAY.search(text) else None
    monday = posted - timedelta(days=posted.weekday())
    if _NEXT_WEEK.search(text):
        return monday + timedelta(days=7 + weekday - 1)
    if current is not None and shift is not None and not _THIS_WEEK.search(text):
        if shift == "later":
            after = max(current, posted - timedelta(days=1))
            return after + timedelta(days=(weekday - after.isoweekday() - 1) % 7 + 1)
        before = current - timedelta(days=(current.isoweekday() - weekday - 1) % 7 + 1)
        return before if before >= posted else None
    # "this Friday" or "本周五" written on a weekend is the coming one, not a day already gone.
    return posted + timedelta(days=(weekday - posted.isoweekday()) % 7)


def weekday_alone(text: str | None) -> bool:
    """Whether a day is written as a weekday only ("Monday", "周一"), which `relative` reads by
    the posting day unless told which way a date moves."""
    if not text or weekday_of(text) is None or _names_a_day(text):
        return False
    return not any(
        p.search(text) for p in (_NEXT_WEEK, _THIS_WEEK, _TODAY, _TOMORROW, _AFTER_TOMORROW)
    )
