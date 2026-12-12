"""Which platform course to suggest linking each course to (M09 §7.1). Pure: no database access.

`lms.course.list` marks every course it returns with the result, so the settings pages and the
assistant read the same suggestions.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from semestra.modules.lms.schemas.dto import LmsCourse

MIN_CODE_LENGTH = 3
"""Codes under this length match too much to suggest anything."""


@dataclass(frozen=True)
class CourseCode:
    """A course of the Program and the code it is known by."""

    id: str
    code: str | None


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


def _newest_first_key(course: LmsCourse) -> tuple[bool, float]:
    start = course.start_at.timestamp() if course.start_at else 0.0
    return (not course.is_current, -start)


def suggest_links(
    courses: Sequence[CourseCode], externals: Sequence[LmsCourse], linked: set[str]
) -> dict[str, str]:
    """The platform course suggested for each course not linked yet: `{external_id: course_id}`.

    A suggestion is a platform course whose code matches and that no course links to (`linked`:
    the ids of the ones that are linked), current terms and then the newest first. Each platform
    course is suggested once, to the first course (by code) it matches, and each course gets one,
    so linking them all never asks two courses for the same one.
    """
    free = sorted((e for e in externals if e.external_id not in linked), key=_newest_first_key)
    used: set[str] = set()
    suggested: dict[str, str] = {}
    for course in sorted(courses, key=lambda c: _normalize(c.code)):
        match = next(
            (e for e in free if e.external_id not in used and code_matches(course.code, e.code)),
            None,
        )
        if match is None:
            continue
        used.add(match.external_id)
        suggested[match.external_id] = course.id
    return suggested
