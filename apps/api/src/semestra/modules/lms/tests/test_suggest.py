"""Which platform course is suggested for a course (M09 §7.1): the rule, then `lms.course.list`."""

from datetime import UTC, date, datetime

import pytest

from semestra.modules.lms.schemas.dto import LmsCourse
from semestra.modules.lms.suggest import CourseCode, code_matches, matching_courses, suggest_links
from semestra.modules.lms.tests.conftest import Api


def _external(external_id: str, code: str | None, **fields: object) -> LmsCourse:
    return LmsCourse.model_validate(
        {"external_id": external_id, "code": code, "name": "N", **fields}
    )


def test_a_code_matches_when_the_platforms_starts_with_it():
    assert code_matches("ECE110H1", "ECE110H1 F LEC0101")
    assert code_matches(" ece 110h1", "ECE110H1 F")
    assert not code_matches("ECE110H1", "ECE1")
    assert not code_matches(None, "ECE110H1")
    assert not code_matches("EC", "ECE110H1")  # under three characters matches too much
    assert not code_matches("ECE110H1", None)


def test_the_closer_code_takes_the_platform_course_first():
    old = _external("1", "APS105H1", is_current=False, start_at=datetime(2025, 9, 1, tzinfo=UTC))
    now = _external("2", "APS105H1", start_at=datetime(2026, 9, 1, tzinfo=UTC))
    courses = [CourseCode("c1", "APS105H1"), CourseCode("c2", "APS105"), CourseCode("c3", "XY")]
    # The code equal to the platform's takes the current course, the shorter one gets what is left.
    assert suggest_links(courses, [old, now], set()) == {"2": "c1", "1": "c2"}


def test_a_longer_prefix_comes_before_a_shorter_one():
    external = _external("1", "APS105H1 F")
    courses = [CourseCode("c1", "APS"), CourseCode("c2", "APS105")]
    assert suggest_links(courses, [external], set()) == {"1": "c2"}


def test_courses_with_one_code_take_the_platform_course_starting_in_their_term():
    y2024 = _external("1", "APS105H1", is_current=False, start_at=datetime(2024, 9, 5, tzinfo=UTC))
    y2025 = _external("2", "APS105H1", start_at=datetime(2025, 9, 5, tzinfo=UTC))
    t2024 = ((date(2024, 9, 1), date(2024, 12, 20)),)
    t2025 = ((date(2025, 9, 1), date(2025, 12, 20)),)
    for courses in (
        [CourseCode("a", "APS105H1", t2024), CourseCode("b", "APS105H1", t2025)],
        [CourseCode("b", "APS105H1", t2025), CourseCode("a", "APS105H1", t2024)],
    ):
        assert suggest_links(courses, [y2024, y2025], set()) == {"1": "a", "2": "b"}


def test_the_newest_of_equally_current_courses_comes_first():
    older = _external("1", "APS105H1", start_at=datetime(2025, 9, 1, tzinfo=UTC))
    newer = _external("2", "APS105H1", start_at=datetime(2026, 9, 1, tzinfo=UTC))
    undated = _external("3", "APS105H1")
    assert suggest_links([CourseCode("c1", "APS105H1")], [undated, older, newer], set()) == {
        "2": "c1"
    }


def test_a_platform_course_another_course_links_to_is_not_suggested():
    external = _external("1", "APS105H1")
    assert suggest_links([CourseCode("c1", "APS105H1")], [external], {"1"}) == {}


def test_matching_courses_lists_every_course_with_the_code():
    courses = [CourseCode("c1", "APS105H1"), CourseCode("c2", "MAT186H1"), CourseCode("c3", "APS")]
    assert matching_courses(courses, _external("1", "APS105H1 F")) == ["c1", "c3"]


@pytest.mark.usefixtures("fake")
async def test_the_course_list_carries_the_suggestions(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    aps = await api.course(program_id, term_id)  # APS105H1
    mat = await api.course(program_id, term_id, code="MAT186H1", title="Calculus")
    await api.course(program_id, term_id, code="PHY", title="Short")  # under three characters
    await api.bind(program_id, (await api.connection())["id"])

    def read(listing: dict) -> list[tuple[str, list[str], str | None]]:
        return [
            (c["external_id"], c["matching_course_ids"], c["suggested_course_id"])
            for c in listing["items"]
        ]

    listing = await api.call("GET", f"/programs/{program_id}/lms/courses")
    assert read(listing) == [("101", [aps], aps), ("102", [mat], mat)]

    # Linked courses are not suggested again, and the platform course they link to is not
    # suggested to anyone; it still says which course it matches.
    await api.link(aps, "101")
    listing = await api.call("GET", f"/programs/{program_id}/lms/courses")
    assert read(listing) == [("101", [aps], None), ("102", [mat], mat)]
