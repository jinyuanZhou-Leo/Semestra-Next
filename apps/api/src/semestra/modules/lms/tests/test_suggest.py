"""Which platform course is suggested for a course (M09 §7.1): the rule, then `lms.course.list`."""

from datetime import UTC, date, datetime

import pytest

from semestra.modules.lms.schemas.dto import LmsCourse
from semestra.modules.lms.suggest import CourseCode, code_matches, matching_courses, suggest_links
from semestra.modules.lms.tests.conftest import Api, FakeProvider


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


def _terms(*spans: tuple[date, date]) -> tuple[tuple[date, date], ...]:
    return spans


FALL = (date(2025, 9, 2), date(2025, 12, 19))
WINTER = (date(2026, 1, 5), date(2026, 4, 24))


def test_courses_with_one_code_take_the_platform_course_nearest_their_term():
    # The platform courses start days before their terms, so none starts inside one.
    fall = _external("1", "APS105H1", start_at=datetime(2025, 8, 28, tzinfo=UTC))
    winter = _external("2", "APS105H1", start_at=datetime(2026, 1, 2, tzinfo=UTC))
    for courses in (
        [CourseCode("a", "APS105H1", _terms(FALL)), CourseCode("b", "APS105H1", _terms(WINTER))],
        [CourseCode("b", "APS105H1", _terms(WINTER)), CourseCode("a", "APS105H1", _terms(FALL))],
    ):
        assert suggest_links(courses, [fall, winter], set()) == {"1": "a", "2": "b"}


def test_a_course_overlapping_the_term_is_nearest_whatever_its_start():
    # Started before the term and ends inside it; the other starts after the term ended.
    running = _external(
        "1",
        "APS105H1",
        start_at=datetime(2025, 8, 1, tzinfo=UTC),
        end_at=datetime(2025, 10, 1, tzinfo=UTC),
    )
    later = _external("2", "APS105H1", start_at=datetime(2026, 1, 2, tzinfo=UTC))
    courses = [CourseCode("a", "APS105H1", _terms(FALL))]
    assert suggest_links(courses, [later, running], set()) == {"1": "a"}


def test_a_year_course_is_near_the_term_of_either_half():
    year = CourseCode("y", "APS105H1", _terms(FALL, WINTER))
    fall = CourseCode("f", "APS105H1", _terms(FALL))
    january = _external("1", "APS105H1", start_at=datetime(2026, 1, 3, tzinfo=UTC))
    # Two days before the winter term: nearer to the year course than to the fall course.
    assert suggest_links([fall, year], [january], set()) == {"1": "y"}
    assert suggest_links([year, fall], [january], set()) == {"1": "y"}


def test_the_start_is_read_in_the_programs_time_zone():
    from zoneinfo import ZoneInfo

    toronto = ZoneInfo("America/Toronto")
    # 22:00 on the last day of the fall term in Toronto, already the next day in UTC.
    late = _external("1", "APS105H1", start_at=datetime(2025, 12, 20, 3, 0, tzinfo=UTC))
    winter_dated = _external("2", "APS105H1", start_at=datetime(2026, 1, 3, tzinfo=UTC))
    courses = [
        CourseCode("a", "APS105H1", _terms(FALL)),
        CourseCode("b", "APS105H1", _terms(WINTER)),
    ]
    # In Toronto `late` is inside the fall (distance 0) and 16 days from the winter; in UTC it
    # is 1 and 16 days. The winter course is 2 days from its term either way.
    assert suggest_links(courses, [late], set(), toronto) == {"1": "a"}
    assert suggest_links(courses, [winter_dated], set(), toronto) == {"2": "b"}


def test_a_platform_course_without_dates_comes_after_dated_ones():
    undated = _external("1", "APS105H1")
    dated = _external("2", "APS105H1", start_at=datetime(2025, 8, 1, tzinfo=UTC))
    courses = [CourseCode("a", "APS105H1", _terms(FALL))]
    assert suggest_links(courses, [undated, dated], set()) == {"2": "a"}
    assert suggest_links(courses, [dated, undated], set()) == {"2": "a"}


def test_the_code_equal_to_the_platforms_comes_before_the_term():
    # Last year's APS105H1 takes the platform's APS105H1 over this year's longer-prefixed pair.
    exact = CourseCode("old", "APS105H1", _terms(FALL))
    short = CourseCode("new", "APS105", _terms(WINTER))
    external = _external("1", "APS105H1", start_at=datetime(2026, 1, 6, tzinfo=UTC))
    assert suggest_links([short, exact], [external], set()) == {"1": "old"}


def test_a_prefix_match_is_decided_by_the_term_before_the_longer_code():
    longer = CourseCode("a", "APS105H1", _terms(FALL))
    shorter = CourseCode("b", "APS105", _terms(WINTER))
    external = _external("1", "APS105H1 F LEC0101", start_at=datetime(2026, 1, 6, tzinfo=UTC))
    assert suggest_links([longer, shorter], [external], set()) == {"1": "b"}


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


async def _suggestions(api: Api, program_id: str) -> dict[str, str | None]:
    listing = await api.call("GET", f"/programs/{program_id}/lms/courses")
    return {c["external_id"]: c["suggested_course_id"] for c in listing["items"]}


async def _two_terms(api: Api, program_id: str) -> tuple[str, str]:
    fall = {"name": "Fall 2025", "start_date": "2025-09-02", "end_date": "2025-12-19"}
    winter = {"name": "Winter 2026", "start_date": "2026-01-05", "end_date": "2026-04-24"}
    ids = [
        (await api.call("POST", f"/programs/{program_id}/terms", json=body))["term"]["id"]
        for body in (fall, winter)
    ]
    return ids[0], ids[1]


def _platform(fake: FakeProvider, *starts: datetime | None) -> None:
    fake.courses = [
        LmsCourse(external_id=str(i), name=f"APS {i}", code="APS105H1 F", start_at=start)
        for i, start in enumerate(starts, 1)
    ]


async def _bound(api: Api, program_id: str) -> None:
    await api.bind(program_id, (await api.connection())["id"])


AUG = datetime(2025, 8, 28, tzinfo=UTC)  # days before the fall term
JAN = datetime(2026, 1, 2, tzinfo=UTC)  # days before the winter term


@pytest.mark.parametrize("starts", [(AUG, JAN), (JAN, AUG)])
async def test_courses_of_two_terms_each_get_the_platform_course_opening_just_before(
    api: Api, fake: FakeProvider, starts: tuple[datetime, datetime]
):
    program_id = await api.program()
    fall, winter = await _two_terms(api, program_id)
    # Fall first: with no term dates to go on, the newest platform course would take the
    # first-created course (fall), so a broken term wiring fails one of the two orders.
    f = await api.course(program_id, fall)
    w = await api.course(program_id, winter)
    _platform(fake, *starts)
    await _bound(api, program_id)
    by_start = {AUG: f, JAN: w}
    assert await _suggestions(api, program_id) == {
        str(i): by_start[start] for i, start in enumerate(starts, 1)
    }


@pytest.mark.parametrize("order", [(1, 2), (2, 1)])
async def test_without_terms_to_tell_them_apart_the_input_order_changes_nothing(
    api: Api, fake: FakeProvider, order: tuple[int, int]
):
    program_id = await api.program()
    term = await api.term(program_id)
    a = await api.course(program_id, term)
    b = await api.course(program_id, term)
    # No platform course says when it starts, so nothing separates them but the ids.
    fake.courses = [
        LmsCourse(external_id=str(i), name=f"APS {i}", code="APS105H1 F") for i in order
    ]
    await _bound(api, program_id)
    assert await _suggestions(api, program_id) == {"1": min(a, b), "2": max(a, b)}


async def test_a_year_course_in_two_terms_takes_the_platform_course_near_either(
    api: Api, fake: FakeProvider
):
    program_id = await api.program()
    fall, winter = await _two_terms(api, program_id)
    year = await api.course(program_id, fall, term_ids=[fall, winter])
    _platform(fake, datetime(2024, 8, 28, tzinfo=UTC), JAN)
    await _bound(api, program_id)
    assert await _suggestions(api, program_id) == {"1": None, "2": year}


async def test_a_platform_course_without_a_start_still_gets_a_suggestion(
    api: Api, fake: FakeProvider
):
    program_id = await api.program()
    fall, winter = await _two_terms(api, program_id)
    f = await api.course(program_id, fall)
    w = await api.course(program_id, winter)
    _platform(fake, None, JAN)
    await _bound(api, program_id)
    # The dated one goes to the course whose term it is near; the undated one takes what is left.
    assert await _suggestions(api, program_id) == {"1": f, "2": w}
