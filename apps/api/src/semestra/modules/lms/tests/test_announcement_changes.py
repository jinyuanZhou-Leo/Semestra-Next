"""Changed dates in new announcements (M09 §4.3): read in the background, offered for review as
changes to the user's deadlines, classes and events, written only on commit."""

from datetime import date
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from semestra.core.errors import AppError
from semestra.modules import ai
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
    """The model's readings, one per announcement read, and what it was shown."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.answers: list[list[dict[str, Any]] | AppError] = []
        self.shown: list[tuple[str, str]] = []  # (instructions, text)

        async def available(ctx: Any, purpose: str) -> bool:
            return True

        async def extract(ctx: Any, purpose: str, schema: Any, **kw: Any) -> Any:
            assert purpose == "extraction"
            assert kw["background"] is True
            self.shown.append((kw["instructions"], kw["texts"][0].text))
            answer = self.answers.pop(0)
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


async def test_changes_are_offered_for_review_and_written_on_commit(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    ids = await _things(api, program_id, term_id, course)
    await api.sync(program_id)  # the first read is quiet

    clock.advance(hours=1)  # Thursday Jan 15, Toronto
    board.post("n1", "Lab 3 extension", clock.now, html=f"<p>{SAID}</p>")
    board.post("n2", "Welcome!", clock.now, html="<p>Glad to have you all here.</p>")
    model.answers = [
        [
            {"kind": _leaf("deadline", "Lab 3 is now due Monday at 11:59 pm."),
             "item": _leaf("A1"), "day_text": _leaf("Monday"), "start_time": _leaf("23:59")},
            {"kind": _leaf("class_cancelled", "No lecture next Thursday."),
             "item": _leaf("C2"), "class_day_text": _leaf("next Thursday")},
            {"kind": _leaf("event_changed", "The midterm is in EX100."),
             "item": _leaf("E3"), "location": _leaf("EX100")},
            # Repeats what Lab 3 has: no change.
            {"kind": _leaf("deadline"), "item": _leaf("A1"), "day": _leaf("2026-01-23")},
        ]
    ]  # fmt: skip
    status = await api.sync(program_id)

    # Only the announcement that names a day was read, with the course's items listed.
    [(instructions, text)] = model.shown
    assert "Lab 3 extension" in text
    for line in (
        "A1: Lab 3 (due 2026-01-23 23:59)",
        "C2: LEC0101 class every Thursday",
        "E3: Midterm (2026-02-12 18:00-20:00, EX200)",
        "Thursday, 2026-01-15",
    ):
        assert line in instructions
    [waiting] = status["announcements"]
    assert (waiting["course_id"], waiting["title"], waiting["changes"]) == (
        course, "Lab 3 extension", 3,
    )  # fmt: skip

    session = await api.call("GET", f"/imports/{waiting['session_id']}")
    assert session["status"] == "ready"
    assert session["source_kind"] == "lms_announcement"
    items = {i["type"]: i for i in session["items"]}
    lab = items["assessment_update"]
    assert lab["data"]["assessment_id"] == ids["lab"]
    assert (lab["data"]["due_date"], lab["data"]["due_time"]) == ("2026-01-19", "23:59:00")
    assert lab["data"]["before"] == {"due_date": "2026-01-23", "due_time": "23:59:00"}
    assert lab["evidence"]["change"]["quote"] == "Lab 3 is now due Monday at 11:59 pm."
    lecture = items["class_change"]["data"]
    assert (lecture["meeting_id"], lecture["original_date"], lecture["cancelled"]) == (
        ids["lecture"], "2026-01-22", True,
    )  # fmt: skip
    midterm = items["event_update"]["data"]
    assert (midterm["location"], midterm["before"]["location"]) == ("EX100", "EX200")
    assert all(i["issues"] == [] for i in session["items"])

    # Nothing changed before the review is committed.
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert book["items"][0]["due_date"] == "2026-01-23"
    await api.commit(waiting["session_id"])
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert (book["items"][0]["due_date"], book["items"][0]["due_time"]) == (
        "2026-01-19",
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


async def test_one_announcement_not_read_leaves_the_others(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)
    # Read newest first.
    board.post("n1", "Lab 3 again", clock.now, html="<p>Lab 3 is now due Tuesday.</p>")
    board.post("n2", "Lab 3 due Monday", clock.now, html="<p>Lab 3 is due Monday.</p>")
    model.answers = [
        AppError("ai.usage_limit_reached", 429),  # the monthly limit (M06 §7.1)
        [{"kind": _leaf("deadline"), "item": _leaf("A1"), "day_text": _leaf("Tuesday")}],
    ]
    status = await api.sync(program_id)
    [waiting] = status["announcements"]
    assert waiting["title"] == "Lab 3 again"
    assert len(model.shown) == 2

    # Discarded ("Ignore"): gone from the panel, and nothing changed.
    await api.call("POST", f"/imports/{waiting['session_id']}:discard", json={})
    assert (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"] == []


async def test_not_read_when_turned_off_or_without_a_model(
    api: Api, fake: FakeProvider, clock: Clock, model: Model, monkeypatch: pytest.MonkeyPatch
):
    board = Board(fake)
    program_id, _, _ = await _course(api)
    await api.sync(program_id)

    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": False}})
    clock.advance(hours=1)
    board.post("n1", "Quiz moved", clock.now, html="<p>The quiz moved to Friday.</p>")
    assert (await api.sync(program_id))["announcements"] == []

    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": True}})

    async def unavailable(ctx: Any, purpose: str) -> bool:
        return False

    monkeypatch.setattr(ai, "available", unavailable)
    clock.advance(hours=1)
    board.post("n2", "Lab moved", clock.now, html="<p>The lab moved to Friday.</p>")
    assert (await api.sync(program_id))["announcements"] == []
    assert model.shown == []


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
    [moved, session, unsure] = build_items(
        c,
        _read(
            # Names no class: the course's one class on that day.
            {"kind": _leaf("class_moved"), "class_day_text": _leaf("next Thursday"),
             "location": _leaf("MY150")},
            {"kind": _leaf("new_event"), "title": _leaf("Review session"),
             "day_text": _leaf("Tuesday"), "start_time": _leaf("18:00"),
             "end_time": _leaf("20:00")},
            # A Friday is no day of the Thursday lecture: the review asks which one.
            {"kind": _leaf("class_cancelled"), "item": _leaf("C1"),
             "class_day_text": _leaf("Friday")},
        ),
    )  # fmt: skip
    assert moved.type == "class_change"
    assert moved.data | {"before": None} == {
        "meeting_id": "m1", "label": "LEC0101 · Thu", "original_date": "2026-01-22",
        "original_text": None, "cancelled": False, "new_date": None,
        "start_time": "10:00:00", "end_time": "11:00:00", "location": "MY150", "before": None,
    }  # fmt: skip
    assert session.type == "event"
    assert (session.data["date"], session.data["start_time"], session.data["course_ref"]) == (
        "2026-01-20", "18:00:00", "course:c1",
    )  # fmt: skip
    assert (unsure.data["original_date"], unsure.data["original_text"]) == (None, "Friday")
