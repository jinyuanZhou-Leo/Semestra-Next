"""The calendar sources (M04) that reminders and the daily summary read, one list for both, and
the rule that names one thing once among them."""

from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import Protocol

# Deadlines are reminded through the to-dos, not the calendar: an assessment's deadline is its
# to-do's, and checking that to-do off (handed in) must stop the reminder. The LMS calendar's
# events (M09 §4.8) are events like the user's own.
LMS = "lms.events"
CALENDAR = ("schedule.meetings", "schedule.events", LMS)


class Timed(Protocol):
    @property
    def course_id(self) -> str | None: ...
    @property
    def start_at(self) -> datetime: ...
    @property
    def source(self) -> str | None: ...


def once[T: Timed](items: Sequence[T], also: Iterable[tuple[str | None, datetime]] = ()) -> list[T]:
    """Drops an LMS calendar event that starts with a class or to-do of the same course (among
    `items`, or the to-dos `also` gives as `(course_id, start)`): the platform often lists the
    lecture of the timetable, or the exam whose assessment is a to-do, and one thing is named
    once."""
    taken = {(i.course_id, i.start_at) for i in items if i.source != LMS} | set(also)
    return [
        i
        for i in items
        if not (i.source == LMS and i.course_id and (i.course_id, i.start_at) in taken)
    ]
