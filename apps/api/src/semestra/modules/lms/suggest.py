"""Which platform course to suggest linking each course to (M09 §7.1). Pure: no database access.

`lms.course.list` marks every course it returns with the result, so the settings pages and the
assistant read the same suggestions.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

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


def _suggestion_key(course: CourseCode, external: LmsCourse) -> tuple[object, ...]:
    """Smaller is better: the more specific match, then one starting in the course's term, then
    a current one, then the newest; ties by the courses' codes and ids so the result never
    depends on the order of the inputs."""
    code = _normalize(course.code)
    start = external.start_at
    in_term = start is not None and any(a <= start.date() <= b for a, b in course.terms)
    return (
        _normalize(external.code) != code,
        -len(code),
        not in_term,
        not external.is_current,
        -(start.timestamp() if start else 0.0),
        code,
        course.id,
        external.external_id,
    )


def suggest_links(
    courses: Sequence[CourseCode], externals: Sequence[LmsCourse], linked: set[str]
) -> dict[str, str]:
    """The platform course suggested for each course not linked yet: `{external_id: course_id}`.

    A suggestion is a platform course whose code matches and that no course links to (`linked`:
    the ids of the ones that are linked). The pairs are taken best first: a code equal to the
    course's before one that only starts with it (the longer course code first), then a platform
    course starting within one of the course's terms, then a current one, then the newest. Each
    platform course is suggested once and each course gets one, so linking them all never asks
    two courses for the same one.
    """
    pairs = sorted(
        (
            (_suggestion_key(c, e), c.id, e.external_id)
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
