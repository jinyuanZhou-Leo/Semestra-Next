"""Changed dates in announcements (M09 §4.3): read when asked (`lms.announcement.find_changes`,
the tool of the preset routine on new announcements), offered for review as changes to the user's
deadlines, classes and events, written only on commit."""

import re
from datetime import date
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from semestra.core.errors import AppError
from semestra.modules import ai
from semestra.modules.lms import announcement_changes
from semestra.modules.lms.announcement_changes import (
    AnnouncementChanges,
    Candidate,
    Course,
    build_items,
)
from semestra.modules.lms.tests.conftest import Api, FakeProvider
from semestra.modules.lms.tests.test_announcements import Board, _course
from semestra.testing import Clock

pytestmark = pytest.mark.usefixtures("fake")


def _leaf(value: Any, quote: str | None = None) -> dict[str, Any]:
    return {
        "value": value,
        "evidence": {"quote": quote} if quote else None,
        "confidence": 0.9,
    }


class Model:
    """The model's readings by the announcement's title (none: no change), and what it was
    shown."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.answers: dict[str, list[dict[str, Any]] | AppError] = {}
        self.shown: list[tuple[str, str]] = []  # (instructions, text)

        async def available(ctx: Any, purpose: str) -> bool:
            return True

        async def extract(ctx: Any, purpose: str, schema: Any, **kw: Any) -> Any:
            assert purpose == "extraction"
            self.shown.append((kw["instructions"], kw["texts"][0].text))
            text: str = kw["texts"][0].text
            answer = next((a for t, a in self.answers.items() if text.startswith(t)), [])
            if isinstance(answer, AppError):
                raise answer
            return ai.Extraction(value=AnnouncementChanges.model_validate({"changes": answer}))

        monkeypatch.setattr(ai, "available", available)
        monkeypatch.setattr(ai, "extract", extract)


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> Model:
    return Model(monkeypatch)


async def _things(api: Api, program_id: str, term_id: str, course: str) -> dict[str, str]:
    """Lab 3 due Friday Jan 23, a Thursday lecture, the midterm in EX200."""
    lab = await api.call(
        "POST", f"/courses/{course}/assessments",
        json={"title": "Lab 3", "weight": 10, "due_date": "2026-01-23", "due_time": "23:59"},
    )  # fmt: skip
    section = {
        "term_id": term_id, "type_code": "LEC", "section_code": "LEC0101",
        "meetings": [
            {"weekday": 4, "start_time": "10:00", "end_time": "11:00", "location": "BA1130"}
        ],
    }  # fmt: skip
    out = await api.call("POST", f"/courses/{course}/sections:batch", json={"sections": [section]})
    midterm = await api.call(
        "POST", f"/programs/{program_id}/events",
        json={
            "title": "Midterm", "course_id": course, "location": "EX200",
            "start_at": "2026-02-12T18:00:00", "end_at": "2026-02-12T20:00:00",
        },
    )  # fmt: skip
    return {
        "lab": lab["id"],
        "lecture": out["items"][0]["meetings"][0]["id"],
        "midterm": midterm["id"],
    }


SAID = "Lab 3 is now due Monday at 11:59 pm. No lecture next Thursday. The midterm is in EX100."


async def _find(api: Api, course: str, *posts: str, status: int = 200) -> dict[str, Any]:
    """`lms.announcement.find_changes` on these announcements, by result."""
    body = {"refs": [f"announcement:{p}" for p in posts]}
    found = await api.call(
        "POST", f"/courses/{course}/lms/announcements:find-changes", json=body, status=status
    )
    if status != 200:
        return found
    return {a["ref"].removeprefix("announcement:"): a for a in found["announcements"]}


async def test_changes_are_offered_for_review_and_written_on_commit(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    ids = await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)  # Thursday Jan 15, Toronto
    board.post("n1", "Lab 3 extension", clock.now, html=f"<p>{SAID}</p>")
    board.post("n2", "Welcome!", clock.now, html="<p>Glad to have you all here.</p>")
    model.answers = {
        "Lab 3 extension": [
            {"kind": _leaf("deadline", "Lab 3 is now due Monday at 11:59 pm."),
             "item": _leaf("A1"), "day_text": _leaf("Monday"), "shift": _leaf("later"),
             "start_time": _leaf("23:59")},
            {"kind": _leaf("class_cancelled", "No lecture next Thursday."),
             "item": _leaf("C2"), "class_day_text": _leaf("next Thursday")},
            {"kind": _leaf("event_changed", "The midterm is in EX100."),
             "item": _leaf("E3"), "location": _leaf("EX100")},
            # Repeats what Lab 3 has: no change.
            {"kind": _leaf("deadline"), "item": _leaf("A1"), "day": _leaf("2026-01-23")},
        ]
    }  # fmt: skip
    status = await api.sync(program_id)
    # The sync itself reads nothing: a routine on new announcements asks (M12 自动任务).
    assert model.shown == []
    assert status["announcements"] == []

    found = await _find(api, course, "n1", "n2", "n9")
    # Each was read, with the course's items listed; one changing nothing makes no import.
    assert len(model.shown) == 2
    [instructions] = [i for i, text in model.shown if text.startswith("Lab 3 extension")]
    for line in (
        "A1: Lab 3 (due 2026-01-23 23:59)",
        "C2: LEC0101 class every Thursday",
        "E3: Midterm (2026-02-12 18:00-20:00, EX200)",
        "Thursday, 2026-01-15",
    ):
        assert line in instructions
    assert (found["n2"]["status"], found["n9"]["status"]) == ("nothing", "not_found")
    changed = found["n1"]
    assert (changed["status"], changed["changes"], changed["title"]) == (
        "changes", 3, "Lab 3 extension",
    )  # fmt: skip
    session_id = changed["import_id"]
    assert changed["review_url"] == f"/p/{program_id}/c/{course}?import={session_id}"
    [waiting] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    assert (waiting["session_id"], waiting["course_id"], waiting["changes"]) == (
        session_id, course, 3,
    )  # fmt: skip

    session = await api.call("GET", f"/imports/{session_id}")
    assert session["status"] == "ready"
    assert session["source_kind"] == "lms_announcement"
    items = {i["type"]: i for i in session["items"]}
    lab = items["assessment_patch"]
    assert lab["data"]["assessment_id"] == ids["lab"]
    assert lab["data"]["changes"] == {
        "due_date": {"old": "2026-01-23", "new": "2026-01-26", "apply": True}
    }
    assert lab["evidence"]["change"]["quote"] == "Lab 3 is now due Monday at 11:59 pm."
    lecture = items["class_change"]["data"]
    assert (lecture["meeting_id"], lecture["original_date"], lecture["cancelled"]) == (
        ids["lecture"], "2026-01-22", True,
    )  # fmt: skip
    midterm = items["event_patch"]["data"]
    assert midterm["changes"] == {"location": {"old": "EX200", "new": "EX100", "apply": True}}
    assert all(i["issues"] == [] for i in session["items"])

    # Asked again: not read again, the same import is given.
    again = await _find(api, course, "n1")
    assert (again["n1"]["status"], again["n1"]["import_id"]) == ("read_before", session_id)
    assert len(model.shown) == 2

    # Nothing changed before the review is committed.
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert book["items"][0]["due_date"] == "2026-01-23"
    await api.commit(session_id)
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert (book["items"][0]["due_date"], book["items"][0]["due_time"]) == (
        "2026-01-26",
        "23:59:00",
    )
    sections = await api.call("GET", f"/courses/{course}/sections")
    [exception] = sections["items"][0]["meetings"][0]["exceptions"]
    assert (exception["original_date"], exception["kind"], exception["imported"]) == (
        "2026-01-22", "cancelled", False,
    )  # fmt: skip
    event = await api.call("GET", f"/events/{ids['midterm']}")
    assert (event["location"], event["start_at"]) == ("EX100", "2026-02-12T23:00:00Z")
    assert (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"] == []
    after = await _find(api, course, "n1")
    assert (after["n1"]["status"], after["n1"]["review_url"]) == ("read_before", None)


async def test_an_all_day_event_is_moved_by_its_days(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, _, course = await _course(api)
    week = await api.call(
        "POST", f"/programs/{program_id}/events",
        json={"title": "Field trip", "course_id": course, "all_day": True,
              "start_date": "2026-02-16", "end_date": "2026-02-17"},
    )  # fmt: skip
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "Trip", clock.now, html="<p>The field trip moves to Feb 23.</p>")
    board.post("n2", "Lab", clock.now, html="<p>Nothing else.</p>")
    model.answers = {
        "Trip": [{"kind": _leaf("event_changed"), "item": _leaf("E1"), "day": _leaf("2026-02-23")}]
    }
    await api.sync(program_id)
    found = await _find(api, course, "n1", "n2")
    assert (found["n1"]["status"], found["n2"]["status"]) == ("changes", "nothing")
    session = await api.call("GET", f"/imports/{found['n1']['import_id']}")
    [item] = session["items"]
    assert item["data"]["changes"] == {
        "date": {"old": "2026-02-16", "new": "2026-02-23", "apply": True}
    }

    await api.commit(session["id"])
    event = await api.call("GET", f"/events/{week['id']}")
    assert (event["start_date"], event["end_date"]) == ("2026-02-23", "2026-02-24")


async def test_one_announcement_not_read_or_not_saved_leaves_the_others(
    api: Api, fake: FakeProvider, clock: Clock, model: Model, monkeypatch: pytest.MonkeyPatch
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "Lab 3 again", clock.now, html="<p>Lab 3 is now due Tuesday.</p>")
    board.post("n2", "Lab 3 due Monday", clock.now, html="<p>Lab 3 is due Monday.</p>")
    board.post("n3", "Quiz moved", clock.now, html="<p>The quiz is due Monday.</p>")
    deadline = {"kind": _leaf("deadline"), "item": _leaf("A1")}
    model.answers = {
        "Lab 3 again": [deadline | {"day_text": _leaf("Tuesday")}],
        "Lab 3 due Monday": AppError("ai.provider_error", 502),
        "Quiz moved": [deadline | {"day_text": _leaf("Monday")}],
    }
    save = announcement_changes._save

    async def failing(ctx: Any, link: Any, row: Any, new: Any) -> str:
        session_id = await save(ctx, link, row, new)
        if row.title == "Quiz moved":
            raise RuntimeError("cannot save")
        return session_id

    monkeypatch.setattr(announcement_changes, "_save", failing)
    await api.sync(program_id)
    found = await _find(api, course, "n1", "n2", "n3")
    assert {k: (v["status"], v["error_code"]) for k, v in found.items()} == {
        "n1": ("changes", None),
        "n2": ("failed", "ai.provider_error"),
        "n3": ("failed", "common.internal"),
    }
    [waiting] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    assert waiting["title"] == "Lab 3 again"
    # One that failed is read when asked again.
    model.answers["Lab 3 due Monday"] = []
    again = await _find(api, course, "n2")
    assert again["n2"]["status"] == "nothing"


async def test_a_change_is_not_written_over_a_newer_value(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    ids = await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "Changes", clock.now, html=f"<p>{SAID}</p>")
    model.answers = {
        "Changes": [
            {"kind": _leaf("deadline"), "item": _leaf("A1"), "day_text": _leaf("Monday"),
             "shift": _leaf("later")},
            {"kind": _leaf("event_changed"), "item": _leaf("E3"), "location": _leaf("EX100")},
            {"kind": _leaf("class_cancelled"), "item": _leaf("C2"),
             "class_day_text": _leaf("next Thursday")},
        ]
    }  # fmt: skip
    await api.sync(program_id)
    session_id = (await _find(api, course, "n1"))["n1"]["import_id"]
    # While the review waits, the user moves Lab 3 and that lecture themselves.
    await api.call("PATCH", f"/assessments/{ids['lab']}", json={"due_date": "2026-01-30"})
    await api.call(
        "PUT",
        f"/meetings/{ids['lecture']}/exceptions/2026-01-22",
        json={"kind": "moved", "new_date": "2026-01-23"},
    )

    await api.commit(session_id)
    session = await api.call("GET", f"/imports/{session_id}")
    items = {i["type"]: i for i in session["items"]}
    assert items["assessment_patch"]["result"]["error_code"] == "import.changed_since_read"
    assert items["class_change"]["result"]["error_code"] == "import.changed_since_read"
    assert items["event_patch"]["result"].get("error_code") is None
    sections = await api.call("GET", f"/courses/{course}/sections")
    [kept] = sections["items"][0]["meetings"][0]["exceptions"]
    assert (kept["kind"], kept["new_date"]) == ("moved", "2026-01-23")
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert book["items"][0]["due_date"] == "2026-01-30"
    event = await api.call("GET", f"/events/{ids['midterm']}")
    assert event["location"] == "EX100"

    # Its old value is the one it was read against, whatever an edit sends.
    item = items["assessment_patch"]
    change = {"old": "2026-01-30", "new": "2026-01-26", "apply": True}
    await api.call(
        "PATCH",
        f"/imports/{session_id}/items/{item['id']}",
        json={"data": {"changes": {"due_date": change}}},
    )
    session = await api.call("GET", f"/imports/{session_id}")
    [kept] = [i for i in session["items"] if i["id"] == item["id"]]
    assert kept["data"]["changes"]["due_date"]["old"] == "2026-01-23"


async def test_waiting_until_reviewed_or_the_program_is_unbound(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "Lab 3", clock.now, html="<p>Lab 3 is now due Monday.</p>")
    model.answers = {
        "Lab 3": [{"kind": _leaf("deadline"), "item": _leaf("A1"), "day_text": _leaf("Monday")}]
    }
    await api.sync(program_id)
    await _find(api, course, "n1")
    [waiting] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    # Still waiting when the course stops syncing, or is unlinked.
    await api.call("PATCH", f"/courses/{course}/lms-link", json={"sync_enabled": False})
    assert len((await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]) == 1
    await api.call("DELETE", f"/courses/{course}/lms-link")
    [listed] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    assert listed["course"] == waiting["course"] != ""
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
    assert session["status"] == "ready"
    # An unlinked course's announcements are not read.
    error = await _find(api, course, "n1", status=409)
    assert error["error"]["code"] == "lms.course_not_linked"

    await api.call("DELETE", f"/programs/{program_id}/lms-binding")
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
    assert session["status"] == "discarded"


def _read(*changes: dict[str, Any]) -> AnnouncementChanges:
    return AnnouncementChanges.model_validate({"changes": list(changes)})


def test_classes_moved_and_new_sessions():
    lecture = Candidate(
        "C1", "meeting", "m1", "LEC0101 · Thu", "",
        {"start_time": "10:00:00", "end_time": "11:00:00", "location": "BA1130"}, weekday=4,
    )  # fmt: skip
    c = Course(
        link=None,  # pyright: ignore[reportArgumentType]
        course_id="c1", program_id="p1", tz=ZoneInfo("America/Toronto"),
        posted=date(2026, 1, 15), term=None, candidates={"C1": lecture},
    )  # fmt: skip
    c.candidates["L2"] = Candidate("L2", "platform", "x1", "Lab", "", {})
    [moved, session] = build_items(
        c,
        _read(
            # Names no class: the course's one class on that day.
            {"kind": _leaf("class_moved"), "class_day_text": _leaf("next Thursday"),
             "location": _leaf("MY150")},
            {"kind": _leaf("new_event"), "title": _leaf("Review session"),
             "day_text": _leaf("Tuesday"), "start_time": _leaf("18:00"),
             "end_time": _leaf("20:00")},
            # A Friday is no day of the Thursday lecture: left out.
            {"kind": _leaf("class_cancelled"), "item": _leaf("C1"),
             "class_day_text": _leaf("Friday")},
            # An event of the platform's calendar follows the platform.
            {"kind": _leaf("event_changed"), "item": _leaf("L2"), "location": _leaf("MY150")},
            # A new session on a day that cannot be worked out.
            {"kind": _leaf("new_event"), "title": _leaf("Quiz"), "day_text": _leaf("soon")},
        ),
    )  # fmt: skip
    assert moved.type == "class_change"
    assert moved.data | {"before": None} == {
        "meeting_id": "m1", "label": "LEC0101 · Thu", "original_date": "2026-01-22",
        "cancelled": False, "new_date": None,
        "start_time": "10:00:00", "end_time": "11:00:00", "location": "MY150", "before": None,
    }  # fmt: skip
    assert session.type == "event"
    assert (session.data["date"], session.data["start_time"], session.data["course_ref"]) == (
        "2026-01-20", "18:00:00", "course:c1",
    )  # fmt: skip


def test_a_class_day_that_already_says_so_is_left_out():
    cancelled = {
        "original_date": "2026-01-22", "kind": "cancelled", "new_date": None,
        "new_start_time": None, "new_end_time": None, "new_location": None,
    }  # fmt: skip
    lecture = Candidate(
        "C1", "meeting", "m1", "LEC0101 · Thu", "",
        {"start_time": "10:00:00", "end_time": "11:00:00", "location": "BA1130"},
        weekday=4, exceptions=[cancelled],
    )  # fmt: skip
    c = Course(
        link=None,  # pyright: ignore[reportArgumentType]
        course_id="c1", program_id="p1", tz=ZoneInfo("America/Toronto"),
        posted=date(2026, 1, 15), term=None, candidates={"C1": lecture},
    )  # fmt: skip
    [moved] = build_items(
        c,
        _read(
            {"kind": _leaf("class_cancelled"), "item": _leaf("C1"),
             "class_day_text": _leaf("next Thursday")},
            {"kind": _leaf("class_moved"), "item": _leaf("C1"),
             "class_day_text": _leaf("next Thursday"), "location": _leaf("MY150")},
        ),
    )  # fmt: skip
    # Moved after it was cancelled: shown over the cancellation, which is what it replaces.
    assert moved.data["before"]["day"]["kind"] == "cancelled"


async def test_the_same_new_event_in_two_courses_makes_one_in_each(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    # The teacher posts one announcement to both linked courses.
    board = Board(fake)
    program_id, term_id, first = await _course(api)
    second = await api.course(program_id, term_id, code="APS106H1")
    await api.link(second, "102")
    await api.sync(program_id)

    clock.advance(hours=1)
    post = board.post("n1", "Midterm", clock.now, html="<p>The midterm is on Feb 12 at 6 pm.</p>")
    board.posts.insert(
        0, post.model_copy(update={"external_id": "n2", "external_course_id": "102"})
    )
    model.answers = {
        "Midterm": [
            {"kind": _leaf("new_event"), "title": _leaf("Midterm"), "day": _leaf("2026-02-12"),
             "start_time": _leaf("18:00")}
        ]
    }  # fmt: skip
    await api.sync(program_id)
    await _find(api, first, "n1")
    await _find(api, second, "n2")
    waiting = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    assert {w["course_id"] for w in waiting} == {first, second}
    for w in waiting:
        await api.commit(w["session_id"])

    events = await api.call("GET", f"/programs/{program_id}/events")
    assert sorted(e["course_id"] for e in events["items"] if e["title"] == "Midterm") == sorted(
        [first, second]
    )


async def test_a_course_with_many_assignments_still_lists_its_classes_and_events(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    await _things(api, program_id, term_id, course)
    many = [
        {
            "title": f"Exercise {n}",
            "weight": 0.5,
            "due_date": f"2026-0{3 + n // 28}-{n % 28 + 1:02d}",
        }
        for n in range(170)
        if 3 + n // 28 <= 9
    ]
    await api.call("POST", f"/courses/{course}/assessments:batch", json={"assessments": many})
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "No lecture", clock.now, html="<p>No lecture next Thursday.</p>")
    await api.sync(program_id)
    await _find(api, course, "n1")
    [(instructions, _)] = model.shown
    listed = [line for line in instructions.splitlines() if re.match(r"- [ATCEL]\d+: ", line)]
    assert len(listed) == announcement_changes.MAX_CANDIDATES
    assert any("Lab 3 (due 2026-01-23" in line for line in listed)
    assert any("LEC0101 class every Thursday" in line for line in listed)
    assert any("Midterm (2026-02-12" in line for line in listed)
    # The farthest deadlines are the ones left out.
    assert not any("Exercise 169" in line for line in listed)


async def test_an_import_of_announcement_changes_is_never_started_by_hand(api: Api):
    program_id, _, course = await _course(api)
    target = {"kind": "course", "course_id": course}
    for kind in ("lms_announcement", "lms"):
        await api.call(
            "POST",
            f"/programs/{program_id}/imports",
            json={"source_kind": kind, "target": target},
            status=422,
        )


def _thursday_course(**candidates: Candidate) -> Course:
    return Course(
        link=None,  # pyright: ignore[reportArgumentType]
        course_id="c1", program_id="p1", tz=ZoneInfo("America/Toronto"),
        posted=date(2026, 1, 15), term=None, candidates=dict(candidates),
    )  # fmt: skip


MIDTERM = Candidate(
    "A1", "assessment", "a1", "Midterm", "", {"due_date": "2026-02-12", "due_time": "18:00:00"}
)
LAB = Candidate("A2", "assessment", "a2", "Lab 3", "", {"due_date": "2026-01-23", "due_time": None})
LECTURE = Candidate(
    "C3", "meeting", "m1", "LEC0101 · Thu", "",
    {"start_time": "10:00:00", "end_time": "11:00:00", "location": "BA1130"}, weekday=4,
)  # fmt: skip


def test_the_object_decides_the_change_whatever_the_kind_says():
    c = _thursday_course(A1=MIDTERM, C3=LECTURE)
    [midterm, lecture] = build_items(
        c,
        _read(
            # The midterm is an assessment: its new day is its new due day.
            {"kind": _leaf("event_changed"), "item": _leaf("A1"), "day": _leaf("2026-02-14")},
            # A class's room change put as an event change: that Thursday's class moves room.
            {"kind": _leaf("event_changed"), "item": _leaf("C3"),
             "day_text": _leaf("next Thursday"), "location": _leaf("MY150")},
            # A deadline is not cancelled here.
            {"kind": _leaf("class_cancelled"), "item": _leaf("A1"), "day_text": _leaf("Friday")},
        ),
    )  # fmt: skip
    assert midterm.type == "assessment_patch"
    assert midterm.data["changes"] == {
        "due_date": {"old": "2026-02-12", "new": "2026-02-14", "apply": True}
    }
    assert lecture.type == "class_change"
    assert (lecture.data["original_date"], lecture.data["cancelled"]) == ("2026-01-22", False)
    assert (lecture.data["new_date"], lecture.data["location"]) == (None, "MY150")


def test_a_weekday_alone_follows_the_way_the_date_moves():
    c = _thursday_course(A2=LAB)
    said = {"kind": _leaf("deadline"), "item": _leaf("A2"), "day_text": _leaf("Monday")}
    # Posted Thursday Jan 15, due Friday Jan 23.
    [later] = build_items(c, _read(said | {"shift": _leaf("later")}))
    assert later.data["changes"]["due_date"]["new"] == "2026-01-26"
    [earlier] = build_items(c, _read(said | {"shift": _leaf("earlier")}))
    assert earlier.data["changes"]["due_date"] == {
        "old": "2026-01-23", "new": "2026-01-19", "apply": True
    }  # fmt: skip
    # Not said which way, and the next Monday comes before the deadline: offered unticked.
    [unsure] = build_items(c, _read(said))
    assert unsure.data["changes"]["due_date"] == {
        "old": "2026-01-23", "new": "2026-01-19", "apply": False
    }  # fmt: skip
    assert unsure.confidence["due_date"] == "low"


def test_a_new_event_the_course_already_has_is_left_out():
    c = _thursday_course()
    c.known = {("midterm", "2026-02-12")}
    new = {"kind": _leaf("new_event"), "start_time": _leaf("18:00")}
    [review] = build_items(
        c,
        _read(
            new | {"title": _leaf("MIDTERM"), "day": _leaf("2026-02-12")},
            new | {"title": _leaf("Review session"), "day": _leaf("2026-02-10")},
        ),
    )
    assert review.data["title"] == "Review session"


def test_a_change_naming_no_class_is_not_matched_by_its_new_day():
    tutorial = Candidate(
        "C4", "meeting", "m2", "TUT0101 · Wed", "",
        {"start_time": "14:00:00", "end_time": "15:00:00", "location": "GB119"}, weekday=3,
    )  # fmt: skip
    lab = Candidate(
        "C5", "meeting", "m3", "PRA0101 · Fri", "",
        {"start_time": "09:00:00", "end_time": "12:00:00", "location": "BA3128"}, weekday=5,
    )  # fmt: skip
    c = _thursday_course(C3=LECTURE, C4=tutorial, C5=lab)
    assert build_items(
        c,
        _read(
            # "The lecture moves to Wednesday at 4": Wednesday is the new day, not the tutorial.
            {"kind": _leaf("class_moved"), "day_text": _leaf("Wednesday"),
             "start_time": _leaf("16:00")},
            # An event not listed, now on Friday in MY150: not the Friday lab.
            {"kind": _leaf("event_changed"), "day_text": _leaf("Friday"),
             "location": _leaf("MY150")},
        ),
    ) == []  # fmt: skip
