"""Dates and times as callers may send them (M00 §3.6). Every date Semestra stores lies between
`FIRST_DAY` and `LAST_DAY`, so code that adds a few days or changes time zones never leaves what
`date` can hold, and the weeks of a term stay a number a page can show.

Inputs declare `Day`, `Moment` and `ClockTime`, which refuse anything else. Dates that come from
elsewhere (a backup, a learning platform) go through `nearest_day` or `nearest_moment`."""

from datetime import date, datetime, time
from typing import Annotated, overload

from pydantic import AfterValidator
from pydantic_core import PydanticCustomError

FIRST_DAY = date(1900, 1, 1)
LAST_DAY = date(2199, 12, 31)


def in_range(day: date) -> bool:
    return FIRST_DAY <= day <= LAST_DAY


def _check_range(day: date) -> None:
    if not in_range(day):
        raise PydanticCustomError(
            "date_out_of_range",
            "The date must be between {first} and {last}",
            {"first": FIRST_DAY.isoformat(), "last": LAST_DAY.isoformat()},
        )


def check_day(day: date) -> date:
    _check_range(day)
    return day


def check_moment(moment: datetime) -> datetime:
    _check_range(moment.date())
    return moment


def check_clock_time(at: time) -> time:
    """A time of day is the Program's. One with an offset names another zone's: taking it as
    local would be off by hours, and it cannot be converted without its date."""
    if at.tzinfo is not None:
        raise PydanticCustomError(
            "time_with_offset",
            "The time is local to the Program: give it without a UTC offset, like 14:00",
        )
    return at


Day = Annotated[date, AfterValidator(check_day)]
Moment = Annotated[datetime, AfterValidator(check_moment)]
ClockTime = Annotated[time, AfterValidator(check_clock_time)]


@overload
def nearest_day(day: date) -> date: ...
@overload
def nearest_day(day: None) -> None: ...
def nearest_day(day: date | None) -> date | None:
    return None if day is None else min(max(day, FIRST_DAY), LAST_DAY)


def nearest_moment(moment: datetime) -> datetime:
    """The first or last moment of the range for one outside it: of two moments, the earlier one
    never ends up after the other."""
    day = moment.date()
    if in_range(day):
        return moment
    at = time.min if day < FIRST_DAY else time.max
    return datetime.combine(nearest_day(day), at, moment.tzinfo)
