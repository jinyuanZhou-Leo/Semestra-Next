"""Which platform course is suggested for a course (M09 §7.1): the rule, then `lms.course.list`."""

from datetime import UTC, datetime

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


def test_each_platform_course_is_suggested_to_one_course_current_terms_first():
    old = _external("1", "APS105H1", is_current=False, start_at=datetime(2025, 9, 1, tzinfo=UTC))
    now = _external("2", "APS105H1", start_at=datetime(2026, 9, 1, tzinfo=UTC))
    courses = [CourseCode("c1", "APS105H1"), CourseCode("c2", "APS105"), CourseCode("c3", "XY")]
    # c2's code sorts first: it takes the current one, c1 the old one.
    assert suggest_links(courses, [old, now], set()) == {"2": "c2", "1": "c1"}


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
