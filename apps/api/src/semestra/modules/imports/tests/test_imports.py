"""Import sessions over HTTP and the agent surface (M08 §9)."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any, get_args
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel

from semestra.core.capability import registry
from semestra.core.context import system_ctx
from semestra.core.errors import AppError
from semestra.modules import ai
from semestra.modules.files.tests.conftest import make_png
from semestra.modules.imports import extraction, service
from semestra.modules.imports.models import ImportsItem
from semestra.modules.imports.schemas import (
    DATA_MODELS,
    AssessmentPatchField,
    EventPatchField,
    NewItem,
    PatchField,
    TaskPatchField,
)
from semestra.modules.imports.service import committing, patches
from semestra.modules.imports.service import rows as session_rows
from semestra.modules.imports.tests.test_imports_rules import ACORN, ics, vevent
from semestra.testing import MakeUser, UserHandle, collect_events, direct_session

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]

WINTER = {
    "name": "Winter 2026",
    "start_date": "2026-01-05",
    "end_date": "2026-04-24",
    "breaks": [{"name": "Reading week", "start_date": "2026-02-14", "end_date": "2026-02-22"}],
}


async def times(api: Any, course_id: str) -> list[dict[str, Any]]:
    """The course's weekly times, each with its section's fields."""
    sections = (await api.call("GET", f"/courses/{course_id}/sections"))["items"]
    return [
        {**{k: v for k, v in s.items() if k != "meetings"}, **m}
        for s in sections
        for m in s["meetings"]
    ]


def ev(value: Any, page: int = 1, quote: str | None = None) -> dict[str, Any]:
    return {
        "value": value,
        "evidence": {"page": page, "quote": quote or str(value)},
        "confidence": 0.9,
    }


SYLLABUS = {
    "course": {
        "code": ev("APS105H1"),
        "title": ev("Computer Fundamentals"),
        "credits": ev(0.5),
        "instructors": [{"name": ev("Ada Lovelace"), "email": ev("ada@example.edu")}],
        "description": ev("Programming in C."),
    },
    "grading": {
        "categories": [
            {"name": ev("Labs"), "weight": ev(20)},
            {"name": ev("Bonus work"), "weight": ev(5)},
        ],
        "assessments": [
            {"title": ev("Lab 1"), "category": ev("Labs"), "weight": ev(10),
             "due_text": ev("Week 3, Friday")},
            {"title": ev("Lab 2"), "category": ev("Labs"), "weight": ev(10),
             "due_text": ev("TBA")},
            {"title": ev("Journal"), "category": ev("Bonus work"), "weight": ev(5),
             "due_date": ev("2026-04-01")},
            {"title": ev("Midterm"), "weight": ev(25), "due_text": ev("Week 7, Thursday")},
            {"title": ev("Final exam"), "weight": ev(35)},
        ],
    },
    "meetings": [
        {"type": ev("Lecture"), "weekday": ev(2), "start_time": ev("09:00"),
         "end_time": ev("10:00"), "location": ev("BA 1130")},
        {"type": ev("Lab"), "weekday": ev(4), "start_time": ev("14:00"), "end_time": ev("16:00")},
        {"type": ev("Office hours"), "weekday": ev(3), "start_time": ev("15:00"),
         "end_time": ev("16:00"), "location": ev("BA 4120"), "host": ev("Ada Lovelace")},
        {"type": ev("Office hours"), "weekday": ev(5), "start_time": ev("10:00"),
         "end_time": ev("11:00"), "location": ev("BA 4120"), "host": ev("Ada Lovelace")},
        {"type": ev("Office hours"), "weekday": ev(5), "start_time": ev("10:00"),
         "end_time": ev("11:00"), "location": ev("BA 3114"), "host": ev("Grace Hopper")},
    ],
    "important_dates": [
        {"title": ev("Midterm"), "date_text": ev("Week 7")},
        {"title": ev("Drop deadline"), "date_text": ev("March 9"), "kind": ev("deadline")},
        {"title": ev("No class: holiday"), "date": ev("2026-02-16"), "kind": ev("no_class")},
    ],
}  # fmt: skip


class Api:
    def __init__(self, client: AsyncClient) -> None:
        self.client = client

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()

    async def program(self) -> str:
        program = await self.call(
            "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto"}
        )
        return program["id"]

    async def term(self, program_id: str) -> str:
        return (await self.call("POST", f"/programs/{program_id}/terms", json=WINTER))["term"]["id"]

    async def course(self, program_id: str, term_id: str, **body: Any) -> dict[str, Any]:
        payload = {"title": "Computer Fundamentals", "code": "APS105H1", "term_ids": [term_id]}
        return await self.call("POST", f"/programs/{program_id}/courses", json={**payload, **body})

    async def upload(self, name: str, data: bytes, mime: str) -> str:
        r = await self.call("POST", "/imports/uploads", files={"file": (name, data, mime)})
        return r["id"]

    async def create(self, program_id: str, status: int = 200, **body: Any) -> Any:
        return await self.call("POST", f"/programs/{program_id}/imports", status, json=body)

    async def commit(self, session_id: str, status: int = 200, **body: Any) -> Any:
        return await self.call("POST", f"/imports/{session_id}:commit", status, json=body)


@pytest.fixture
async def api(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> Api:
    await login_as(client, await make_user())
    return Api(client)


@pytest.fixture
def fake_ai(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """AI is "available" and extraction returns `SYLLABUS` (or what the test puts first)."""
    answers: list[dict[str, Any]] = []
    calls: list[dict[str, Any]] = []

    def available(ctx: Any, purpose: str) -> bool:
        return True

    async def run_extract(ctx: Any, purpose: str, schema: Any, **kwargs: Any) -> Any:
        calls.append({"purpose": purpose, **kwargs})
        value = answers.pop(0) if answers else SYLLABUS
        # Like M06: only the fields of the requested parts are read.
        asked = {name for part in kwargs.get("parts") or [schema.model_fields] for name in part}
        value = {k: v for k, v in value.items() if k in asked}
        return ai.Extraction(value=schema.model_validate(value))

    monkeypatch.setattr(ai, "available", available)
    monkeypatch.setattr(extraction, "run_extract", run_extract)
    return answers


def by_type(session: dict[str, Any], type_: str) -> list[dict[str, Any]]:
    return [i for i in session["items"] if i["type"] == type_]


def issue_codes(item: dict[str, Any]) -> list[str]:
    return [i["code"] for i in item["issues"]]


async def test_ics_import_creates_courses_and_meetings_once(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    assert session["status"] == "ready"
    assert [c["data"]["code"] for c in by_type(session, "course")] == ["APS105H1", "MAT188H1"]
    assert len(by_type(session, "meeting")) == 4
    assert session["summary"]["counts"] == {"course": 2, "meeting": 4, "event": 2}
    # The reading week has no course; its date is known.
    assert all(not i["issues"] for i in session["items"])

    done = await api.commit(session["id"])
    assert done["created"] == 8
    assert done["failed"] == 0
    assert done["session"]["status"] == "committed"
    courses = await api.call("GET", f"/programs/{program_id}/courses")
    aps = next(c for c in courses["items"] if c["code"] == "APS105H1")
    meetings = await times(api, aps["id"])
    lec = next(m for m in meetings if m["weekday"] == 1)
    assert (lec["start_week"], lec["end_week"], lec["section_code"]) == (1, 13, "LEC0101")
    assert next(m for m in meetings if m["type_code"] == "TUT")["recurrence"] == "biweekly"

    # Committing again writes nothing (idempotent).
    again = await api.commit(session["id"])
    assert (again["created"], again["updated"], again["failed"]) == (0, 0, 0)

    # A second import of the same file keeps the existing courses and updates the meetings.
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    second = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    course_items = by_type(second, "course")
    assert all(c["decision"] == "reject" for c in course_items)
    assert all("import.duplicate_course" in issue_codes(c) for c in course_items)
    assert all(m["data"]["course_ref"].startswith("course:") for m in by_type(second, "meeting"))
    result = await api.commit(second["id"])
    assert result["failed"] == 0
    courses = await api.call("GET", f"/programs/{program_id}/courses")
    assert len(courses["items"]) == 2
    meetings = await times(api, aps["id"])
    assert len(meetings) == 3


async def test_ics_import_marks_full_year_courses_by_their_code(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    data = ics(
        vevent(uid=":y1", summary=":CSC110Y1 LEC0101", dtstart=":20260302T140000",
               dtend=":20260302T150000"),
    )  # fmt: skip
    upload = await api.upload("year.ics", data, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    (course,) = by_type(session, "course")
    assert course["data"]["planned_terms"] == 2


async def test_a_repeated_import_takes_back_only_its_own_cancellations(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)

    def lecture(exdate: str) -> bytes:
        return ics(
            vevent(
                uid=":lec",
                summary=":APS105H1 LEC0101",
                dtstart=";TZID=America/Toronto:20260105T100000",
                dtend=";TZID=America/Toronto:20260105T110000",
                rrule=":FREQ=WEEKLY;UNTIL=20260410T235959Z;BYDAY=MO",
                exdate=f";TZID=America/Toronto:{exdate}T100000",
            )
        )

    async def run(data: bytes) -> None:
        upload = await api.upload("acorn.ics", data, "text/calendar")
        session = await api.create(
            program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
            upload_ids=[upload],
        )  # fmt: skip
        assert (await api.commit(session["id"]))["failed"] == 0

    await run(lecture("20260126"))
    courses = await api.call("GET", f"/programs/{program_id}/courses")
    course_id = courses["items"][0]["id"]
    (meeting,) = await times(api, course_id)
    # The user's own changes: one more cancellation, and a move of a date the file cancels later.
    for day, body in (
        ("2026-02-02", {"kind": "cancelled"}),
        ("2026-02-09", {"kind": "moved", "new_location": "BA 1130"}),
    ):
        await api.call("PUT", f"/meetings/{meeting['id']}/exceptions/{day}", json=body)

    await run(lecture("20260209"))
    (meeting,) = await times(api, course_id)
    assert [(e["original_date"], e["kind"], e["imported"]) for e in meeting["exceptions"]] == [
        ("2026-02-02", "cancelled", False),
        ("2026-02-09", "moved", False),
    ]


async def test_bad_uploads_and_sources(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    r = await api.client.post(
        "/imports/uploads",
        files={"file": ("a.exe", b"MZ\x90\x00\x03\x00", "application/x-msdownload")},
    )
    assert r.status_code == 415
    upload = await api.upload("bad.ics", b"garbage", "text/calendar")
    err = await api.create(
        program_id, 422, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    assert err["error"]["code"] in ("import.ics_invalid", "import.no_content")
    # AI sources need a configured model.
    err = await api.create(
        program_id, 409, source_kind="text", target={"kind": "term", "term_id": term_id},
        text="Midterm on March 3",
    )  # fmt: skip
    assert err["error"]["code"] == "ai.not_configured"


async def test_waiting_for_extraction_takes_one_call(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(session_rows, "WAIT_POLL_SECONDS", 0.05)
    program_id = await api.program()
    term_id = await api.term(program_id)
    session = await api.create(
        program_id, source_kind="text", target={"kind": "term", "term_id": term_id},
        text="APS105 syllabus ...",
    )  # fmt: skip
    url = f"/imports/{session['id']}"
    # Nothing finishes it: the wait ends at the limit with the session still extracting.
    timed_out = await api.call("GET", url, params={"wait_seconds": 1})
    assert timed_out["status"] == "extracting"

    async def finish_soon() -> None:
        await asyncio.sleep(0.2)
        await run_jobs()

    waited, _ = await asyncio.gather(
        api.call("GET", url, params={"wait_seconds": 20}), finish_soon()
    )
    assert waited["status"] == "ready"
    assert waited["items"]
    await api.call("GET", url, 422, params={"wait_seconds": 26})

    # Discarding it while someone waits ends the wait with the new status.
    other = await api.create(
        program_id, source_kind="text", target={"kind": "term", "term_id": term_id},
        text="MAT188 syllabus ...",
    )  # fmt: skip

    async def discard_soon() -> None:
        await asyncio.sleep(0.2)
        await api.call("POST", f"/imports/{other['id']}:discard")

    waited, _ = await asyncio.gather(
        api.call("GET", f"/imports/{other['id']}", params={"wait_seconds": 20}), discard_soon()
    )
    assert waited["status"] == "discarded"


async def test_syllabus_for_existing_course(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id, title="APS 105")
    # Already in the gradebook: counted in the course's weight total.
    await api.call(
        "POST", f"/courses/{course['id']}/assessments", json={"title": "Quiz 0", "weight": 5}
    )
    session = await api.create(
        program_id, source_kind="text",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        text="APS105 syllabus ...",
    )  # fmt: skip
    assert session["status"] == "extracting"
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["status"] == "ready"

    (patch,) = by_type(session, "course_patch")
    # Changing the course itself is opt-in outside "Update course info".
    assert patch["decision"] == "reject"
    assert set(patch["data"]["changes"]) == {"title", "instructors", "description"}
    assert patch["data"]["changes"]["title"] == {
        "old": "APS 105", "new": "Computer Fundamentals", "apply": True
    }  # fmt: skip
    assert patch["evidence"]["title"]["quote"] == "Computer Fundamentals"
    assert patch["confidence"]["title"] == "high"

    cats = by_type(session, "category")
    # A name the course has no category for makes a new one (no key until the commit).
    assert [(c["data"]["name"], c["data"].get("key")) for c in cats] == [
        ("Labs", "lab"),
        ("Bonus work", None),
    ]
    assessments = {a["data"]["title"]: a for a in by_type(session, "assessment")}
    assert assessments["Lab 1"]["data"]["due_date"] == "2026-01-23"  # week 3 Friday
    assert assessments["Midterm"]["data"]["due_date"] == "2026-02-26"  # week 7 skips reading week
    assert assessments["Lab 2"]["data"]["category_ref"] == f"item:{cats[0]['id']}"
    assert assessments["Midterm"]["data"]["category_ref"] == "key:exam"
    assert "import.date_unresolved" in issue_codes(assessments["Lab 2"])
    # 5 already in the gradebook + 10 + 10 + 5 + 25 + 35: the course's total, not an issue.
    assert session["summary"]["weights"] == [
        {"course_ref": f"course:{course['id']}", "total": 90.0, "existing": 1, "ok": False}
    ]
    # Important dates: an assessment twin is dropped, a deadline becomes a task.
    assert [t["data"]["title"] for t in by_type(session, "task")] == ["Drop deadline"]
    assert by_type(session, "task")[0]["data"]["due_date"] == "2026-03-09"
    assert [e["data"]["title"] for e in by_type(session, "event")] == ["No class: holiday"]
    meetings = by_type(session, "meeting")
    assert [m["data"]["type_code"] for m in meetings] == ["LEC", "PRA", "OH", "OH", "OH"]
    assert meetings[2]["data"]["instructor"] == "Ada Lovelace"

    # A misspelt field is refused, not silently dropped.
    lab2 = assessments["Lab 2"]
    err = await api.call(
        "PATCH", f"/imports/{session['id']}/items/{lab2['id']}", 422,
        json={"data": {"weigth": 20}},
    )  # fmt: skip
    errors = err["error"]["params"]["errors"]
    assert errors == [{"loc": ["data", "weigth"], "code": "extra_forbidden"}]
    err = await api.call(
        "PATCH", f"/imports/{session['id']}/items/{lab2['id']}", 422,
        json={"data": {"weigth": None}},
    )  # fmt: skip
    assert err["error"]["params"]["errors"] == [
        {"loc": ["data", "weigth"], "code": "extra_forbidden"}
    ]
    # A bulk decision needs at least one filter.
    err = await api.call(
        "POST", f"/imports/{session['id']}/items:decide", 422, json={"decision": "reject"}
    )
    assert err["error"]["params"]["errors"][0]["code"] == "filter_required"

    # Fix the weights and the date by hand; the issues go away.
    session = await api.call(
        "PATCH", f"/imports/{session['id']}/items/{lab2['id']}",
        json={"data": {"due_date": "2026-02-13"}},
    )  # fmt: skip
    final = next(a for a in by_type(session, "assessment") if a["data"]["title"] == "Final exam")
    session = await api.call(
        "PATCH", f"/imports/{session['id']}/items/{final['id']}", json={"data": {"weight": 50}}
    )
    assert session["summary"]["issues"] == {}
    # Tasks are covered by test_pdf_syllabus_with_a_task.
    decided = await api.call(
        "POST", f"/imports/{session['id']}/items:decide", json={"decision": "reject",
                                                                  "types": ["task"]},
    )  # fmt: skip
    assert decided["changed"] == 1
    await api.call(
        "PATCH", f"/imports/{session['id']}/items/{patch['id']}", json={"decision": "accept"}
    )

    done = await api.commit(session["id"])
    assert done["failed"] == 0, [i["result"] for i in done["session"]["items"] if i["result"]]
    book = await api.call("GET", f"/courses/{course['id']}/gradebook")
    titles = sorted(a["title"] for a in book["assessments"])
    assert titles == ["Final exam", "Journal", "Lab 1", "Lab 2", "Midterm", "Quiz 0"]
    keys = {c["key"] for c in book["categories"]}
    assert {"lab", "exam", "bonus-work"} <= keys
    lab_id = next(c["id"] for c in book["categories"] if c["key"] == "lab")
    assert {a["category_id"] for a in book["assessments"] if a["title"].startswith("Lab")} == {
        lab_id
    }
    updated = await api.call("GET", f"/courses/{course['id']}")
    assert updated["title"] == "Computer Fundamentals"
    assert updated["instructors"][0]["name"] == "Ada Lovelace"
    meetings = await times(api, course["id"])
    assert [(m["weekday"], m["type_code"]) for m in meetings if m["type_code"] != "OH"] == [
        (2, "LEC"),
        (4, "PRA"),
    ]
    # Office hours: one section per person, holding each of their weekly times.
    office = {}
    for m in meetings:
        if m["type_code"] == "OH":
            office.setdefault(m["instructor"], []).append((m["weekday"], m["section_id"]))
    assert {who: sorted(day for day, _ in t) for who, t in office.items()} == {
        "Ada Lovelace": [3, 5],
        "Grace Hopper": [5],
    }
    assert len({sid for _, sid in office["Ada Lovelace"]}) == 1

    # Importing the same syllabus again: no duplicates.
    second = await api.create(
        program_id, source_kind="text",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        text="APS105 syllabus ...",
    )  # fmt: skip
    await run_jobs()
    second = await api.call("GET", f"/imports/{second['id']}")
    assert all(
        a["decision"] == "reject" and "import.duplicate_assessment" in issue_codes(a)
        for a in by_type(second, "assessment")
    )
    await api.call(
        "POST", f"/imports/{second['id']}/items:decide",
        json={"decision": "reject", "types": ["task", "event"]},
    )  # fmt: skip
    again = await api.commit(second["id"])
    assert again["failed"] == 0
    book = await api.call("GET", f"/courses/{course['id']}/gradebook")
    assert len(book["assessments"]) == 6  # with Quiz 0
    meetings = await times(api, course["id"])
    assert len(meetings) == 5
    assert len({m["section_id"] for m in meetings if m["type_code"] == "OH"}) == 2


async def test_wizard_session_for_an_existing_term_uses_its_weeks(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    # "Add course" on a term that exists: week numbers skip its reading week.
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("aps105.txt", b"APS105 syllabus", "text/plain")
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "term_wizard", "term_id": term_id, "start_date": "2026-01-05",
                "end_date": "2026-04-24"},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    midterm = next(a for a in by_type(session, "assessment") if a["data"]["title"] == "Midterm")
    assert midterm["data"]["due_date"] == "2026-02-26"


async def test_wizard_session_commits_after_the_term_exists(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    upload = await api.upload("aps105.txt", b"APS105 syllabus", "text/plain")
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "term_wizard", "start_date": "2026-01-05", "end_date": "2026-04-24"},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["source_refs"][0]["status"] == "done"
    (course_item,) = by_type(session, "course")
    assert course_item["data"]["code"] == "APS105H1"
    midterm = next(a for a in by_type(session, "assessment") if a["data"]["title"] == "Midterm")
    # Plain weeks from the wizard's dates (breaks are not known yet).
    assert midterm["data"]["due_date"] == "2026-02-19"
    evidence = midterm["evidence"]["title"]
    assert evidence["upload_id"] == upload

    # Waiting for review: listed among the unfinished imports until it is committed.
    unfinished = await api.call("GET", f"/programs/{program_id}/imports?unfinished=true")
    assert [h["id"] for h in unfinished["items"]] == [session["id"]]

    # Not committable before the wizard created the term.
    err = await api.commit(session["id"], 422)
    assert err["error"]["code"] == "import.term_unresolved"

    created = await api.call(
        "POST", f"/programs/{program_id}/terms",
        json={**WINTER, "courses": [{"code": "APS105H1", "title": "Computer Fundamentals"}]},
    )  # fmt: skip
    course_id = created["course_ids"][0]
    await api.call(
        "POST", f"/imports/{session['id']}/items:decide", json={"decision": "reject",
                                                                  "types": ["task"]},
    )  # fmt: skip
    done = await api.commit(
        session["id"], wizard_courses=[{"item_id": course_item["id"], "course_id": course_id}]
    )
    assert done["failed"] == 0, [i["result"] for i in done["session"]["items"] if i["result"]]
    assert done["session"]["target"]["term_id"] == created["term"]["id"]
    meetings = await times(api, course_id)
    assert {m["term_id"] for m in meetings} == {created["term"]["id"]}
    book = await api.call("GET", f"/courses/{course_id}/gradebook")
    assert len(book["assessments"]) == 5
    # The uploaded syllabus is not left behind in the import's own storage forever: without
    # M07 it stays with the session until the session expires.
    history = await api.call("GET", f"/programs/{program_id}/imports")
    assert [h["status"] for h in history["items"]] == ["committed"]
    unfinished = await api.call("GET", f"/programs/{program_id}/imports?unfinished=true")
    assert unfinished["items"] == []


async def test_a_failed_reading_waits_until_the_user_has_seen_it(
    api: Api, app: FastAPI, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    me = await api.call("GET", "/account/me")
    fake_ai.append({})  # nothing to import in it
    with collect_events(app, me["id"]) as pushed:
        session = await api.create(
            program_id, source_kind="text", target={"kind": "term", "term_id": term_id},
            text="notes",
        )  # fmt: skip
        await run_jobs()
    # Every status is announced, from the start: open pages follow the list without reloading.
    statuses = [e["data"]["status"] for e in pushed if e["type"].startswith("imports.session.")]
    assert statuses == ["extracting", "failed"]
    # Read in the background and failed: still there to come back to, with its reason.
    unfinished = await api.call("GET", f"/programs/{program_id}/imports?unfinished=true")
    assert [(s["id"], s["status"]) for s in unfinished["items"]] == [(session["id"], "failed")]

    with collect_events(app, me["id"]) as pushed:
        await api.call("POST", f"/imports/{session['id']}:discard")
    assert [e["type"] for e in pushed] == ["imports.session.discarded"]
    unfinished = await api.call("GET", f"/programs/{program_id}/imports?unfinished=true")
    assert unfinished["items"] == []


async def test_a_failed_reading_is_read_again_from_the_text_it_kept(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Retrying reads the same import again: the pasted text is still on the server, so it can
    be retried from anywhere, not just where it was pasted."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))
    fake_ai.append({})  # nothing read the first time
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="Lab 2 report is due Jan 23.", source_meta={"only": "dates"},
    )  # fmt: skip
    await run_jobs()
    failed = await api.call("GET", f"/imports/{session['id']}")
    assert failed["status"] == "failed"
    fake_ai.append({"important_dates": [
        {"title": ev("Lab 2 report"), "kind": ev("deadline"),
         "date_text": ev("Jan 23"), "date": ev("2026-01-23")},
    ]})  # fmt: skip
    again = await api.call("POST", f"/imports/{session['id']}:retry")
    assert (again["status"], again["error_code"]) == ("extracting", None)
    await run_jobs()
    done = await api.call("GET", f"/imports/{session['id']}")
    assert done["status"] == "ready"
    assert [i["data"]["title"] for i in by_type(done, "task")] == ["Lab 2 report"]
    # Only a failed import is read again.
    closed = await api.call("POST", f"/imports/{session['id']}:retry", 409)
    assert closed["error"]["code"] == "import.session_closed"


async def test_values_kept_as_read_are_no_longer_uncertain(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    quiz = {
        "title": ev("Quiz"),
        "weight": {**ev(30), "confidence": 0.6},
        "due_text": {**ev("Week 3"), "confidence": 0.3},
    }
    fake_ai.append({"grading": {"assessments": [quiz]}})
    course = await api.course(program_id, term_id)
    session = await api.create(
        program_id, source_kind="text", text="quiz",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    (quiz,) = by_type(session, "assessment")
    # Only what the review shows is marked: the deadline as written is not.
    assert {k: v for k, v in quiz["confidence"].items() if v != "high"} == {"weight": "medium"}
    await api.call(
        "PATCH", f"/imports/{session['id']}/items/{quiz['id']}", json={"confirmed": ["weight"]}
    )
    session = await api.call("GET", f"/imports/{session['id']}")
    (quiz,) = by_type(session, "assessment")
    assert "weight" not in quiz["confidence"]
    assert quiz["data"]["weight"] == 30


async def test_failed_items_are_retried_alone(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    program_id = await api.program()
    term_id = await api.term(program_id)
    session = await api.create(
        program_id, source_kind="text", target={"kind": "term", "term_id": term_id},
        text="syllabus",
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    await api.call(
        "POST", f"/imports/{session['id']}/items:decide", json={"decision": "reject",
                                                                  "types": ["task"]},
    )  # fmt: skip
    # The holiday event loses its date: it fails on commit, everything else is written.
    holiday = by_type(session, "event")[0]
    await api.call(
        "PATCH", f"/imports/{session['id']}/items/{holiday['id']}", json={"data": {"date": None}}
    )
    done = await api.commit(session["id"])
    assert done["failed"] == 1
    failed = next(i for i in done["session"]["items"] if i["id"] == holiday["id"])
    assert failed["result"]["error_code"] == "import.date_unresolved"
    created = done["created"]
    assert created > 5

    # Fixing it and committing again only writes that one.
    await api.call(
        "PATCH", f"/imports/{session['id']}/items/{holiday['id']}",
        json={"data": {"date": "2026-02-16"}},
    )  # fmt: skip
    again = await api.commit(session["id"])
    assert (again["created"], again["failed"]) == (1, 0)
    events = await api.call(
        "GET", f"/programs/{program_id}/events", params={"start": "2026-02-01", "end": "2026-03-01"}
    )
    assert [e["title"] for e in events["items"]] == ["No class: holiday"]


async def test_commit_hook_failure_rolls_back(
    app: FastAPI, api: Api, monkeypatch: pytest.MonkeyPatch
):
    program_id = await api.program()
    term_id = await api.term(program_id)

    async def hook(ctx: Any, session: Any, created: dict[str, str]) -> None:
        assert created
        raise RuntimeError("hook failed")

    monkeypatch.setitem(committing._commit_hooks, "ics", [hook])  # pyright: ignore[reportPrivateUsage]
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    with pytest.raises(RuntimeError):
        await api.client.post(f"/imports/{session['id']}:commit", json={})
    courses = await api.call("GET", f"/programs/{program_id}/courses")
    assert courses["items"] == []


async def test_agent_adds_items_and_session_closes(app: FastAPI, api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        created = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(created, dict)
        session_id = created["id"]
        await registry.invoke(
            ctx,
            "imports.item.add_many",
            {"session_id": session_id, "items": [
                {"key": "c", "type": "course", "data": {"title": "Linear Algebra",
                                                          "code": "MAT188H1"}},
                {"type": "assessment", "data": {"course_ref": "item:c", "title": "Quiz 1",
                                                 "weight": 100, "category_ref": "key:quiz"}},
            ]},
            "agent",
        )  # fmt: skip
        with pytest.raises(AppError) as err:
            await registry.invoke(
                ctx,
                "imports.item.add_many",
                {"session_id": session_id, "items": [
                    {"type": "meeting", "data": {"course_ref": "item:nope", "weekday": 1,
                                                  "start_time": "09:00", "end_time": "10:00"}}
                ]},
                "agent",
            )  # fmt: skip
        assert err.value.code == "import.course_ref_missing"
        # Each type has its own fields: a misspelt or made-up one is refused, not dropped.
        with pytest.raises(AppError) as err:
            await registry.invoke(
                ctx,
                "imports.item.add_many",
                {"session_id": session_id, "items": [
                    {"type": "meeting", "data": {"course_ref": "item:c", "weekday": 1,
                                                  "start_time": "09:00", "end_time": "10:00",
                                                  "skip_breaks": True}}
                ]},
                "agent",
            )  # fmt: skip
        assert err.value.code == "common.validation"
        assert any("skip_breaks" in e["loc"] for e in err.value.params["errors"])
        await ctx.commit()

    session = await api.call("GET", f"/imports/{session_id}")
    assert session["status"] == "ready"
    assert session["summary"]["issues"] == {}
    done = await api.commit(session_id)
    assert (done["created"], done["failed"]) == (2, 0)
    # Closed sessions refuse changes.
    item = session["items"][1]
    err = await api.call(
        "PATCH", f"/imports/{session_id}/items/{item['id']}", 409, json={"decision": "reject"}
    )
    assert err["error"]["code"] == "import.session_closed"
    err = await api.call("POST", f"/imports/{session_id}:discard", 409)
    assert err["error"]["code"] == "import.session_closed"


async def test_discard_removes_uploads(app: FastAPI, api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    content = await api.client.get(f"/imports/uploads/{upload}/content")
    assert content.status_code == 200
    assert content.content == ACORN
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    usage = await api.call("GET", "/storage/usage")
    assert usage["by_module"]["imports"] == len(ACORN)
    discarded = await api.call("POST", f"/imports/{session['id']}:discard")
    assert discarded["status"] == "discarded"
    assert (await api.client.get(f"/imports/uploads/{upload}/content")).status_code == 404
    err = await api.commit(session["id"], 409)
    assert err["error"]["code"] == "import.session_closed"


async def test_timetable_screenshot(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    program_id = await api.program()
    term_id = await api.term(program_id)
    await api.course(program_id, term_id)
    fake_ai.append(
        {
            "cells": [
                {"course_code": ev("APS105H1"), "type": ev("LEC"), "section": ev("LEC0101"),
                 "weekday": ev(1), "start_time": ev("10:00"), "end_time": ev("11:00")},
                {"course_code": ev("ECE110H1"), "title": ev("Electrical Fundamentals"),
                 "type": ev("Tutorial"), "weekday": ev(3), "start_time": ev("13:00"),
                 "end_time": ev("15:00"), "location": ev("GB 119")},
                {"course_code": ev("XXX"), "weekday": ev(9), "start_time": ev("13:00"),
                 "end_time": ev("12:00")},
            ]
        }
    )  # fmt: skip
    upload = await api.upload("week.png", make_png(), "image/png")
    session = await api.create(
        program_id, source_kind="timetable_image", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["status"] == "ready"
    courses = by_type(session, "course")
    assert [(c["data"]["code"], c["decision"]) for c in courses] == [
        ("APS105H1", "reject"),
        ("ECE110H1", "accept"),
    ]
    meetings = by_type(session, "meeting")
    assert [(m["data"]["type_code"], m["data"]["weekday"]) for m in meetings] == [
        ("LEC", 1),
        ("TUT", 3),
    ]
    done = await api.commit(session["id"])
    assert (done["created"], done["failed"]) == (3, 0)


async def test_course_info_keeps_only_the_field_changes(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id, title="APS 105")
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="APS105 syllabus ...", source_meta={"only": "course_info"},
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["status"] == "ready"
    assert [i["type"] for i in session["items"]] == ["course_patch"]
    done = await api.commit(session["id"])
    assert (done["updated"], done["failed"]) == (1, 0)
    updated = await api.call("GET", f"/courses/{course['id']}")
    assert updated["title"] == "Computer Fundamentals"


async def test_an_mcp_client_lets_the_user_keep_a_course_field(
    app: FastAPI, api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Committing over MCP asks about each course field that would change (M12 §5 "forms")."""
    import mcp_types as types

    from semestra.modules.agent.tests.conftest import mcp_session

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id, title="APS 105")
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="APS105 syllabus ...", source_meta={"only": "course_info"},
    )  # fmt: skip
    await run_jobs()
    token = (
        await api.call("POST", "/account/tokens", json={"name": "Claude", "scopes": ["write"]})
    )["token"]
    tool, args = "imports__session__commit", {"session_id": session["id"]}
    async with mcp_session(app, token, forms=True) as mcp:
        asked = await mcp.call_tool(tool, args, allow_input_required=True)
        assert isinstance(asked, types.InputRequiredResult)
        assert asked.input_requests
        form = asked.input_requests["confirm"].params
        assert isinstance(form, types.ElicitRequestFormParams)
        props = form.requested_schema["properties"]
        key, prop = next((k, p) for k, p in props.items() if p["title"] == "APS105H1 · Title")
        assert [o["title"] for o in prop["oneOf"]] == [
            "Keep APS 105",
            "Replace with Computer Fundamentals",
        ]
        assert prop["default"] == "replace"
        answer = types.ElicitResult(action="accept", content={key: "keep"})
        done = await mcp.call_tool(
            tool, args, input_responses={"confirm": answer}, request_state=asked.request_state
        )
        assert done.is_error is False
    assert (await api.call("GET", f"/courses/{course['id']}"))["title"] == "APS 105"


async def test_ics_into_one_course_takes_only_its_meetings(api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id, code="MAT188H1", title="Linear Algebra")
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    assert by_type(session, "course") == []
    meetings = by_type(session, "meeting")
    assert {m["data"]["course_ref"] for m in meetings} == {f"course:{course['id']}"}
    assert all(not m["issues"] for m in meetings)
    # The file's other course (APS105) is listed but switched off.
    decisions = sorted(m["decision"] for m in meetings)
    assert decisions == ["accept", "reject", "reject", "reject"]  # MAT188: 1, APS105: 3
    assert all(e["data"].get("course_ref") for e in by_type(session, "event"))


async def test_wizard_drops_what_belongs_to_removed_courses(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    session = await api.create(
        program_id, source_kind="text",
        target={"kind": "term_wizard", "start_date": "2026-01-05", "end_date": "2026-04-24"},
        text="APS105 syllabus",
    )  # fmt: skip
    await run_jobs()
    await api.call("POST", f"/programs/{program_id}/terms", json=WINTER)
    # The user removed the only course row in the wizard: nothing of it is written or failed.
    done = await api.commit(session["id"], wizard_courses=[])
    assert (done["created"], done["failed"]) == (0, 0)
    assert all(i["decision"] == "reject" for i in done["session"]["items"] if i["type"] != "event")


async def test_course_page_timetable_keeps_other_courses_off(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    fake_ai.append(
        {
            "cells": [
                {"course_code": ev("APS105H1"), "type": ev("LEC"), "weekday": ev(1),
                 "start_time": ev("10:00"), "end_time": ev("11:00")},
                {"course_code": ev("ECE110H1"), "type": ev("LEC"), "weekday": ev(3),
                 "start_time": ev("13:00"), "end_time": ev("15:00")},
            ]
        }
    )  # fmt: skip
    upload = await api.upload("week.png", make_png(), "image/png")
    session = await api.create(
        program_id, source_kind="timetable_image",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert by_type(session, "course") == []
    assert [(m["data"]["weekday"], m["decision"]) for m in by_type(session, "meeting")] == [
        (1, "accept"),
        (3, "reject"),
    ]


async def test_image_syllabus_goes_to_the_vision_model(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs, monkeypatch: pytest.MonkeyPatch
):
    seen: list[dict[str, Any]] = []
    real = extraction.run_extract

    async def spy(ctx: Any, purpose: str, schema: Any, **kwargs: Any) -> Any:
        seen.append({"purpose": purpose, "images": len(kwargs.get("images") or [])})
        return await real(ctx, purpose, schema, **kwargs)

    monkeypatch.setattr(extraction, "run_extract", spy)
    program_id = await api.program()
    upload = await api.upload("syllabus.png", make_png(), "image/png")
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "term_wizard", "start_date": "2026-01-05", "end_date": "2026-04-24"},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["source_refs"][0]["status"] == "done"
    assert seen == [{"purpose": "vision", "images": 1}]
    assert by_type(session, "course")[0]["data"]["code"] == "APS105H1"


async def test_untitled_syllabus_does_not_rename_the_course(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id, title="Programming Fundamentals")
    untitled = {**SYLLABUS, "course": {**SYLLABUS["course"], "title": ev(None)}}
    fake_ai.append(untitled)
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="APS105 ...", source_meta={"only": "course_info"},
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    (patch,) = by_type(session, "course_patch")
    assert "title" not in patch["data"]["changes"]
    assert patch["decision"] == "accept"
    # Instructors are added to the course's list.
    assert [i["name"] for i in patch["data"]["changes"]["instructors"]["new"]] == ["Ada Lovelace"]

    # A new course without a title is named after its code.
    fake_ai.append(untitled)
    wizard = await api.create(
        await api.program(), source_kind="text",
        target={"kind": "term_wizard", "start_date": "2026-09-01", "end_date": "2026-12-20"},
        text="APS105 ...",
    )  # fmt: skip
    await run_jobs()
    wizard = await api.call("GET", f"/imports/{wizard['id']}")
    assert by_type(wizard, "course")[0]["data"]["title"] == "APS105H1"


async def test_course_info_up_to_date(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(
        program_id, term_id, title="Computer Fundamentals", description="Programming in C.",
        instructors=[{"name": "Ada Lovelace", "email": "ada@example.edu"}],
    )  # fmt: skip
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="APS105 ...", source_meta={"only": "course_info"},
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert (session["status"], session["error_code"]) == ("up_to_date", None)


async def test_discard_while_reading_stays_discarded(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs, monkeypatch: pytest.MonkeyPatch
):
    program_id = await api.program()
    session = await api.create(
        program_id, source_kind="text",
        target={"kind": "term_wizard", "start_date": "2026-01-05", "end_date": "2026-04-24"},
        text="APS105 ...",
    )  # fmt: skip
    real = extraction.run_extract

    async def discard_meanwhile(ctx: Any, purpose: str, schema: Any, **kwargs: Any) -> Any:
        await api.call("POST", f"/imports/{session['id']}:discard")
        return await real(ctx, purpose, schema, **kwargs)

    monkeypatch.setattr(extraction, "run_extract", discard_meanwhile)
    await run_jobs()
    after = await api.call("GET", f"/imports/{session['id']}")
    assert after["status"] == "discarded"
    assert after["items"] == []


async def test_pdf_syllabus_with_a_task(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    """With M05 and M07 present: a PDF is read by M07's parser and a deadline becomes a task."""
    from semestra.modules.files.tests.conftest import make_pdf

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    pdf = make_pdf(["APS105 Computer Fundamentals", "Drop deadline: March 9"])
    upload = await api.upload("syllabus.pdf", pdf, "application/pdf")
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["source_refs"][0]["status"] == "done"
    (task,) = by_type(session, "task")
    await api.call(
        "POST", f"/imports/{session['id']}/items:decide",
        json={"decision": "reject", "types": ["assessment", "category", "meeting", "event"]},
    )  # fmt: skip
    done = await api.commit(session["id"])
    assert (done["created"], done["failed"]) == (1, 0)
    created = next(i for i in done["session"]["items"] if i["id"] == task["id"])
    got = await api.call("GET", f"/tasks/{created['result']['created_id']}")
    assert (got["title"], got["due_date"], got["course_id"]) == (
        "Drop deadline", "2026-03-09", course["id"]
    )  # fmt: skip


async def test_meeting_outside_its_term_fails_instead_of_landing_in_week_one(
    app: FastAPI, api: Api
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        created = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(created, dict)
        session_id = created["id"]
        await registry.invoke(
            ctx,
            "imports.item.add_many",
            {"session_id": session_id, "items": [
                {"key": "c", "type": "course", "data": {"title": "Linear Algebra",
                                                          "code": "MAT188H1"}},
                # A fall meeting in a winter term.
                {"type": "meeting", "data": {"course_ref": "item:c", "weekday": 1,
                                              "start_time": "09:00", "end_time": "10:00",
                                              "first_date": "2026-09-08",
                                              "last_date": "2026-12-07"}},
            ]},
            "agent",
        )  # fmt: skip
        await ctx.commit()
    # The review flags it before the commit; the commit still refuses it.
    session = await api.call("GET", f"/imports/{session_id}")
    meeting = by_type(session, "meeting")[0]
    assert [i["code"] for i in meeting["issues"]] == ["import.outside_term"]
    done = await api.commit(session_id)
    assert (done["created"], done["failed"]) == (1, 1)
    failed = next(i for i in done["session"]["items"] if i["type"] == "meeting")
    assert failed["result"]["error_code"] == "import.outside_term"


FALL = {"name": "Fall 2026", "start_date": "2026-09-07", "end_date": "2026-12-31", "breaks": []}


async def test_a_course_item_takes_its_meetings_to_its_own_term(app: FastAPI, api: Api):
    # One session for a file covering two terms: the course item's `term_ids` decide where it
    # goes, and its meetings are checked against that term, as the commit places them.
    program_id = await api.program()
    winter = await api.term(program_id)
    fall = (await api.call("POST", f"/programs/{program_id}/terms", json=FALL))["term"]["id"]
    me = await api.call("GET", "/account/me")

    async def agent(name: str, args: dict[str, Any]) -> dict[str, Any]:
        async with system_ctx(app.state, me["id"]) as ctx:
            ctx.actor = "agent"
            out = await registry.invoke(ctx, name, args, "agent")
            await ctx.commit()
        return out.model_dump(mode="json") if isinstance(out, BaseModel) else out

    session = await agent(
        "imports.session.create",
        {"program_id": program_id, "source_kind": "agent",
         "target": {"kind": "term", "term_id": winter}},
    )  # fmt: skip
    session_id = session["id"]
    added = await agent(
        "imports.item.add_many",
        {"session_id": session_id, "items": [
            {"key": "w", "type": "course", "data": {"title": "Calculus", "code": "MAT194H1"}},
            {"type": "meeting", "data": {"course_ref": "item:w", "weekday": 2,
                                          "start_time": "09:00", "end_time": "10:00",
                                          "first_date": "2026-01-06", "last_date": "2026-04-07"}},
            {"key": "f", "type": "course", "data": {"title": "Linear Algebra",
                                                      "code": "MAT188H1"}},
            {"type": "meeting", "data": {"course_ref": "item:f", "weekday": 1,
                                          "start_time": "09:00", "end_time": "10:00",
                                          "first_date": "2026-09-14", "last_date": "2026-12-07"}},
            # A full-year course's fall meeting goes to fall, though the target is winter.
            {"key": "y", "type": "course", "data": {"title": "Analysis", "code": "MAT157Y1",
                                                      "term_ids": [fall, winter]}},
            {"type": "meeting", "data": {"course_ref": "item:y", "weekday": 3,
                                          "start_time": "11:00", "end_time": "12:00",
                                          "first_date": "2026-09-16", "last_date": "2026-12-02"}},
        ]},
    )  # fmt: skip
    assert added["summary"]["issues"] == {"import.outside_term": 1}
    fall_course = next(i for i in added["items"] if i["data"].get("code") == "MAT188H1")

    moved = await agent(
        "imports.item.update",
        {"session_id": session_id, "item_id": fall_course["id"], "data": {"term_ids": [fall]}},
    )
    assert moved["summary"]["issues"] == {}

    # The confirmation card says what the commit writes, by name and count, without ids.
    # Items still to decide are counted, since the commit leaves them out.
    year_meeting = next(i for i in added["items"] if i["data"].get("first_date") == "2026-09-16")
    await agent(
        "imports.item.update",
        {"session_id": session_id, "item_id": year_meeting["id"], "decision": "pending"},
    )
    async with system_ctx(app.state, me["id"]) as ctx:
        preview = await ctx.run(service.commit_preview, session_id)
    assert preview == {
        "target": "Winter 2026",
        "changes": [
            {"field": "import_course", "after": ["MAT194H1", "MAT188H1", "MAT157Y1"], "count": 3},
            {"field": "import_meeting", "after": 2},
            {"field": "import_pending", "after": 1},
        ],
    }
    await agent(
        "imports.item.update",
        {"session_id": session_id, "item_id": year_meeting["id"], "decision": "accept"},
    )

    done = await api.commit(session_id)
    assert (done["created"], done["failed"]) == (6, 0)
    courses = await api.call("GET", f"/programs/{program_id}/courses")
    terms = {c["code"]: sorted(c["term_ids"]) for c in courses["items"]}
    assert terms == {"MAT194H1": [winter], "MAT188H1": [fall], "MAT157Y1": sorted([fall, winter])}


@pytest.mark.parametrize("tool", ["imports.item.decide_many", "imports.item.update"])
async def test_rejecting_a_course_rejects_what_belongs_to_it(app: FastAPI, api: Api, tool: str):
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    course = by_type(session, "course")[0]
    own = [
        i["id"] for i in session["items"] if i["data"].get("course_ref") == f"item:{course['id']}"
    ]
    assert own
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        args: dict[str, Any] = {"session_id": session["id"], "decision": "reject"}
        if tool == "imports.item.update":
            args["item_id"] = course["id"]
        else:
            args["item_ids"] = [course["id"]]
        out = await registry.invoke(ctx, tool, args, "agent")
        await ctx.commit()
    if tool == "imports.item.decide_many":
        assert isinstance(out, dict)
        assert out["changed"] == 1 + len(own)
    after = await api.call("GET", f"/imports/{session['id']}")
    rejected = {i["id"] for i in after["items"] if i["decision"] == "reject"}
    assert rejected == {course["id"], *own}


async def test_agent_cannot_start_the_term_wizard(app: FastAPI, api: Api):
    program_id = await api.program()
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        with pytest.raises(AppError) as err:
            await registry.invoke(
                ctx,
                "imports.session.create",
                {"program_id": program_id, "source_kind": "agent",
                 "target": {"kind": "term_wizard", "start_date": "2026-01-05",
                            "end_date": "2026-04-24"}},
                "agent",
            )  # fmt: skip
    assert err.value.code == "common.validation"


async def test_the_assistant_reads_an_import_a_part_at_a_time(app: FastAPI, api: Api):
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    meeting = by_type(session, "meeting")[0]
    me = await api.call("GET", "/account/me")

    async def agent(name: str, args: dict[str, Any]) -> dict[str, Any]:
        async with system_ctx(app.state, me["id"]) as ctx:
            ctx.actor = "agent"
            out = await registry.invoke(ctx, name, args, "agent")
            await ctx.commit()
        return out.model_dump(mode="json") if isinstance(out, BaseModel) else out

    # By default: the summary and a page of items without evidence or confidence.
    page = await agent("imports.session.get", {"session_id": session["id"], "limit": 3})
    assert page["summary"]["counts"] == {"course": 2, "meeting": 4, "event": 2}
    assert len(page["items"]) == 3
    assert page["next_cursor"] == "3"
    # `result` is null until the commit, and list items leave out null fields.
    assert set(page["items"][0]) == {"id", "type", "data", "decision", "issues"}
    rest = await agent("imports.session.get", {"session_id": session["id"], "cursor": "3"})
    assert len(rest["items"]) == 5
    assert rest["next_cursor"] is None

    one = await agent(
        "imports.session.get",
        {"session_id": session["id"], "item_ids": [meeting["id"]], "fields": ["decision"]},
    )
    assert one["items"] == [{"id": meeting["id"], "decision": "accept"}]
    courses = await agent("imports.session.get", {"session_id": session["id"], "types": ["course"]})
    assert {i["type"] for i in courses["items"]} == {"course"}

    # A change gives back the changed item only; a bulk decision none.
    changed = await agent(
        "imports.item.update",
        {"session_id": session["id"], "item_id": meeting["id"], "data": {"location": "BA 1"}},
    )
    assert [i["id"] for i in changed["items"]] == [meeting["id"]]
    assert changed["items"][0]["data"]["location"] == "BA 1"
    bulk = await agent(
        "imports.item.decide_many",
        {"session_id": session["id"], "decision": "reject", "types": ["event"]},
    )
    assert bulk["changed"] == 2
    assert set(bulk["session"]) == {"id", "summary"}

    # The session itself comes without bookkeeping, and items without their source refs.
    assert set(page) == {"id", "status", "error_code", "source_refs", "summary", "items",
                         "next_cursor"}  # fmt: skip
    assert all("source_ref" not in i["data"] for i in page["items"] + rest["items"])

    # The app still gets the whole session.
    full = await api.call("GET", f"/imports/{session['id']}")
    assert len(full["items"]) == 8
    assert "evidence" in full["items"][0]


async def test_http_with_a_token_gets_the_whole_session(app: FastAPI, api: Api):
    # Trimmed results are for assistant and MCP tool calls, not for HTTP callers using a token.
    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    body = {"name": "Script", "scopes": ["write"]}
    token = (await api.call("POST", "/account/tokens", json=body))["token"]
    auth = {"Authorization": f"Bearer {token}"}
    async with AsyncClient(transport=ASGITransport(app), base_url="https://test") as other:
        got = await other.get(f"/imports/{session['id']}", headers=auth)
        assert got.status_code == 200, got.text
        assert len(got.json()["items"]) == len(session["items"])
        item = session["items"][0]
        patched = await other.patch(
            f"/imports/{session['id']}/items/{item['id']}", json={"decision": "reject"},
            headers=auth,
        )  # fmt: skip
        assert patched.status_code == 200, patched.text
        assert len(patched.json()["items"]) == len(session["items"])


def test_agent_output_paths_reach_into_lists():
    from semestra.core.agent_output import _keep_paths  # pyright: ignore[reportPrivateUsage]

    dumped = {
        "failed": 1,
        "session": {
            "id": "s",
            "items": [{"id": "i", "type": "course", "evidence": "long", "position": 3}],
        },
    }
    kept = _keep_paths(dumped, ("failed", "session.id", "session.items.id", "session.items.type"))
    assert kept == {"failed": 1, "session": {"id": "s", "items": [{"id": "i", "type": "course"}]}}


async def test_assistant_cards_count_what_a_decision_changes(app: FastAPI, api: Api):
    # The cards of decide_many and item.update (M12 §3.5): the same selection the write makes,
    # counted per type, and an item's fields before → after, refs by name.
    from semestra.modules.agent.display import make_preview

    program_id = await api.program()
    term_id = await api.term(program_id)
    upload = await api.upload("acorn.ics", ACORN, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    course = by_type(session, "course")[0]
    own = [i for i in session["items"] if i["data"].get("course_ref") == f"item:{course['id']}"]
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        args = {"session_id": session["id"], "decision": "reject", "item_ids": [course["id"]]}
        card = await make_preview(ctx, registry.get("imports.item.decide_many"), args)
        meeting = own[0]
        edit = await make_preview(
            ctx,
            registry.get("imports.item.update"),
            {"session_id": session["id"], "item_id": meeting["id"],
             "data": {"location": "BA1130"}},
        )  # fmt: skip
    assert card["changes"] == [
        {"field": "decision", "after": "reject"},
        {"field": "import_course", "after": [course["data"]["code"]], "count": 1},
        *(
            {"field": f"import_{t}", "after": sum(1 for i in own if i["type"] == t)}
            for t in dict.fromkeys(i["type"] for i in own)
        ),
    ]
    assert card["target"] == "acorn.ics"
    assert edit["changes"] == [
        {"field": "location", "before": meeting["data"].get("location"), "after": "BA1130"}
    ]


async def test_a_deadline_with_a_long_title_is_found_when_read_again(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Its ref is cut where the to-do keeps it; the lookup uses the same cut."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))
    title = "Lab report on " + "very long measurements " * 8

    async def read(date: str) -> dict[str, Any]:
        fake_ai.append({"important_dates": [
            {"title": ev(title[:200]), "kind": ev("deadline"), "date": ev(date)},
        ]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="text",
            target={"kind": "course", "course_id": course["id"]},
            text="...", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    first = await read("2026-02-06")
    await api.commit(first["id"])
    again = await read("2026-02-13")
    assert again["status"] == "ready"
    (patch,) = by_type(again, "task_patch")
    assert patch["data"]["changes"]["due_date"]["new"] == "2026-02-13"


async def test_reading_again_keeps_where_a_change_was_read_and_what_was_proposed(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """The update keeps the reading's source, how sure it is, and whether it was proposed: a
    deadline the gradebook already has stays unticked, as on the first reading (M08 §3.4)."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))

    async def read(date: str) -> dict[str, Any]:
        fake_ai.append({"important_dates": [{
            "title": ev("Midterm"), "kind": ev("deadline"),
            "date": {**ev(date, page=2, quote=f"Midterm on {date}"), "confidence": 0.4},
        }]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="text",
            target={"kind": "course", "course_id": course["id"]},
            text="...", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    await api.commit((await read("2026-02-06"))["id"])
    await api.call("POST", f"/courses/{course['id']}/assessments", json={"title": "Midterm"})
    again = await read("2026-02-13")
    (patch,) = by_type(again, "task_patch")
    assert patch["decision"] == "reject"
    assert patch["evidence"]["due_date"]["quote"] == "Midterm on 2026-02-13"
    assert patch["confidence"]["due_date"] == "low"


async def test_a_moved_deadline_a_repeating_to_do_cannot_take_fails_alone(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """A to-do the user made repeat can't be due past the repeat's end (M05 §3.4): that patch
    fails on its own, with the reason, and the rest of the import is written."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))

    async def read(*dates: tuple[str, str]) -> dict[str, Any]:
        fake_ai.append({"important_dates": [
            {"title": ev(title), "kind": ev("deadline"), "date": ev(date)}
            for title, date in dates
        ]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="text",
            target={"kind": "course", "course_id": course["id"]},
            text="...", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    await api.commit((await read(("Reading", "2026-02-06"), ("Lab", "2026-02-06")))["id"])
    tasks = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    by_title = {t["title"]: t for t in tasks}
    weekly = {"frequency": "weekly", "until": "2026-02-10"}
    await api.call("PATCH", f"/tasks/{by_title['Reading']['id']}", json={"repeat": weekly})
    again = await read(("Reading", "2026-02-13"), ("Lab", "2026-02-13"))
    await api.commit(again["id"])
    done = await api.call("GET", f"/imports/{again['id']}")
    results = {i["data"]["label"]: i["result"] for i in by_type(done, "task_patch")}
    assert results["Reading"]["error_code"] == "tasks.repeat_ends_before_due"
    assert results["Lab"]["error_code"] is None
    tasks = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    assert {t["title"]: t["due_date"] for t in tasks} == {
        "Reading": "2026-02-06",
        "Lab": "2026-02-13",
    }


async def test_days_pasted_text_writes_relative_to_now_are_worked_out_here(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """ "This Friday" is worked out from the Program's today (Thursday 2026-01-15), as an
    announcement's days are, not taken from the model's arithmetic."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))
    fake_ai.append({"important_dates": [
        {"title": ev("Lab 2 report"), "kind": ev("deadline"),
         "date_text": ev("this Friday"), "date": ev("2026-01-23")},
    ]})  # fmt: skip
    session = await api.create(
        program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
        text="Lab 2 report is due this Friday.", source_meta={"only": "dates"},
    )  # fmt: skip
    await run_jobs()
    (task,) = by_type(await api.call("GET", f"/imports/{session['id']}"), "task")
    assert task["data"]["due_date"] == "2026-01-16"


async def test_pasted_text_is_listed_by_its_start_on_one_line(
    api: Api, fake_ai: list[dict[str, Any]]
):
    """An unfinished import of pasted text says how the text starts, so its place in the to-do
    list can show which text it is (the whole text stays on the server)."""
    program_id = await api.program()
    await api.term(program_id)
    await api.create(
        program_id, source_kind="text", target={"kind": "term"},
        text="Lab 2\n  due Friday " + "x" * 300, source_meta={"only": "dates"},
    )  # fmt: skip
    (listed,) = (await api.call("GET", f"/programs/{program_id}/imports?unfinished=true"))["items"]
    assert listed["excerpt"].startswith("Lab 2 due Friday x")
    assert listed["excerpt"].endswith("…")
    assert len(listed["excerpt"]) == 201


async def test_pasted_text_dates_become_tasks(api: Api, fake_ai: list[dict[str, Any]], run_jobs):
    """Text pasted into a new to-do (`paste`, M05 §5.1): everything dated is a to-do of the
    term's course the text names, due when it happens, in the list it was pasted in; a class
    cancelled is left out, and one that is an assessment already comes unchecked."""
    program_id = await api.program()
    fall = await api.call(
        "POST", f"/programs/{program_id}/terms",
        json={"name": "Fall 2025", "start_date": "2025-09-02", "end_date": "2025-12-05"},
    )  # fmt: skip
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    other = await api.course(program_id, term_id, code="MAT188H1", title="Linear Algebra")
    # Taken before: a text about this term never means it.
    await api.course(
        program_id, fall["term"]["id"], code="CHE112H1", title="Physical Chemistry"
    )  # fmt: skip
    await api.call("POST", f"/courses/{course['id']}/assessments", json={"title": "Lab 1"})
    pasted_in = await api.call(
        "POST", f"/programs/{program_id}/task-lists", json={"name": "This week"}
    )
    fake_ai.append(ANNOUNCEMENT)
    # Without a term: the Program's current one.
    session = await api.create(
        program_id, source_kind="paste", target={"kind": "term"}, text="Hi all, ...",
        source_meta={"pasted": {"list_id": pasted_in["id"]}},
    )  # fmt: skip
    assert session["target"]["term_id"] == term_id
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assert session["status"] == "ready"
    assert {i["type"] for i in session["items"]} == {"task"}
    lab2, lab1, pset, midterm, review, fair = by_type(session, "task")
    ref = f"course:{course['id']}"
    assert lab2["data"] | {"source_ref": None} == {
        "course_ref": ref, "title": "Lab 2 report", "due_date": "2026-02-06",
        "due_time": "23:59:00", "priority": "none", "source_ref": None,
    }  # fmt: skip
    assert lab2["decision"] == "accept"
    assert (lab1["data"]["due_date"], lab1["decision"]) == ("2026-01-23", "reject")
    assert pset["data"]["course_ref"] == f"course:{other['id']}"
    assert midterm["data"]["course_ref"] == ref  # named by its title
    assert (midterm["data"]["due_date"], midterm["data"]["due_time"]) == ("2026-03-03", "18:00:00")
    assert midterm["data"]["location"] == "EX100"  # the to-do's place
    assert "course_ref" not in review["data"]  # last term's course is no candidate
    assert "course_ref" not in fair["data"]

    done = await api.commit(session["id"])
    assert (done["created"], done["failed"]) == (5, 0)
    tasks = await api.call("GET", f"/programs/{program_id}/tasks")
    assert {t["title"]: t["list_id"] for t in tasks["items"]} == {
        title: pasted_in["id"]
        for title in ("Lab 2 report", "Problem set 4", "Midterm", "Review session", "Career fair")
    }
    lab = next(t for t in tasks["items"] if t["title"] == "Lab 2 report")
    assert lab["course_id"] == course["id"]
    # Added like one the user typed: no source, so the to-do names none.
    assert {(t["source_kind"], t["source_ref"]) for t in tasks["items"]} == {("manual", None)}
    assert next(t for t in tasks["items"] if t["title"] == "Midterm")["location"] == "EX100"
    events = await api.call(
        "GET", f"/programs/{program_id}/events", params={"start": "2026-01-01", "end": "2026-04-01"}
    )
    assert events["items"] == []


# An announcement read for its dates: deadlines, an exam, other dated events and a cancelled
# class, of the term's courses named by code or title, of a course taken before, or of none.
ANNOUNCEMENT = {
    "important_dates": [
        {"title": ev("Lab 2 report"), "course": ev("APS105"), "kind": ev("deadline"),
         "date": ev("2026-02-06"), "start_time": ev("23:59")},
        {"title": ev("Lab 1"), "course": ev("APS105"), "kind": ev("deadline"),
         "date_text": ev("Week 3, Friday")},
        {"title": ev("Problem set 4"), "course": ev("MAT188"), "kind": ev("deadline"),
         "date": ev("2026-02-10")},
        {"title": ev("Midterm"), "course": ev("Computer Fundamentals"), "kind": ev("exam"),
         "date": ev("2026-03-03"), "start_time": ev("18:00"), "end_time": ev("20:00"),
         "location": ev("EX100")},
        {"title": ev("Review session"), "course": ev("Physical Chemistry"),
         "kind": ev("other"), "date": ev("2026-02-12")},
        {"title": ev("Career fair"), "kind": ev("other"), "date": ev("2026-01-20")},
        {"title": ev("No lecture"), "course": ev("APS105"), "kind": ev("no_class"),
         "date": ev("2026-02-16")},
    ]
}  # fmt: skip


async def test_text_read_for_its_dates_elsewhere_keeps_the_syllabus_rules(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Only text pasted into a new to-do is read as to-dos. The same text read for its dates
    anywhere else (the assistant, the import dialog) follows the syllabus's rules: deadlines are
    to-dos, the exam and other dated items events, and the cancelled class cancels its meetings;
    it is never listed as a paste."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    await api.course(program_id, term_id, code="MAT188H1", title="Linear Algebra")
    fake_ai.append(ANNOUNCEMENT)
    session = await api.create(
        program_id, source_kind="text", target={"kind": "term"}, text="Hi all, ...",
        source_meta={"only": "dates"},
    )  # fmt: skip
    assert "pasted" not in session["source_meta"]
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    tasks = sorted(t["data"]["title"] for t in by_type(session, "task"))
    events = sorted(e["data"]["title"] for e in by_type(session, "event"))
    assert tasks == ["Lab 1", "Lab 2 report", "Problem set 4"]
    assert events == ["Career fair", "Midterm", "No lecture", "Review session"]
    (midterm,) = [e for e in by_type(session, "event") if e["data"]["title"] == "Midterm"]
    assert (midterm["data"]["kind"], midterm["data"]["location"]) == ("exam", "EX100")
    assert course["id"] in midterm["data"]["course_ref"]


async def test_text_pasted_again_makes_new_to_dos(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """A to-do pasted again under the same name is another one ("Quiz" every week): the to-dos
    an earlier paste made, done or not, stay as they are."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))

    async def paste(day: str) -> dict[str, Any]:
        fake_ai.append({"important_dates": [
            {"title": ev("Quiz"), "kind": ev("deadline"), "date": ev(day)},
        ]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="paste", target={"kind": "course", "course_id": course["id"]},
            text=f"Quiz on {day}", source_meta={"pasted": {}},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    await api.commit((await paste("2026-02-03"))["id"])
    (first,) = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    await api.call("POST", f"/tasks/{first['id']}:complete", json={})
    again = await paste("2026-02-17")
    assert [i["type"] for i in again["items"]] == ["task"]
    await api.commit(again["id"])
    tasks = (await api.call("GET", f"/programs/{program_id}/tasks?completed=include"))["items"]
    assert sorted((t["due_date"], t["completed_at"] is not None) for t in tasks) == [
        ("2026-02-03", True),
        ("2026-02-17", False),
    ]
    # The same text again: a third, as the user asked for it.
    assert [i["type"] for i in (await paste("2026-02-17"))["items"]] == ["task"]


async def test_only_the_app_pastes_text_into_a_new_to_do(app: FastAPI, api: Api):
    """Pasted text (`paste`) is the app's to-do list's own: with its text, into a list of the
    Program, and never from an assistant or MCP client; where it was pasted goes with no other
    kind of import."""
    program_id = await api.program()
    await api.term(program_id)
    other = await api.program()
    elsewhere = await api.call("POST", f"/programs/{other}/task-lists", json={"name": "Elsewhere"})
    body = {"source_kind": "paste", "target": {"kind": "term"}, "text": "Quiz Friday"}
    for wrong, code in (
        ({**body, "text": "  "}, "missing"),
        ({**body, "source_meta": {"only": "course_info"}}, "paste"),
        ({**body, "source_kind": "text", "source_meta": {"pasted": {}}}, "paste_only"),
    ):
        err = await api.create(program_id, 422, **wrong)
        assert err["error"]["params"]["errors"][0]["code"] == code
    meta = {"pasted": {"list_id": elsewhere["id"]}}
    err = await api.create(program_id, 404, **body, source_meta=meta)
    assert err["error"]["code"] == "common.not_found"

    token = (
        await api.call("POST", "/account/tokens", json={"name": "Claude", "scopes": ["write"]})
    )["token"]
    async with AsyncClient(
        transport=ASGITransport(app),
        base_url="http://testserver",
        headers={"Authorization": f"Bearer {token}"},
    ) as mcp:
        r = await mcp.post(f"/programs/{program_id}/imports", json=body)
    assert r.status_code == 422, r.text
    assert r.json()["error"]["params"]["errors"][0]["code"] == "app_only"


async def test_text_pasted_into_a_list_deleted_since_goes_to_unsorted(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """A list deleted while its pasted text waits for review: its to-dos are added without a
    list, as the list's own to-dos it keeps are."""
    program_id = await api.program()
    await api.term(program_id)
    week = await api.call("POST", f"/programs/{program_id}/task-lists", json={"name": "Week"})
    fake_ai.append({"important_dates": [
        {"title": ev("Quiz"), "kind": ev("deadline"), "date": ev("2026-02-03")},
    ]})  # fmt: skip
    session = await api.create(
        program_id, source_kind="paste", target={"kind": "term"}, text="Quiz Feb 3",
        source_meta={"pasted": {"list_id": week["id"]}},
    )  # fmt: skip
    await run_jobs()
    await api.call("DELETE", f"/task-lists/{week['id']}")
    done = await api.commit(session["id"])
    assert (done["created"], done["failed"]) == (1, 0)
    (task,) = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    assert task["list_id"] is None


async def test_text_whose_dates_are_all_in_already_is_up_to_date(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Read fine, but everything it says was imported before and is unchanged: nothing new,
    not a text that could not be read."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))
    read = {"important_dates": [
        {"title": ev("Lab 2 report"), "kind": ev("deadline"), "date": ev("2026-02-06")},
    ]}  # fmt: skip
    statuses = []
    for _ in range(2):
        fake_ai.append(read)
        session = await api.create(
            program_id, source_kind="text", target={"kind": "course", "course_id": course["id"]},
            text="Lab 2 report is due Feb 6.", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        session = await api.call("GET", f"/imports/{session['id']}")
        statuses.append(session["status"])
        if session["status"] == "ready":
            await api.commit(session["id"])
    assert statuses == ["ready", "up_to_date"]


async def test_a_date_pasted_after_the_syllabus_updates_the_event_read_from_it(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Events read from a syllabus, pasted text or a timetable image are one source: the
    midterm a pasted announcement moves is the syllabus's midterm, not a second one, though
    text pasted into the to-do list is otherwise read as to-dos (its length is kept)."""
    from semestra.modules.files.tests.conftest import make_pdf

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    fake_ai.append({"important_dates": [
        {"title": ev("Midterm"), "kind": ev("exam"), "date": ev("2026-03-03"),
         "start_time": ev("18:00"), "end_time": ev("20:00"), "location": ev("EX100")},
    ]})  # fmt: skip
    upload = await api.upload("syllabus.pdf", make_pdf(["Midterm: March 3"]), "application/pdf")
    first = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    first = await api.call("GET", f"/imports/{first['id']}")
    assert [e["data"]["title"] for e in by_type(first, "event")] == ["Midterm"]
    done = await api.commit(first["id"])
    assert done["failed"] == 0

    fake_ai.append({"important_dates": [
        {"title": ev("Midterm"), "kind": ev("exam"), "date": ev("2026-03-05"),
         "start_time": ev("19:00"), "location": ev("EX200")},
    ]})  # fmt: skip
    again = await api.create(
        program_id, source_kind="paste", target={"kind": "course", "course_id": course["id"]},
        text="Midterm moved to March 5", source_meta={"pasted": {}},
    )  # fmt: skip
    await run_jobs()
    again = await api.call("GET", f"/imports/{again['id']}")
    assert (by_type(again, "event"), by_type(again, "task")) == ([], [])
    (moved,) = by_type(again, "event_patch")
    assert moved["data"]["changes"] == {
        "date": {"old": "2026-03-03", "new": "2026-03-05", "apply": True},
        "start_time": {"old": "18:00:00", "new": "19:00:00", "apply": True},
        "end_time": {"old": "20:00:00", "new": "21:00:00", "apply": True},
        "location": {"old": "EX100", "new": "EX200", "apply": True},
    }  # fmt: skip

    # Only the room changed: still an update of that event, not "nothing new".
    fake_ai.append({"important_dates": [
        {"title": ev("Midterm"), "kind": ev("exam"), "date": ev("2026-03-03"),
         "start_time": ev("18:00"), "location": ev("EX300")},
    ]})  # fmt: skip
    room = await api.create(
        program_id, source_kind="paste", target={"kind": "course", "course_id": course["id"]},
        text="Midterm room is now EX300", source_meta={"pasted": {}},
    )  # fmt: skip
    await run_jobs()
    room = await api.call("GET", f"/imports/{room['id']}")
    (moved,) = by_type(room, "event_patch")
    assert moved["data"]["changes"] == {"location": {"old": "EX100", "new": "EX300", "apply": True}}


async def test_course_items_say_how_many_terms_and_a_patch_saves_it_with_the_terms(
    app: FastAPI, api: Api
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    existing = await api.course(program_id, term_id, code="APS105H1", title="APS 105")
    fall = await api.call("POST", f"/programs/{program_id}/terms", json={
        "name": "Fall 2026", "start_date": "2026-09-08", "end_date": "2026-12-18"})  # fmt: skip
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        created = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(created, dict)
        session_id = created["id"]
        await registry.invoke(
            ctx,
            "imports.item.add_many",
            {"session_id": session_id, "items": [
                {"type": "course", "data": {"title": "Calculus", "code": "MAT137Y1"}},
                {"type": "course", "data": {"title": "Seminar", "code": "SEM100H1",
                 "term_ids": [term_id, fall["term"]["id"]]}},
                {"type": "course_patch", "data": {"course_id": existing["id"], "changes": {
                    "planned_terms": {"old": 1, "new": 2}}}},
            ]},
            "agent",
        )  # fmt: skip
        await ctx.commit()
    session = await api.call("GET", f"/imports/{session_id}")
    # Left out by the source, the code decides: shown in the review before the commit.
    # ...and never says fewer terms than the course is linked to.
    assert [c["data"]["planned_terms"] for c in by_type(session, "course")] == [2, 2]
    done = await api.commit(session_id)
    assert done["failed"] == 0
    patched = await api.call("GET", f"/courses/{existing['id']}")
    assert (patched["term_ids"], patched["planned_terms"]) == ([term_id], 2)


async def test_one_failing_item_of_a_batch_fails_alone(api: Api):
    """Events are written in one call; when it fails, each is written on its own and only the
    failing one keeps an error (M08 §5)."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    data = ics(
        *(
            vevent(uid=f":d{k}", summary=f":Deadline {k}", dtstart=f";VALUE=DATE:2026020{k}")
            for k in (2, 3, 4)
        )
    )
    upload = await api.upload("dates.ics", data, "text/calendar")
    session = await api.create(
        program_id, source_kind="ics", target={"kind": "term", "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    broken = by_type(session, "event")[1]
    await api.call(
        "PATCH", f"/imports/{session['id']}/items/{broken['id']}", json={"data": {"date": None}}
    )
    done = await api.commit(session["id"])
    assert (done["created"], done["failed"]) == (2, 1)
    failed = next(i for i in done["session"]["items"] if i["id"] == broken["id"])
    assert failed["result"]["error_code"] == "import.date_unresolved"
    events = await api.call(
        "GET", f"/programs/{program_id}/events", params={"start": "2026-02-01", "end": "2026-03-01"}
    )
    assert sorted(e["title"] for e in events["items"]) == ["Deadline 2", "Deadline 4"]


async def test_a_failing_item_does_not_take_the_category_its_batch_made(app: FastAPI, api: Api):
    """Assessments of a new course share a category the commit makes (`key:quiz`). When one
    of them fails, the batch is taken back and the rest are written one by one: they make the
    category again rather than use the one taken back (M08 §5)."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        created = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(created, dict)
        session_id = created["id"]
        quizzes = [
            {"type": "assessment", "data": {"course_ref": "item:c", "title": f"Quiz {k}",
                                             "weight": 10, "category_ref": "key:quiz"}}
            for k in range(3)
        ]  # fmt: skip
        # Points without what they are out of: refused when written.
        quizzes[1]["data"]["points_earned"] = 5
        await registry.invoke(
            ctx,
            "imports.item.add_many",
            {"session_id": session_id, "items": [
                {"key": "c", "type": "course", "data": {"title": "Linear Algebra",
                                                          "code": "MAT188H1"}},
                *quizzes,
            ]},
            "agent",
        )  # fmt: skip
        await ctx.commit()

    done = await api.commit(session_id)
    errors = sorted(
        (i["data"]["title"], (i["result"] or {}).get("error_code"))
        for i in done["session"]["items"]
        if i["type"] == "assessment"
    )
    assert errors == [
        ("Quiz 0", None),
        ("Quiz 1", "grading.points_invalid"),
        ("Quiz 2", None),
    ]
    assert (done["created"], done["failed"]) == (3, 1)


async def test_a_course_ref_names_a_course_of_the_import_program(app: FastAPI, api: Api):
    # The review checks an item against its Program's courses and terms, and the commit writes it
    # there: a course of another Program is refused when added or edited.
    program_id = await api.program()
    term_id = await api.term(program_id)
    mine = await api.course(program_id, term_id)
    other_program = await api.program()
    elsewhere = await api.course(other_program, await api.term(other_program), code="PHY131H1")
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        session = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(session, dict)

        def quiz(course: dict[str, Any]) -> dict[str, Any]:
            return {"type": "assessment",
                    "data": {"course_ref": f"course:{course['id']}", "title": "Quiz"}}  # fmt: skip

        with pytest.raises(AppError) as err:
            await registry.invoke(
                ctx,
                "imports.item.add_many",
                {"session_id": session["id"], "items": [quiz(mine), quiz(elsewhere)]},
                "agent",
            )
        assert err.value.code == "import.course_ref_missing"
        added = await registry.invoke(
            ctx, "imports.item.add_many", {"session_id": session["id"], "items": [quiz(mine)]},
            "agent",
        )  # fmt: skip
        await ctx.commit()
    assert isinstance(added, dict)
    item = added["items"][0]
    refused = await api.call(
        "PATCH",
        f"/imports/{session['id']}/items/{item['id']}",
        422,
        json={"data": {"course_ref": f"course:{elsewhere['id']}"}},
    )
    assert refused["error"]["code"] == "import.course_ref_missing"


async def test_a_deleted_course_is_an_item_problem_not_a_blocked_edit(app: FastAPI, api: Api):
    # The course an item points at is deleted while the import is open: the item shows the same
    # `import.course_ref_missing` problem as any unresolved ref, the user can still edit it
    # (pick another course) or reject it; only a ref outside the Program is refused.
    program_id = await api.program()
    term_id = await api.term(program_id)
    gone = await api.course(program_id, term_id)
    kept = await api.course(program_id, term_id, code="PHY131H1")
    other_program = await api.program()
    elsewhere = await api.course(other_program, await api.term(other_program), code="CHM135H1")
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        session = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(session, dict)
        added = await registry.invoke(
            ctx,
            "imports.item.add_many",
            {"session_id": session["id"], "items": [
                {"type": "assessment",
                 "data": {"course_ref": f"course:{gone['id']}", "title": "Quiz"}}]},
            "agent",
        )  # fmt: skip
        await ctx.commit()
    assert isinstance(added, dict)
    item = added["items"][0]
    await api.call("DELETE", f"/courses/{gone['id']}")
    path = f"/imports/{session['id']}/items/{item['id']}"
    renamed = await api.call("PATCH", path, json={"data": {"title": "Quiz 1"}})
    edited = next(i for i in renamed["items"] if i["id"] == item["id"])
    assert edited["data"]["title"] == "Quiz 1"
    assert "import.course_ref_missing" in [p["code"] for p in edited["issues"]]
    refused = await api.call(
        "PATCH", path, 422, json={"data": {"course_ref": f"course:{elsewhere['id']}"}}
    )
    assert refused["error"]["code"] == "import.course_ref_missing"
    fixed = await api.call("PATCH", path, json={"data": {"course_ref": f"course:{kept['id']}"}})
    repaired = next(i for i in fixed["items"] if i["id"] == item["id"])
    assert "import.course_ref_missing" not in [p["code"] for p in repaired["issues"]]


async def test_the_add_card_refuses_what_adding_refuses(app: FastAPI, api: Api):
    from semestra.modules.agent.display import make_preview

    program_id = await api.program()
    term_id = await api.term(program_id)
    other_program = await api.program()
    elsewhere = await api.course(other_program, await api.term(other_program), code="CHM135H1")
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        session = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent",
             "target": {"kind": "term", "term_id": term_id}},
            "agent",
        )  # fmt: skip
        assert isinstance(session, dict)
        for ref in (f"course:{elsewhere['id']}", "item:nope"):
            args = {"session_id": session["id"], "items": [
                {"type": "assessment", "data": {"course_ref": ref, "title": "Quiz"}}]}  # fmt: skip
            with pytest.raises(AppError) as err:
                await make_preview(ctx, registry.get("imports.item.add_many"), args)
            assert err.value.code == "import.course_ref_missing"


async def agent_import(
    app: FastAPI,
    api: Api,
    program_id: str,
    target: dict[str, Any],
    drafts: list[dict[str, Any]],
    *,
    agent: bool = True,
) -> str:
    """A session filled with `drafts`, by the agent (`imports.item.add_many`), or else as a
    module adds the items only it reads (updates, class changes: `service.add_items`); its id."""
    me = await api.call("GET", "/account/me")
    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        created = await registry.invoke(
            ctx,
            "imports.session.create",
            {"program_id": program_id, "source_kind": "agent", "target": target},
            "agent",
        )
        assert isinstance(created, dict)
        if agent:
            args = {"session_id": created["id"], "items": drafts}
            await registry.invoke(ctx, "imports.item.add_many", args, "agent")
        else:
            new = [NewItem.model_validate(d) for d in drafts]
            await ctx.run(
                lambda c: service.add_items(c, service.get_session_row(c, created["id"]), new)
            )
        await ctx.commit()
    return created["id"]


async def test_an_agent_neither_sees_nor_sets_a_drafts_app_only_field(app: FastAPI, api: Api):
    """`data` is a plain dict to the registry, so the import itself keeps `held` from agents:
    what one reads it can send back, and what the app stored stays."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    draft = {"type": "task", "data": {"title": "Read chapter 1", "held": {"weight": 1}}}
    target = {"kind": "term", "term_id": term_id}
    session_id = await agent_import(app, api, program_id, target, [draft], agent=False)
    me = await api.call("GET", "/account/me")

    async def edit(data: dict[str, Any]) -> None:
        args = {"session_id": session_id, "item_id": item["id"], "data": data}
        await registry.invoke(ctx, "imports.item.update", args, "agent")

    async with system_ctx(app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        read = await registry.invoke(
            ctx, "imports.session.get", {"session_id": session_id}, "agent"
        )
        assert isinstance(read, dict)
        [item] = read["items"]
        assert "held" not in item["data"]
        with pytest.raises(AppError) as refused:
            await edit({"held": {"weight": 2}})
        assert refused.value.params["errors"] == [
            {"loc": ["data", "held"], "code": "extra_forbidden"}
        ]
        await edit({**item["data"], "title": "Read chapter 2"})
        await ctx.commit()
    [stored] = (await api.call("GET", f"/imports/{session_id}"))["items"]
    assert (stored["data"]["title"], stored["data"]["held"]) == ("Read chapter 2", {"weight": 1})


async def committed(api: Api, session_id: str, drafts: list[dict[str, Any]]) -> dict[str, str]:
    """Commits the session; what each draft (by its `key`) wrote: the id it created or
    updated. Every item must be written."""
    done = await api.commit(session_id)
    items = (await api.call("GET", f"/imports/{session_id}"))["items"]
    assert done["failed"] == 0, items
    return {
        d["key"]: i["result"].get("created_id") or i["result"].get("updated_id")
        for d, i in zip(drafts, items, strict=True)
    }


async def test_every_draft_field_reaches_what_the_commit_writes(app: FastAPI, api: Api):
    """Each field of a new item's draft is written to its target, or the commit names it as one
    only the review reads (`committing._REVIEW`): a field added to a draft that the commit does
    not write (a to-do's place was once missed by the re-read) fails here. Not added by the
    agent: `held` is the app's own field, which an agent is not offered."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    existing = await api.course(program_id, term_id, code="ECE110H1", title="Electricity")
    made = await api.call(
        "POST", f"/courses/{existing['id']}/assessments", json={"title": "Quiz 1", "weight": 5}
    )
    drafts: list[dict[str, Any]] = [
        {"key": "c", "type": "course", "data": {
            "code": "MAT188H1", "title": "Linear Algebra", "alias": "LinAlg", "credits": 0.5,
            "instructors": [
                {"name": "Ada Lovelace", "email": "ada@example.edu", "role": "Lecturer"}],
            "description": "Vectors.", "website_url": "https://example.edu/mat188",
            "planned_terms": 1, "term_ids": [term_id], "existing_course_id": existing["id"]}},
        {"key": "cat", "type": "category", "data": {
            "course_ref": "item:c", "name": "Labs", "key": "labs", "weight_total": 30}},
        {"key": "a", "type": "assessment", "data": {
            "course_ref": "item:c", "title": "Lab 1", "category_ref": "item:cat", "weight": 30,
            "due_date": "2026-02-06", "due_time": "23:59:00", "due_text": "Week 5, Friday",
            "note": "Bring a kit.", "source_ref": "lab-1", "points_earned": 8,
            "points_possible": 10, "dropped": True, "held": {"notes": "x"}}},
        {"key": "bound", "type": "assessment", "data": {
            "course_ref": f"course:{existing['id']}", "title": "Quiz 1", "weight": 5,
            "source_ref": "quiz-1", "existing_assessment_id": made["id"]}},
        {"key": "m", "type": "meeting", "data": {
            "course_ref": "item:c", "term_ref": f"term:{term_id}", "section_code": "LEC0101",
            "type_code": "TUT", "weekday": 2, "start_time": "09:00:00", "end_time": "10:00:00",
            "recurrence": "biweekly", "start_week": 3, "end_week": 9, "weeks_text": "Weeks 3-9",
            "location": "BA 1130", "instructor": "Ada Lovelace", "source_ref": "lec-tue",
            "exceptions": ["2026-01-20"]}},
        {"key": "m2", "type": "meeting", "data": {
            "course_ref": "item:c", "section_code": "LEC0201", "weekday": 4,
            "start_time": "11:00:00", "end_time": "12:00:00", "first_date": "2026-01-15",
            "last_date": "2026-03-05", "source_ref": "lec-thu"}},
        {"key": "e", "type": "event", "data": {
            "course_ref": "item:c", "title": "Midterm", "date": "2026-02-26",
            "start_time": "18:00:00", "end_time": "20:00:00", "end_date": "2026-02-26",
            "type_code": "LEC", "kind": "exam", "date_text": "Week 8", "location": "EX100",
            "source_ref": "midterm"}},
        {"key": "e2", "type": "event", "data": {
            "term_ref": f"term:{term_id}", "title": "Study days", "date": "2026-04-10",
            "end_date": "2026-04-12", "all_day": True, "source_ref": "study"}},
        {"key": "t", "type": "task", "data": {
            "course_ref": "item:c", "title": "Read chapter 1", "due_date": "2026-01-16",
            "due_time": "17:00:00", "due_text": "Friday", "priority": "high",
            "notes": "Pages 1-30.", "location": "Library", "source_ref": "read-1",
            "held": {"weight": 1}}},
    ]  # fmt: skip
    session_id = await agent_import(
        app, api, program_id, {"kind": "term", "term_id": term_id}, drafts, agent=False
    )
    written = await committed(api, session_id, drafts)
    course_id = written["c"]

    course = await api.call("GET", f"/courses/{course_id}")
    book = await api.call("GET", f"/courses/{course_id}/gradebook")
    [labs] = [c for c in book["categories"] if c["id"] == written["cat"]]
    [lab] = [a for a in book["assessments"] if a["id"] == written["a"]]
    other_book = await api.call("GET", f"/courses/{existing['id']}/gradebook")
    [bound] = [a for a in other_book["assessments"] if a["id"] == written["bound"]]
    meetings = {m["id"]: m for m in await times(api, course_id)}
    tue, thu = meetings[written["m"]], meetings[written["m2"]]
    events = (await api.call("GET", f"/programs/{program_id}/events"))["items"]
    midterm = next(e for e in events if e["id"] == written["e"])
    study = next(e for e in events if e["id"] == written["e2"])
    task = await api.call("GET", f"/tasks/{written['t']}")

    # Draft field → (what the commit wrote, what the draft said), per type.
    seen: dict[str, dict[str, tuple[Any, Any]]] = {
        "course": {
            "code": (course["code"], "MAT188H1"),
            "title": (course["title"], "Linear Algebra"),
            "alias": (course["alias"], "LinAlg"),
            "credits": (course["credits"], 0.5),
            "instructors": (course["instructors"][0]["role"], "Lecturer"),
            "description": (course["description"], "Vectors."),
            "website_url": (course["website_url"], "https://example.edu/mat188"),
            "planned_terms": (course["planned_terms"], 1),
            "term_ids": (course["term_ids"], [term_id]),
        },
        "category": {
            "course_ref": (labs["course_id"], course_id),
            "name": (labs["name"], "Labs"),
            "key": (labs["key"], "labs"),
        },
        "assessment": {
            "course_ref": (lab["course_id"], course_id),
            "title": (lab["title"], "Lab 1"),
            "category_ref": (lab["category_id"], written["cat"]),
            "weight": (lab["weight"], 30),
            "due_date": (lab["due_date"], "2026-02-06"),
            "due_time": (lab["due_time"], "23:59:00"),
            "note": (lab["note"], "Bring a kit."),
            "source_ref": (lab["source_ref"], "lab-1"),
            "points_earned": (lab["points_earned"], 8),
            "points_possible": (lab["points_possible"], 10),
            "dropped": (lab["dropped"], True),
            "existing_assessment_id": ((bound["id"], bound["source_ref"]), (made["id"], "quiz-1")),
        },
        "meeting": {
            "course_ref": (tue["course_id"], course_id),
            "term_ref": (tue["term_id"], term_id),
            "section_code": (tue["section_code"], "LEC0101"),
            "type_code": (tue["type_code"], "TUT"),
            "weekday": (tue["weekday"], 2),
            "start_time": (tue["start_time"], "09:00:00"),
            "end_time": (tue["end_time"], "10:00:00"),
            "recurrence": (tue["recurrence"], "biweekly"),
            "start_week": (tue["start_week"], 3),
            "end_week": (tue["end_week"], 9),
            "location": (tue["location"], "BA 1130"),
            "instructor": (tue["instructor"], "Ada Lovelace"),
            "source_ref": (tue["source_ref"], "lec-tue"),
            "exceptions": ([x["original_date"] for x in tue["exceptions"]], ["2026-01-20"]),
            # Weeks 2 to 8 of the term, from the first and last class (reading week has none).
            "first_date": (thu["start_week"], 2),
            "last_date": (thu["end_week"], 8),
        },
        "event": {
            "course_ref": (midterm["course_id"], course_id),
            "title": (midterm["title"], "Midterm"),
            "date": (midterm["start_at"][:10], "2026-02-26"),
            "start_time": (midterm["start_at"][11:16], "23:00"),  # 18:00 in Toronto
            "end_time": (midterm["end_at"][11:16], "01:00"),
            "end_date": ((study["start_date"], study["end_date"]), ("2026-04-10", "2026-04-12")),
            "all_day": (study["all_day"], True),
            "term_ref": (study["term_id"], term_id),
            "type_code": (midterm["type_code"], "LEC"),
            "location": (midterm["location"], "EX100"),
            "source_ref": (midterm["source_ref"], "midterm"),
        },
        "task": {
            "course_ref": (task["course_id"], course_id),
            "title": (task["title"], "Read chapter 1"),
            "due_date": (task["due_date"], "2026-01-16"),
            "due_time": (task["due_time"], "17:00:00"),
            "priority": (task["priority"], "high"),
            "notes": (task["notes"], "Pages 1-30."),
            "location": (task["location"], "Library"),
            "source_ref": (task["source_ref"], "read-1"),
        },
    }

    # Updates of what that import wrote: each changes every field its type can change (the
    # schema's lists; a field added there without a value here fails at `NEW[...]`).
    tz = ZoneInfo((await api.call("GET", f"/programs/{program_id}"))["timezone"])
    new: dict[str, dict[str, Any]] = {
        "course_patch": {
            "code": "MAT189H1", "title": "Linear Algebra II", "credits": 1.0,
            "instructors": [{"name": "Grace Hopper"}], "description": "Matrices.",
            "website_url": "https://example.edu/mat189", "planned_terms": 2},
        "task_patch": {"title": "Read chapter 2", "due_date": "2026-01-23",
                       "due_time": "16:00:00", "location": "Lab"},
        "event_patch": {"title": "Midterm 1", "date": "2026-02-27", "start_time": "19:00:00",
                        "end_time": "21:00:00", "location": "EX200"},
        "assessment_patch": {"due_date": "2026-02-13", "due_time": "22:00:00"},
    }  # fmt: skip
    fields_of = {
        "course_patch": PatchField, "task_patch": TaskPatchField,
        "event_patch": EventPatchField, "assessment_patch": AssessmentPatchField,
    }  # fmt: skip
    now = {
        "course_patch": course, "task_patch": task, "assessment_patch": lab,
        "event_patch": patches.event_fields(midterm, tz),
    }  # fmt: skip

    def changes(type_: str) -> dict[str, dict[str, Any]]:
        return {f: {"old": now[type_][f], "new": new[type_][f]} for f in get_args(fields_of[type_])}

    updates: list[dict[str, Any]] = [
        {"key": "cp", "type": "course_patch", "data": {
            "course_id": course_id, "changes": changes("course_patch")}},
        {"key": "tp", "type": "task_patch", "data": {
            "task_id": written["t"], "label": "Read chapter 1", "changes": changes("task_patch")}},
        {"key": "ep", "type": "event_patch", "data": {
            "event_id": written["e"], "label": "Midterm", "changes": changes("event_patch")}},
        {"key": "ap", "type": "assessment_patch", "data": {
            "assessment_id": written["a"], "label": "Lab 1",
            "changes": changes("assessment_patch")}},
        # One class of the Tuesday time cancelled, and the one already cancelled moved instead.
        {"key": "cc", "type": "class_change", "data": {
            "meeting_id": written["m"], "label": "LEC0101 · Tue", "original_date": "2026-02-03",
            "cancelled": True}},
        {"key": "cc2", "type": "class_change", "data": {
            "meeting_id": written["m"], "label": "LEC0101 · Tue", "original_date": "2026-01-20",
            "new_date": "2026-01-21", "start_time": "13:00:00", "end_time": "14:00:00",
            "location": "MY150", "before": {"day": {"kind": "cancelled"}}}},
    ]  # fmt: skip
    session_id = await agent_import(
        app, api, program_id, {"kind": "course", "course_id": course_id}, updates, agent=False
    )
    updated = await committed(api, session_id, updates)
    course = await api.call("GET", f"/courses/{course_id}")
    course["instructors"] = [{"name": i["name"]} for i in course["instructors"]]
    task = await api.call("GET", f"/tasks/{written['t']}")
    [lab] = [
        a
        for a in (await api.call("GET", f"/courses/{course_id}/gradebook"))["assessments"]
        if a["id"] == written["a"]
    ]
    events = (await api.call("GET", f"/programs/{program_id}/events"))["items"]
    midterm = patches.event_fields(next(e for e in events if e["id"] == written["e"]), tz)
    after = {"course_patch": course, "task_patch": task, "assessment_patch": lab,
             "event_patch": midterm}  # fmt: skip
    for type_, values in new.items():
        id_field = {"course_patch": "course_id"}.get(type_, type_.replace("_patch", "_id"))
        update = next(u for u in updates if u["type"] == type_)
        seen[type_] = {
            id_field: (updated[update["key"]], update["data"][id_field]),
            "changes": ({f: after[type_][f] for f in values}, values),
        }
    [tue] = [m for m in await times(api, course_id) if m["id"] == written["m"]]
    days = {x["original_date"]: x for x in tue["exceptions"]}
    moved = days["2026-01-20"]
    seen["class_change"] = {
        "meeting_id": ((updated["cc"], updated["cc2"]), (tue["id"], tue["id"])),
        "original_date": (sorted(days), ["2026-01-20", "2026-02-03"]),
        "cancelled": (days["2026-02-03"]["kind"], "cancelled"),
        "new_date": (moved["new_date"], "2026-01-21"),
        "start_time": (moved["new_start_time"], "13:00:00"),
        "end_time": (moved["new_end_time"], "14:00:00"),
        "location": (moved["new_location"], "MY150"),
        # Written over the day as it was read (cancelled): a different reading fails the item.
        "before": (moved["kind"], "moved"),
    }  # fmt: skip

    assert set(seen) == set(DATA_MODELS)
    for type_, fields in seen.items():
        for name, (got, want) in fields.items():
            assert got == want, (type_, name)
        model = DATA_MODELS[type_]
        assert set(fields) | committing._REVIEW[type_] == set(model.model_fields), type_


async def test_reading_a_to_do_again_proposes_every_field_its_update_has(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Every field a `task_patch` has (the schema's list) is read again and written: a field
    added to to-dos and missed by the re-read (once its place) fails here. The reading names a
    to-do by its title, so a new title is a new to-do."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))

    async def read(date: str, at: str, room: str) -> dict[str, Any]:
        fake_ai.append({"important_dates": [
            {"title": ev("Lab report"), "kind": ev("deadline"), "date": ev(date),
             "start_time": ev(at), "location": ev(room)},
        ]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="text",
            target={"kind": "course", "course_id": course["id"]},
            text="...", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    await api.commit((await read("2026-02-06", "17:00", "BA 1130"))["id"])
    again = await read("2026-02-13", "18:00", "EX 100")
    (patch,) = by_type(again, "task_patch")
    assert set(patch["data"]["changes"]) == set(get_args(TaskPatchField)) - {"title"}
    await api.commit(again["id"])
    [task] = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    assert (task["due_date"], task["due_time"], task["location"]) == (
        "2026-02-13",
        "18:00:00",
        "EX 100",
    )


async def test_reading_an_event_again_proposes_every_field_its_update_has(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """Every field an `event_patch` has (the schema's list) is read again and written: reading it
    a third time the same way changes nothing. The reading names an event by its title, so a
    new title is a new event."""
    program_id = await api.program()
    course = await api.course(program_id, await api.term(program_id))

    async def read(date: str, start: str, end: str, room: str) -> dict[str, Any]:
        fake_ai.append({"important_dates": [
            {"title": ev("Midterm"), "kind": ev("exam"), "date": ev(date),
             "start_time": ev(start), "end_time": ev(end), "location": ev(room)},
        ]})  # fmt: skip
        session = await api.create(
            program_id, source_kind="text",
            target={"kind": "course", "course_id": course["id"]},
            text="...", source_meta={"only": "dates"},
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    await api.commit((await read("2026-02-26", "18:00", "20:00", "EX 100"))["id"])
    again = await read("2026-02-27", "19:00", "21:00", "EX 200")
    (patch,) = by_type(again, "event_patch")
    assert set(patch["data"]["changes"]) == set(get_args(EventPatchField)) - {"title"}
    assert (await api.commit(again["id"]))["failed"] == 0
    third = await read("2026-02-27", "19:00", "21:00", "EX 200")
    assert by_type(third, "event_patch") == by_type(third, "event") == []


async def test_a_syllabus_saying_how_long_the_course_runs_proposes_it(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    """A syllabus that says how many terms the course runs proposes it for the course; one that
    says nothing leaves the course's own length (the code alone never changes it), and a course
    already in more terms than the syllabus says keeps them."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    fall = await api.call("POST", f"/programs/{program_id}/terms", json={
        "name": "Fall 2026", "start_date": "2026-09-08", "end_date": "2026-12-18"})  # fmt: skip
    course = await api.course(program_id, term_id)
    both = await api.course(
        program_id, term_id, code="APS106H1", term_ids=[term_id, fall["term"]["id"]]
    )

    async def length(course_id: str, duration: str | None) -> Any:
        """What the syllabus would change the course's terms to: absent, or `{old, new}`."""
        said = {**SYLLABUS["course"], "duration": ev(duration)}
        fake_ai.append({**SYLLABUS, "course": said})
        session = await api.create(
            program_id, source_kind="text", target={"kind": "course", "course_id": course_id},
            text="APS105 ...", source_meta={"only": "course_info"},
        )  # fmt: skip
        await run_jobs()
        session = await api.call("GET", f"/imports/{session['id']}")
        patches = by_type(session, "course_patch")
        change = next((p["data"]["changes"].get("planned_terms") for p in patches), None)
        if change is not None:
            assert (await api.commit(session["id"]))["failed"] == 0
            return {"old": change["old"], "new": change["new"]}
        await api.call("POST", f"/imports/{session['id']}:discard")
        return None

    assert await length(course["id"], "two_terms") == {"old": 1, "new": 2}
    assert (await api.call("GET", f"/courses/{course['id']}"))["planned_terms"] == 2
    assert await length(course["id"], None) is None
    assert await length(course["id"], "one_term") == {"old": 2, "new": 1}
    assert await length(both["id"], "one_term") is None


async def test_items_saved_before_their_draft_had_a_model_still_read(app: FastAPI, api: Api):
    """A stored draft is read with its type's model now (M08 §10): one saved in an older shape
    (a class change's old values as a loose object, with keys the model no longer has and no
    `day`) still shows and commits."""
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    meeting: list[dict[str, Any]] = [
        {"key": "m", "type": "meeting", "data": {
            "course_ref": f"course:{course['id']}", "section_code": "LEC0101", "weekday": 2,
            "start_time": "09:00:00", "end_time": "10:00:00", "source_ref": "lec"}},
    ]  # fmt: skip
    target = {"kind": "course", "course_id": course["id"]}
    meeting_id = (await committed(api, await agent_import(app, api, program_id, target, meeting),
                                  meeting))["m"]  # fmt: skip
    change: list[dict[str, Any]] = [
        {"key": "cc", "type": "class_change", "data": {
            "meeting_id": meeting_id, "label": "LEC0101 · Tue", "original_date": "2026-01-13",
            "cancelled": True}},
    ]  # fmt: skip
    session_id = await agent_import(app, api, program_id, target, change, agent=False)
    old_shape = {
        "meeting_id": meeting_id, "label": "LEC0101 · Tue", "original_date": "2026-01-13",
        "cancelled": True,
        "before": {"start_time": "09:00", "end_time": "10:00", "location": None, "weekday": 2},
    }  # fmt: skip
    with direct_session(app) as db:
        [row] = db.query(ImportsItem).filter_by(session_id=session_id).all()
        row.data = old_shape
        db.commit()
    (item,) = (await api.call("GET", f"/imports/{session_id}"))["items"]
    assert item["data"]["before"] == {
        "start_time": "09:00:00", "end_time": "10:00:00", "location": None, "day": None
    }  # fmt: skip
    assert (await api.commit(session_id))["failed"] == 0
    [held] = [m for m in await times(api, course["id"]) if m["id"] == meeting_id]
    assert [(x["original_date"], x["kind"]) for x in held["exceptions"]] == [
        ("2026-01-13", "cancelled")
    ]


async def test_a_source_kind_the_read_mode_does_not_allow_names_the_mode(
    api: Api, monkeypatch: pytest.MonkeyPatch
):
    """The 422 for a kind a read mode does not take (`kinds`) carries the mode's own name as its
    code, whichever mode it is."""
    from semestra.modules.imports import sources

    program_id = await api.program()
    await api.term(program_id)
    monkeypatch.setitem(sources.READ_MODES, "course_info", sources.ReadModeSpec(kinds=("text",)))
    for mode in ("dates", "course_info"):
        err = await api.create(
            program_id,
            422,
            source_kind="paste",
            target={"kind": "term"},
            text="x",
            source_meta={"only": mode},
        )
        assert err["error"]["params"]["errors"] == [{"loc": ["source_meta", "only"], "code": mode}]
