"""Which platform course to suggest linking each course to (M09 §7.1). Pure: no database access.

`lms.course.list` marks every course it returns with the result, so the settings pages and the
assistant read the same suggestions.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, tzinfo

from semestra.modules.lms.schemas.dto import LmsCourse

MIN_CODE_LENGTH = 3
"""Codes under this length match too much to suggest anything."""


@dataclass(frozen=True)
class CourseCode:
    """A course of the Program and the code it is known by."""

    id: str
    code: str | None
    terms: tuple[tuple[date, date], ...] = ()
    """The start and end dates of the terms the course is in."""


def _normalize(code: str | None) -> str:
    return "".join((code or "").split()).upper()


def code_matches(course_code: str | None, external_code: str | None) -> bool:
    """Whether a platform course is a match for a course by its code: the platform's code starts
    with the course's (platforms add a section or a year: "ECE110H1 F LEC0101")."""
    code = _normalize(course_code)
    return len(code) >= MIN_CODE_LENGTH and _normalize(external_code).startswith(code)


def matching_courses(courses: Sequence[CourseCode], external: LmsCourse) -> list[str]:
    """Every course whose code matches the platform course."""
    return [c.id for c in courses if code_matches(c.code, external.code)]


def _term_distance(
    external: LmsCourse, terms: Sequence[tuple[date, date]], tz: tzinfo
) -> int | None:
    """How far the platform course is from the nearest of the terms, in days: 0 when its
    `[start_at, end_at]` (as dates in the Program's time zone) overlaps a term, else the gap
    between them. A missing end counts as the start (and a missing start as the end); with
    neither, or without terms, nothing is known and the result is None."""
    ends = [d for d in (external.start_at, external.end_at) if d is not None]
    if not ends or not terms:
        return None
    first = min(d.astimezone(tz).date() for d in ends)
    last = max(d.astimezone(tz).date() for d in ends)
    return min(max((a - last).days, (first - b).days, 0) for a, b in terms)


def _suggestion_key(course: CourseCode, external: LmsCourse, tz: tzinfo) -> tuple[object, ...]:
    """Smaller is better: a platform code equal to the course's, then the closest term (unknown
    last), then the longer course code, a current course, the newest; ties by the courses' codes
    and ids so the result never depends on the order of the inputs."""
    code = _normalize(course.code)
    distance = _term_distance(external, course.terms, tz)
    start = external.start_at
    return (
        _normalize(external.code) != code,
        distance is None,
        distance or 0,
        -len(code),
        not external.is_current,
        -(start.timestamp() if start else 0.0),
        code,
        course.id,
        external.external_id,
    )


def suggest_links(
    courses: Sequence[CourseCode],
    externals: Sequence[LmsCourse],
    linked: set[str],
    tz: tzinfo = UTC,
) -> dict[str, str]:
    """The platform course suggested for each course not linked yet: `{external_id: course_id}`.

    A suggestion is a platform course whose code matches and that no course links to (`linked`:
    the ids of the ones that are linked). The pairs are taken best first, globally and greedily
    (the first pair takes both its course and its platform course): a platform code equal to
    the course's before one that only starts with it, then the platform course nearest to one
    of the course's terms (`_term_distance`, in the Program's time zone `tz`), then the longer
    course code, a current course, the newest. Each platform course is suggested once and each
    course gets one, so linking them all never asks two courses for the same one.
    """
    pairs = sorted(
        (
            (_suggestion_key(c, e, tz), c.id, e.external_id)
            for c in courses
            for e in externals
            if e.external_id not in linked and code_matches(c.code, e.code)
        ),
        key=lambda pair: pair[0],
    )
    used_courses: set[str] = set()
    suggested: dict[str, str] = {}
    for _, course_id, external_id in pairs:
        if course_id in used_courses or external_id in suggested:
            continue
        used_courses.add(course_id)
        suggested[external_id] = course_id
    return suggested
