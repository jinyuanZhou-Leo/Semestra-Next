"""Changed dates in new announcements (M09 §4.3): read in the background, offered for review as
changes to the user's deadlines, classes and events, written only on commit."""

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
        # The month's cost reached the limit: background calls stop, ones the user asked for
        # run (M06 §7.1).
        self.limit_reached = False

        async def available(ctx: Any, purpose: str) -> bool:
            return True

        async def extract(ctx: Any, purpose: str, schema: Any, **kw: Any) -> Any:
            assert purpose == "extraction"
            if kw["background"] and self.limit_reached:
                raise AppError("ai.usage_limit_reached", 429)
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

    # Each new announcement was read, with the course's items listed; one changing nothing
    # makes no import.
    assert len(model.shown) == 2
    [instructions] = [i for i, text in model.shown if text.startswith("Lab 3 extension")]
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

    # Nothing changed before the review is committed.
    book = await api.call("GET", f"/courses/{course}/assessments")
    assert book["items"][0]["due_date"] == "2026-01-23"
    await api.commit(waiting["session_id"])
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
    model.answers = {
        "Lab 3 due Monday": AppError("ai.provider_error", 502),
        "Lab 3 again": [
            {"kind": _leaf("deadline"), "item": _leaf("A1"), "day_text": _leaf("Tuesday")}
        ],
    }
    status = await api.sync(program_id)
    [waiting] = status["announcements"]
    assert waiting["title"] == "Lab 3 again"
    assert len(model.shown) == 2
    # The one not read is listed with why, not lost.
    [unread] = status["announcements_unread"]
    assert (unread["title"], unread["course_id"], unread["state"], unread["error_code"]) == (
        "Lab 3 due Monday", course, "failed", "ai.provider_error",
    )  # fmt: skip

    # Discarded in the review: gone from the panel, and nothing changed.
    await api.call("POST", f"/imports/{waiting['session_id']}:discard", json={})
    assert (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"] == []

    # Read again when the user asks: shown as being read until done, then what it changes
    # waits for review.
    model.answers["Lab 3 due Monday"] = [
        {"kind": _leaf("deadline"), "item": _leaf("A1"), "day_text": _leaf("Monday"),
         "shift": _leaf("later")}
    ]  # fmt: skip
    status = await _read_again(api, program_id, unread)
    assert [u["state"] for u in status["announcements_unread"]] == ["reading"]
    await api.run_jobs()
    status = await api.call("GET", f"/programs/{program_id}/lms/sync")
    assert status["announcements_unread"] == []
    assert [w["title"] for w in status["announcements"]] == ["Lab 3 due Monday"]


async def _read_again(api: Api, program_id: str, unread: dict[str, Any]) -> dict[str, Any]:
    body = {"announcement_ids": [unread["announcement_id"]]}
    return await api.call(
        "POST", f"/programs/{program_id}/lms/sync/announcements:read-again", json=body
    )


async def _not_read(api: Api, fake: FakeProvider, clock: Clock, model: Model) -> tuple[str, str]:
    """A course whose announcement "Quiz moved" was not read: the monthly limit."""
    board = Board(fake)
    program_id, _, course = await _course(api)
    await api.sync(program_id)
    clock.advance(hours=1)
    board.post("n1", "Quiz moved", clock.now, html="<p>The quiz moved to Friday.</p>")
    model.limit_reached = True
    await api.sync(program_id)
    return program_id, course


async def test_one_not_read_for_the_limit_is_read_when_the_user_asks(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    program_id, _ = await _not_read(api, fake, clock, model)
    [unread] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"]
    assert (unread["state"], unread["error_code"]) == ("failed", "ai.usage_limit_reached")
    assert model.shown == []
    # The limit stops only background calls: the user asked for this one.
    await _read_again(api, program_id, unread)
    await api.run_jobs()
    status = await api.call("GET", f"/programs/{program_id}/lms/sync")
    assert status["announcements_unread"] == []  # read: it changes nothing
    assert len(model.shown) == 1


async def test_one_not_read_can_be_ignored_and_read_again_later(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    program_id, _ = await _not_read(api, fake, clock, model)
    [unread] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"]
    body = {"announcement_ids": [unread["announcement_id"]]}
    status = await api.call(
        "POST", f"/programs/{program_id}/lms/sync/announcements:ignore", json=body
    )
    # Among the ignored, like an ignored new assignment, and never read on its own.
    assert [u["state"] for u in status["announcements_unread"]] == ["ignored"]
    clock.advance(hours=1)
    model.limit_reached = False
    await api.sync(program_id)
    assert model.shown == []
    await _read_again(api, program_id, unread)
    await api.run_jobs()
    assert (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"] == []
    assert len(model.shown) == 1


async def test_a_reading_again_that_ends_failed_is_not_left_being_read(
    api: Api, fake: FakeProvider, clock: Clock, model: Model, monkeypatch: pytest.MonkeyPatch
):
    program_id, _ = await _not_read(api, fake, clock, model)
    [unread] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"]
    model.answers["Quiz moved"] = [
        {"kind": _leaf("new_event"), "title": _leaf("Quiz"), "day_text": _leaf("next Friday")}
    ]

    async def broken(*_: Any) -> None:
        raise RuntimeError("the job ends outside one announcement's reading")

    monkeypatch.setattr(announcement_changes, "hold", broken)
    await _read_again(api, program_id, unread)
    await api.run_jobs()
    [after] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"]
    # Failed again, with its reason, to read again or ignore.
    assert (after["state"], after["error_code"]) == ("failed", "ai.usage_limit_reached")


async def test_ones_not_read_are_offered_only_while_they_can_be_read(
    api: Api, fake: FakeProvider, clock: Clock, model: Model
):
    program_id, course = await _not_read(api, fake, clock, model)

    async def unread() -> list[dict[str, Any]]:
        return (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements_unread"]

    [listed] = await unread()
    # A paused course's are not offered, and come back as they were when it syncs again.
    await api.call("PATCH", f"/courses/{course}/lms-link", json={"sync_enabled": False})
    assert await unread() == []
    await api.call("PATCH", f"/courses/{course}/lms-link", json={"sync_enabled": True})
    assert [u["state"] for u in await unread()] == ["failed"]
    # Nor while reading announcements is turned off.
    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": False}})
    assert await unread() == []
    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": True}})
    # Reading turned off before the job ran: it is back as it was, not gone.
    await _read_again(api, program_id, listed)
    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": False}})
    await api.run_jobs()
    await api.call("PATCH", "/me/settings/lms", json={"values": {"read_announcements": True}})
    assert [(u["state"], u["error_code"]) for u in await unread()] == [
        ("failed", "ai.usage_limit_reached")
    ]
    assert model.shown == []


async def test_one_announcement_not_saved_leaves_the_others(
    api: Api, fake: FakeProvider, clock: Clock, model: Model, monkeypatch: pytest.MonkeyPatch
):
    board = Board(fake)
    program_id, term_id, course = await _course(api)
    await _things(api, program_id, term_id, course)
    await api.sync(program_id)

    clock.advance(hours=1)
    board.post("n1", "Lab 3 again", clock.now, html="<p>Lab 3 is now due Tuesday.</p>")
    board.post("n2", "Lab 3 due Monday", clock.now, html="<p>Lab 3 is due Monday.</p>")
    deadline = {"kind": _leaf("deadline"), "item": _leaf("A1")}
    model.answers = {
        "Lab 3 again": [deadline | {"day_text": _leaf("Tuesday")}],
        "Lab 3 due Monday": [deadline | {"day_text": _leaf("Monday")}],
    }
    save = announcement_changes._save

    async def failing(ctx: Any, link: Any, row: Any, new: Any) -> None:
        await save(ctx, link, row, new)
        if row.title == "Lab 3 due Monday":
            raise RuntimeError("cannot save")

    monkeypatch.setattr(announcement_changes, "_save", failing)
    [waiting] = (await api.sync(program_id))["announcements"]
    assert waiting["title"] == "Lab 3 again"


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
    [waiting] = (await api.sync(program_id))["announcements"]
    # While the review waits, the user moves Lab 3 and that lecture themselves.
    await api.call("PATCH", f"/assessments/{ids['lab']}", json={"due_date": "2026-01-30"})
    await api.call(
        "PUT",
        f"/meetings/{ids['lecture']}/exceptions/2026-01-22",
        json={"kind": "moved", "new_date": "2026-01-23"},
    )

    await api.commit(waiting["session_id"])
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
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
        f"/imports/{waiting['session_id']}/items/{item['id']}",
        json={"data": {"changes": {"due_date": change}}},
    )
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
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
    [waiting] = (await api.sync(program_id))["announcements"]
    # Still waiting when the course stops syncing, or is unlinked.
    await api.call("PATCH", f"/courses/{course}/lms-link", json={"sync_enabled": False})
    assert len((await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]) == 1
    await api.call("DELETE", f"/courses/{course}/lms-link")
    [listed] = (await api.call("GET", f"/programs/{program_id}/lms/sync"))["announcements"]
    assert listed["course"] == waiting["course"] != ""
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
    assert session["status"] == "ready"

    await api.call("DELETE", f"/programs/{program_id}/lms-binding")
    session = await api.call("GET", f"/imports/{waiting['session_id']}")
    assert session["status"] == "discarded"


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
    waiting = (await api.sync(program_id))["announcements"]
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
