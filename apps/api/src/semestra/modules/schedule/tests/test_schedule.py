"""Schedule and calendar over HTTP and the agent surface (M04 §8)."""

from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from icalendar import Calendar
from sqlalchemy import delete, event, func, select

from semestra.core.capability import registry
from semestra.core.context import SyncCtx, run_as_system, system_ctx
from semestra.core.errors import AppError
from semestra.core.events import Event, drain, events
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourseTerm
from semestra.modules.academics.schemas import CourseSetTermsInput, TermRef
from semestra.modules.auth.models import AuthRateLimit
from semestra.testing import Clock, MakeUser, UserHandle, collect_events, direct_session

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]

WINTER = {
    "name": "Winter 2026",
    "start_date": "2026-01-05",
    "end_date": "2026-04-24",
    "breaks": [{"name": "Reading week", "start_date": "2026-02-14", "end_date": "2026-02-22"}],
}


_WEEK_KEYS = ("recurrence", "anchor_week", "start_week", "end_week", "skip_breaks")
_SECTION_KEYS = ("type_code", "section_code", "instructor")


class Api:
    def __init__(self, client: AsyncClient) -> None:
        self.client = client

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()

    async def setup(self) -> tuple[str, str, str]:
        """A Program in Toronto with the winter term and one course."""
        program = await self.call(
            "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto"}
        )
        term = (await self.call("POST", f"/programs/{program['id']}/terms", json=WINTER))["term"]
        course = await self.call(
            "POST",
            f"/programs/{program['id']}/courses",
            json={"title": "Programming", "code": "APS105H1", "term_ids": [term["id"]]},
        )
        return program["id"], term["id"], course["id"]

    async def section(self, course_id: str, term_id: str, status: int = 200, **body: Any) -> Any:
        """A section with one weekly time (or the times in `meetings`), through create_many;
        returns the section."""
        weeks = {k: body.pop(k) for k in _WEEK_KEYS if k in body}
        section = {k: body.pop(k) for k in _SECTION_KEYS if k in body}
        meetings = body.pop("meetings", None) or [
            {"weekday": 1, "start_time": "10:00", "end_time": "11:00", **body}
        ]
        payload = {
            "term_id": term_id,
            "type_code": "LEC",
            "section_code": "LEC0101",
            **section,
            **({"weeks": weeks} if weeks else {}),
            "meetings": meetings,
        }
        out = await self.call(
            "POST", f"/courses/{course_id}/sections:batch", status, json={"sections": [payload]}
        )
        return out["items"][0] if status == 200 else out

    async def meeting(self, course_id: str, term_id: str, **body: Any) -> Any:
        """A section with one weekly time; returns the time."""
        return (await self.section(course_id, term_id, **body))["meetings"][-1]

    async def calendar(self, program_id: str, start: str, end: str, **params: Any) -> Any:
        return await self.call(
            "GET", f"/programs/{program_id}/calendar", params={"start": start, "end": end, **params}
        )


@pytest.fixture
async def api(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> Api:
    await login_as(client, await make_user())
    return Api(client)


def classes(result: dict[str, Any]) -> list[dict[str, Any]]:
    return [o for o in result["items"] if o["kind"] == "class"]


async def test_builtin_event_types_and_custom_ones(api: Api):
    program_id, term_id, course_id = await api.setup()
    types = await api.call("GET", f"/programs/{program_id}/event-types")
    assert [t["code"] for t in types["items"]] == ["LEC", "PRA", "TUT", "OH"]
    assert all(t["builtin"] for t in types["items"])

    lab = await api.call(
        "POST", f"/programs/{program_id}/event-types", json={"code": "lab", "name": "Lab"}
    )
    assert lab["code"] == "LAB"
    assert lab["position"] == 4
    await api.call(
        "POST",
        f"/programs/{program_id}/event-types",
        409,
        json={"code": "LAB", "name": "Again"},
    )
    lec = types["items"][0]
    await api.call("PATCH", f"/event-types/{lec['id']}", 422, json={"name": "Talk"})
    recolored = await api.call("PATCH", f"/event-types/{lec['id']}", json={"color": "subject-3"})
    assert recolored["color"] == "subject-3"
    await api.call("DELETE", f"/event-types/{lec['id']}", 422)

    await api.meeting(course_id, term_id, type_code="LAB")
    err = await api.call("DELETE", f"/event-types/{lab['id']}", 409)
    assert err["error"] == {
        "code": "schedule.event_type_in_use",
        "params": {"count": 1},
        "request_id": err["error"]["request_id"],
    }
    order = await api.call(
        "PUT",
        f"/programs/{program_id}/event-types:order",
        json={"event_type_ids": [lab["id"]]},
    )
    assert [t["code"] for t in order["items"]] == ["LAB", "LEC", "PRA", "TUT", "OH"]


async def test_section_validation(api: Api):
    program_id, term_id, course_id = await api.setup()
    other = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
    )
    r = await api.section(course_id, other["term"]["id"], 422)
    assert r["error"]["code"] == "schedule.term_not_in_course"
    r = await api.section(course_id, term_id, 422, start_time="11:00", end_time="10:00")
    assert r["error"]["code"] == "schedule.time_range_invalid"
    r = await api.section(course_id, term_id, 422, start_week=5, end_week=3)
    assert r["error"]["code"] == "schedule.week_range_invalid"
    r = await api.section(course_id, term_id, 422, type_code="XYZ")
    assert r["error"]["code"] == "common.validation"
    # The codes are the Program's own: the error names them, nothing else tells an agent.
    [error] = r["error"]["params"]["errors"]
    assert {"LEC", "TUT"} <= set(error["ctx"]["expected"])
    # A code names one section of the course in the term.
    tut = await api.section(course_id, term_id, type_code="TUT", section_code="TUT0101")
    await api.section(course_id, term_id, type_code="TUT", section_code="TUT0102")
    r = await api.call("PATCH", f"/sections/{tut['id']}", 409, json={"section_code": "TUT0102"})
    assert r["error"]["code"] == "schedule.section_exists"


async def test_calendar_expands_meetings_with_breaks_and_dst(api: Api):
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id, location="BA1130")
    result = await api.calendar(program_id, "2026-02-09", "2026-03-16")
    starts = [o["start_at"] for o in classes(result)]
    # Reading week (Feb 16) has no class; Mar 9 is after the DST switch (EDT: UTC-4).
    assert starts == [
        "2026-02-09T15:00:00Z",
        "2026-02-23T15:00:00Z",
        "2026-03-02T15:00:00Z",
        "2026-03-09T14:00:00Z",
    ]
    first = classes(result)[0]
    assert first["id"].startswith("schedule.meetings:")
    assert first["id"].endswith(":2026-02-09")
    assert first["title"] == "APS105H1"
    assert first["type_code"] == "LEC"
    assert first["color_ref"].startswith("subject-")
    assert first["meta"]["week_number"] == 6
    assert first["meta"]["section_code"] == "LEC0101"
    assert result["timezone"] == "America/Toronto"
    assert [w["number"] for w in result["weeks"]] == [6, None, 7, 8, 9, 10]
    assert result["weeks"][1]["break_name"] == "Reading week"
    assert result["breaks"][0]["name"] == "Reading week"


async def test_count_break_weeks_shifts_the_week_range(api: Api):
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id, start_week=7, end_week=8)
    got = [
        o["start_at"][:10]
        for o in classes(await api.calendar(program_id, "2026-02-01", "2026-04-01"))
    ]
    assert got == ["2026-02-23", "2026-03-02"]
    await api.call("PATCH", f"/terms/{term_id}", json={"count_break_weeks": True})
    got = [
        o["start_at"][:10]
        for o in classes(await api.calendar(program_id, "2026-02-01", "2026-04-01"))
    ]
    assert got == ["2026-02-23"]


async def test_fall_dst_end(api: Api):
    program_id, _, _ = await api.setup()
    fall = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Fall 2026", "start_date": "2026-09-08", "end_date": "2026-12-11"},
    )
    course = await api.call(
        "POST",
        f"/programs/{program_id}/courses",
        json={"title": "Calculus", "term_ids": [fall["term"]["id"]]},
    )
    await api.meeting(course["id"], fall["term"]["id"])
    got = classes(await api.calendar(program_id, "2026-10-26", "2026-11-03"))
    assert [o["start_at"] for o in got] == ["2026-10-26T14:00:00Z", "2026-11-02T15:00:00Z"]


async def test_exceptions_cancel_and_move(api: Api):
    program_id, term_id, course_id = await api.setup()
    meeting = await api.meeting(course_id, term_id)
    mid = meeting["id"]
    await api.call(
        "PUT", f"/meetings/{mid}/exceptions/2026-02-09", json={"kind": "cancelled", "note": "Sick"}
    )
    # Move the Mar 2 class out of its week to the Friday, later in the day.
    moved = await api.call(
        "PUT",
        f"/meetings/{mid}/exceptions/2026-03-02",
        json={
            "kind": "moved",
            "new_date": "2026-03-06",
            "new_start_time": "14:00",
            "new_end_time": "15:30",
            "new_location": "MY150",
        },
    )
    assert [e["original_date"] for e in moved["exceptions"]] == ["2026-02-09", "2026-03-02"]
    await api.call("PUT", f"/meetings/{mid}/exceptions/2026-02-10", 422, json={"kind": "cancelled"})
    got = classes(await api.calendar(program_id, "2026-02-09", "2026-03-09"))
    by_date = {o["meta"]["original_date"]: o for o in got}
    assert by_date["2026-02-09"]["status"] == "cancelled"
    assert by_date["2026-02-09"]["meta"]["note"] == "Sick"
    assert by_date["2026-03-02"]["status"] == "moved"
    assert by_date["2026-03-02"]["start_at"] == "2026-03-06T19:00:00Z"
    assert by_date["2026-03-02"]["end_at"] == "2026-03-06T20:30:00Z"
    assert by_date["2026-03-02"]["location"] == "MY150"
    # A class moved out of the range disappears from it.
    outside = classes(await api.calendar(program_id, "2026-03-02", "2026-03-04"))
    assert outside == []
    # And appears in a range that holds only its new day.
    inside = classes(await api.calendar(program_id, "2026-03-05", "2026-03-07"))
    assert [o["start_at"] for o in inside] == ["2026-03-06T19:00:00Z"]
    # The last class can move past the end of its term and still shows up on its new date.
    await api.call(
        "PUT",
        f"/meetings/{mid}/exceptions/2026-04-20",
        json={"kind": "moved", "new_date": "2026-04-28"},
    )
    after_term = classes(await api.calendar(program_id, "2026-04-27", "2026-05-04"))
    assert [o["start_at"] for o in after_term] == ["2026-04-28T14:00:00Z"]

    restored = await api.call("DELETE", f"/meetings/{mid}/exceptions/2026-02-09")
    assert [e["original_date"] for e in restored["exceptions"]] == ["2026-03-02", "2026-04-20"]
    await api.call("DELETE", f"/meetings/{mid}/exceptions/2026-02-09", 404)


async def test_a_class_moved_by_one_time_keeps_the_other_when_the_weekly_time_changes(api: Api):
    program_id, term_id, course_id = await api.setup()
    meeting = await api.meeting(course_id, term_id, start_time="10:00", end_time="12:00")
    url = f"/meetings/{meeting['id']}"
    day = "2026-03-02"
    await api.call(
        "PUT", f"{url}/exceptions/{day}", json={"kind": "moved", "new_start_time": "11:30"}
    )
    # One that only changes rooms goes on following the weekly time.
    other = {"kind": "moved", "new_location": "MY150"}
    await api.call("PUT", f"{url}/exceptions/2026-03-09", json=other)
    await api.call("PATCH", url, json={"start_time": "09:00", "end_time": "11:00"})
    got = classes(await api.calendar(program_id, day, "2026-03-15"))
    assert [(o["start_at"], o["end_at"]) for o in got] == [
        ("2026-03-02T16:30:00Z", "2026-03-02T17:00:00Z"),
        ("2026-03-09T13:00:00Z", "2026-03-09T15:00:00Z"),
    ]


async def test_disabled_and_biweekly_and_conflicts(api: Api):
    program_id, term_id, course_id = await api.setup()
    lec = await api.meeting(course_id, term_id)
    tut1 = await api.meeting(
        course_id,
        term_id,
        type_code="TUT",
        section_code="TUT0101",
        start_time="10:30",
        end_time="11:30",
    )
    tut2 = await api.meeting(
        course_id,
        term_id,
        type_code="TUT",
        section_code="TUT0102",
        weekday=3,
        recurrence="biweekly",
        anchor_week=2,
    )
    conflicts = await api.call("GET", f"/terms/{term_id}/schedule-conflicts")
    assert [(c["meeting_id"], c["other_meeting_id"]) for c in conflicts["items"]] == [
        (lec["id"], tut1["id"])
    ]
    week = await api.calendar(program_id, "2026-01-11", "2026-01-18")
    lec_occ = next(o for o in classes(week) if o["meta"]["meeting_id"] == lec["id"])
    tut_occ = next(o for o in classes(week) if o["meta"]["meeting_id"] == tut1["id"])
    assert lec_occ["meta"]["conflicts_with"] == [tut_occ["id"]]
    assert [o["start_at"][:10] for o in classes(week) if o["meta"]["meeting_id"] == tut2["id"]] == [
        "2026-01-14"
    ]

    listed = await api.call(
        "PUT",
        f"/courses/{course_id}/meetings:enabled",
        json={"meeting_ids": [tut1["id"]], "enabled": False},
    )
    # Only what changed comes back; asking again changes nothing.
    assert [(m["id"], m["enabled"]) for m in listed["items"]] == [(tut1["id"], False)]
    again = await api.call(
        "PUT",
        f"/courses/{course_id}/meetings:enabled",
        json={"meeting_ids": [tut1["id"], lec["id"]], "enabled": True},
    )
    assert [m["id"] for m in again["items"]] == [tut1["id"]]
    await api.call(
        "PUT",
        f"/courses/{course_id}/meetings:enabled",
        json={"meeting_ids": [tut1["id"]], "enabled": False},
    )
    week = await api.calendar(program_id, "2026-01-11", "2026-01-18")
    assert tut1["id"] not in {o["meta"]["meeting_id"] for o in classes(week)}
    assert (await api.call("GET", f"/terms/{term_id}/schedule-conflicts"))["items"] == []
    assert classes(await api.calendar(program_id, "2026-01-11", "2026-01-18", kinds=["class"]))
    only_events = await api.calendar(program_id, "2026-01-11", "2026-01-18", kinds=["event"])
    assert only_events["items"] == []


async def test_create_many_dedupes_by_source(api: Api):
    _, term_id, course_id = await api.setup()
    time = {
        "weekday": 2,
        "start_time": "09:00",
        "end_time": "10:00",
        "source_kind": "ics",
        "source_ref": "uid-1",
    }
    first = await api.section(course_id, term_id, section_code="", meetings=[time])
    (meeting,) = first["meetings"]
    again = await api.section(
        course_id, term_id, section_code="", meetings=[{**time, "location": "BA1160"}]
    )
    # A section without a code is found again by its imported time.
    assert again["id"] == first["id"]
    listed = await api.call("GET", f"/courses/{course_id}/sections")
    assert [[m["location"] for m in s["meetings"]] for s in listed["items"]] == [["BA1160"]]
    assert listed["items"][0]["meetings"][0]["id"] == meeting["id"]


async def test_times_of_a_section_share_its_weeks(api: Api):
    program_id, term_id, course_id = await api.setup()
    mon = await api.meeting(course_id, term_id, start_week=2, end_week=3)
    # Another time of LEC0101 joins the section and runs in its weeks.
    section = await api.section(course_id, term_id, weekday=3)
    assert (section["start_week"], section["end_week"]) == (2, 3)
    assert [m["weekday"] for m in section["meetings"]] == [1, 3]
    got = classes(await api.calendar(program_id, "2026-01-05", "2026-02-01"))
    assert [o["start_at"][:10] for o in got] == [
        "2026-01-12",
        "2026-01-14",
        "2026-01-19",
        "2026-01-21",
    ]
    # Changing the weeks changes them for every time; a cancelled class outside them goes.
    await api.call(
        "PUT", f"/meetings/{mon['id']}/exceptions/2026-01-19", json={"kind": "cancelled"}
    )
    changed = await api.call(
        "PATCH", f"/sections/{section['id']}", json={"start_week": 1, "end_week": 2}
    )
    assert [m["exceptions"] for m in changed["meetings"]] == [[], []]
    got = classes(await api.calendar(program_id, "2026-01-05", "2026-02-01"))
    assert len(got) == 4
    # A section's last time goes with the section.
    for m in changed["meetings"]:
        await api.call("DELETE", f"/meetings/{m['id']}")
    assert (await api.call("GET", f"/courses/{course_id}/sections"))["items"] == []


async def test_times_of_a_code_in_other_weeks_are_a_section_of_their_own(api: Api):
    """Imports and Sem add times with their own weeks: a section's weeks never change for a
    time that runs in others, and the time gets no class it does not have."""
    _, term_id, course_id = await api.setup()

    def time(weekday: int, ref: str, start: int, end: int | None = None) -> dict[str, Any]:
        return {
            "term_id": term_id,
            "type_code": "PRA",
            "section_code": "PRA0101",
            "weeks": {"start_week": start, "end_week": end},
            "meetings": [
                {
                    "weekday": weekday,
                    "start_time": "15:00",
                    "end_time": "17:00",
                    "source_kind": "ics",
                    "source_ref": ref,
                }
            ],
        }

    url = f"/courses/{course_id}/sections:batch"

    async def sections() -> list[tuple[str, int, list[tuple[int, str | None]]]]:
        out = await api.call("GET", f"/courses/{course_id}/sections")
        got = [
            (
                s["section_code"],
                s["start_week"],
                [(m["weekday"], m["title"]) for m in s["meetings"]],
            )
            for s in out["items"]
        ]
        return sorted(got, reverse=True)  # the coded section first

    tue, thu = time(2, "a", 1, 12), time(4, "b", 3, 12)
    await api.call("POST", url, json={"sections": [tue, thu]})
    expected = [("PRA0101", 1, [(2, None)]), ("", 3, [(4, "PRA0101")])]
    assert await sections() == expected
    # Importing the same file again finds both where they are.
    again = await api.call("POST", url, json={"sections": [tue, thu]})
    assert (len(again["created_ids"]), len(again["updated_ids"])) == (0, 2)
    assert await sections() == expected
    # A time in the section's weeks joins it.
    await api.call("POST", url, json={"sections": [time(5, "c", 1, 12)]})
    assert (await sections())[0] == ("PRA0101", 1, [(2, None), (5, None)])
    # The file's new weeks for the whole section apply, also with each time as its own item.
    await api.call("POST", url, json={"sections": [time(2, "a", 2, 12), time(5, "c", 2, 12)]})
    assert await sections() == [("PRA0101", 2, [(2, None), (5, None)]), expected[1]]


async def test_one_off_events(api: Api):
    program_id, term_id, course_id = await api.setup()
    midterm = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Midterm",
            "start_at": "2026-02-25T18:00",  # no offset: Toronto time
            "end_at": "2026-02-25T20:00",
            "course_id": course_id,
            "term_id": term_id,
        },
    )
    assert midterm["start_at"] == "2026-02-25T23:00:00Z"
    holiday = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Study day",
            "start_date": "2026-02-27",
            "all_day": True,
        },
    )
    # Whole days are given as days, times as times.
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        422,
        json={
            "title": "Bad",
            "start_at": "2026-02-27T00:00",
            "end_at": "2026-02-28T00:00",
            "all_day": True,
        },
    )
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        422,
        json={"title": "Bad", "start_date": "2026-02-27"},
    )
    assert (holiday["start_at"], holiday["end_at"]) == (
        "2026-02-27T05:00:00Z",
        "2026-02-28T05:00:00Z",
    )
    moved = await api.call(
        "PATCH", f"/events/{midterm['id']}", json={"start_at": "2026-02-26T18:00:00-05:00"}
    )
    assert (moved["start_at"], moved["end_at"]) == ("2026-02-26T23:00:00Z", "2026-02-27T01:00:00Z")
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        422,
        json={"title": "Bad", "start_at": "2026-02-26T18:00", "end_at": "2026-02-26T17:00"},
    )
    result = await api.calendar(program_id, "2026-02-26", "2026-02-28")
    kinds = [(o["kind"], o["title"], o["all_day"]) for o in result["items"]]
    assert kinds == [("event", "APS105H1 · Midterm", False), ("event", "Study day", True)]
    listed = await api.call(
        "GET", f"/programs/{program_id}/events", params={"course_id": course_id}
    )
    assert [e["id"] for e in listed["items"]] == [midterm["id"]]
    await api.call("DELETE", f"/events/{midterm['id']}")
    assert (await api.call("GET", f"/programs/{program_id}/events"))["items"][0][
        "title"
    ] == "Study day"


async def test_range_limit_and_source_filter(api: Api):
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id)
    r = await api.call(
        "GET",
        f"/programs/{program_id}/calendar",
        422,
        params={"start": "2026-01-01", "end": "2026-06-01"},
    )
    assert r["error"]["code"] == "schedule.range_too_large"
    only_events = await api.calendar(
        program_id, "2026-01-05", "2026-01-12", sources=["schedule.events"]
    )
    assert only_events["items"] == []
    by_course = await api.calendar(program_id, "2026-01-05", "2026-01-12", course_ids=["nope"])
    assert by_course["items"] == []


async def test_today(client: AsyncClient, make_user: MakeUser, login_as: LoginAs, clock: Clock):
    user = await make_user()
    await login_as(client, user)
    api = Api(client)
    program_id, term_id, course_id = await api.setup()
    # The clock is Thu 2026-01-15 12:00 UTC, i.e. 07:00 in Toronto.
    await api.meeting(course_id, term_id, weekday=4, start_time="09:00", end_time="10:00")
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={"title": "Office hour", "start_at": "2026-01-15T15:00", "end_at": "2026-01-15T16:00"},
    )
    today = await api.call("GET", f"/programs/{program_id}/today")
    assert today["day"] == "2026-01-15"
    assert today["week"]["number"] == 2
    assert today["week"]["term_name"] == "Winter 2026"
    assert [o["title"] for o in today["items"]] == ["APS105H1", "Office hour"]
    assert today["upcoming"] == []
    assert today["tasks"] == []
    clock.advance(days=35)  # Feb 19: reading week
    await login_as(client, user)  # the session would have expired
    today = await api.call("GET", f"/programs/{program_id}/today")
    assert today["week"]["number"] is None
    assert today["week"]["break_name"] == "Reading week"
    assert today["items"] == []


async def test_ics_export_and_feed(api: Api, client: AsyncClient):
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id, location="BA1130")
    r = await client.get(
        f"/programs/{program_id}/calendar.ics", params={"start": "2026-01-05", "end": "2026-04-25"}
    )
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/calendar")
    cal = Calendar.from_ical(r.content)
    events_ = list(cal.walk("VEVENT"))
    assert len(events_) == 15
    assert str(events_[0]["SUMMARY"]) == "APS105H1 LEC0101"
    assert str(events_[0]["LOCATION"]) == "BA1130"
    # Courses hidden in the calendar filters stay out of the export.
    hidden = await client.get(
        f"/programs/{program_id}/calendar.ics",
        params={"start": "2026-01-05", "end": "2026-04-25", "exclude_course_ids": [course_id]},
    )
    assert list(Calendar.from_ical(hidden.content).walk("VEVENT")) == []
    # So do the event types hidden there.
    hidden_type = await client.get(
        f"/programs/{program_id}/calendar.ics",
        params={"start": "2026-01-05", "end": "2026-04-25", "exclude_type_codes": ["LEC"]},
    )
    assert list(Calendar.from_ical(hidden_type.content).walk("VEVENT")) == []
    other_type = await client.get(
        f"/programs/{program_id}/calendar.ics",
        params={"start": "2026-01-05", "end": "2026-04-25", "exclude_type_codes": ["TUT"]},
    )
    assert len(list(Calendar.from_ical(other_type.content).walk("VEVENT"))) == 15

    assert (await api.call("GET", f"/programs/{program_id}/calendar-feed"))["feed"] is None
    created = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    url = created["url"]
    assert url.startswith("https://test/feeds/")
    assert url.endswith(".ics")
    path = url.removeprefix("https://test")
    anonymous = AsyncClient(transport=client._transport, base_url="https://test")  # pyright: ignore[reportPrivateUsage]
    feed = await anonymous.get(path)
    assert feed.status_code == 200
    assert len(list(Calendar.from_ical(feed.content).walk("VEVENT"))) == 15
    # One link per Program, shown again; turning it on twice returns the same link.
    shown = (await api.call("GET", f"/programs/{program_id}/calendar-feed"))["feed"]
    assert shown["url"] == url
    assert shown["last_fetched_at"] is not None
    again = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    assert again["id"] == created["id"]

    # What it contains changes in place; a reset moves it to a new address.
    updated = await api.call(
        "PATCH", f"/calendar-feeds/{created['id']}", json={"sources": ["tasks"]}
    )
    assert updated["url"] == url
    assert list(Calendar.from_ical((await anonymous.get(path)).content).walk("VEVENT")) == []
    reset = await api.call("POST", f"/calendar-feeds/{created['id']}/reset")
    assert reset["url"] != url
    assert (await anonymous.get(path)).status_code == 404
    path = reset["url"].removeprefix("https://test")
    assert (await anonymous.get(path)).status_code == 200

    await api.call("DELETE", f"/calendar-feeds/{created['id']}")
    assert (await api.call("GET", f"/programs/{program_id}/calendar-feed"))["feed"] is None
    gone = await anonymous.get(path)
    assert gone.status_code == 404
    assert gone.json()["error"]["code"] == "schedule.feed_revoked"
    unknown = await anonymous.get("/feeds/nope.ics")
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "common.not_found"


async def test_feed_rate_limit(api: Api, client: AsyncClient, app: FastAPI):
    program_id, _, _ = await api.setup()
    # Unknown tokens are rejected before the limiter, so they cannot fill its table.
    for n in range(3):
        assert (await client.get(f"/feeds/guess{n}.ics")).status_code == 404
    with direct_session(app) as db:
        assert db.scalar(select(func.count()).select_from(AuthRateLimit)) == 0
    created = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    path = created["url"].removeprefix("https://test")
    for _ in range(60):
        assert (await client.get(path)).status_code == 200
    r = await client.get(path)
    assert r.status_code == 429
    assert r.json()["error"]["code"] == "common.rate_limited"


async def test_deleting_a_term_says_what_a_kept_course_loses_there(api: Api, app: FastAPI):
    program_id, term_id, course_id = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    second = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
    )
    summer_id = second["term"]["id"]
    await api.call("PUT", f"/courses/{course_id}/terms", json={"term_ids": [term_id, summer_id]})
    await api.meeting(course_id, term_id)
    await api.meeting(course_id, summer_id)
    # The course stays in its other term; deleting this one takes its schedule there, as
    # leaving the term would (the delete dialog, Sem's card and MCP's form say so).
    preview = await api.call("GET", f"/terms/{summer_id}/delete-preview")
    leaving = await api.call(
        "POST", f"/courses/{course_id}/terms:preview", json={"term_ids": [term_id]}
    )
    assert preview["kept_course_ids"] == [course_id]
    assert (
        preview["deleted"]
        == leaving["deleted"]
        == [
            {"kind": "schedule.sections", "count": 1},
            {"kind": "schedule.meetings", "count": 1},
        ]
    )
    async with system_ctx(app.state, user_id) as ctx:
        card = await ctx.run(academics.preview_term_delete, TermRef(term_id=summer_id))
    assert card["changes"][-1] == {"field": "term_usage", "after": preview["deleted"]}
    await api.call("DELETE", f"/terms/{summer_id}")
    sections = (await api.call("GET", f"/courses/{course_id}/sections"))["items"]
    assert [s["term_id"] for s in sections] == [term_id]


async def test_deleting_a_term_takes_its_events_off_the_calendar(api: Api, app: FastAPI):
    program_id, _, _ = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    summer = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
    )
    summer_id = summer["term"]["id"]
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Orientation",
            "start_at": "2026-05-12T09:00",
            "end_at": "2026-05-12T10:00",
            "term_id": summer_id,
        },
    )
    # The event goes with the term: reminders are planned again and open calendars refetch.
    with collect_events(app, user_id) as pushed:
        await api.call("DELETE", f"/terms/{summer_id}")
    assert (await api.call("GET", f"/programs/{program_id}/events"))["items"] == []
    assert {"type": "calendar.changed", "data": {"program_id": program_id}} in [
        {"type": m["type"], "data": m["data"]} for m in pushed
    ]


async def test_a_new_term_refreshes_the_calendar(api: Api, app: FastAPI):
    """A to-do without a course belongs to the term its due date falls in (M05 §3): a new term
    takes the ones due in its dates, so open term calendars refetch."""
    program_id, _, _ = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    with collect_events(app, user_id) as pushed:
        await api.call(
            "POST",
            f"/programs/{program_id}/terms",
            json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
        )
    assert {"type": "calendar.changed", "data": {"program_id": program_id}} in [
        {"type": m["type"], "data": m["data"]} for m in pushed
    ]


@pytest.mark.parametrize(
    ("fields", "refreshes"), [(["name"], False), (["breaks"], True), (None, True)]
)
async def test_a_term_update_refreshes_the_calendar_when_it_may_move_classes(
    api: Api, app: FastAPI, fields: list[str] | None, refreshes: bool
):
    """A term's name moves no class, its breaks do; an update that does not list what it changed
    may have changed anything (M00 §4.7)."""
    program_id, term_id, _ = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    data: dict[str, Any] = {"term_id": term_id, "program_id": program_id}
    if fields is not None:
        data["fields"] = fields

    def publish(ctx: SyncCtx) -> None:
        events.publish(ctx, "academics.term.updated", data)

    with collect_events(app, user_id) as pushed:
        await run_as_system(app.state, user_id, publish)
        await drain(app.state)
    assert (
        {"type": "calendar.changed", "data": {"program_id": program_id}}
        in [{"type": m["type"], "data": m["data"]} for m in pushed]
    ) == refreshes


async def test_cleanup_on_course_and_term_changes(api: Api, app: FastAPI):
    program_id, term_id, course_id = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    second = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
    )
    summer_id = second["term"]["id"]
    await api.call("PUT", f"/courses/{course_id}/terms", json={"term_ids": [term_id, summer_id]})
    await api.meeting(course_id, term_id)
    summer_meeting = await api.meeting(course_id, summer_id)
    await api.call(
        "PUT", f"/meetings/{summer_meeting['id']}/exceptions/2026-05-11", json={"kind": "cancelled"}
    )
    assert len((await api.call("GET", f"/courses/{course_id}/sections"))["items"]) == 2
    # The confirmation before leaving the term says what goes with it.
    leave = {"term_ids": [term_id]}
    preview = await api.call("POST", f"/courses/{course_id}/terms:preview", json=leave)
    assert preview == {
        "removed_term_ids": [summer_id],
        "deleted": [
            {"kind": "schedule.sections", "count": 1},
            {"kind": "schedule.meetings", "count": 1},
            {"kind": "schedule.exceptions", "count": 1},
        ],
    }
    async with system_ctx(app.state, user_id) as ctx:  # Sem's confirmation card says the same
        card = await ctx.run(
            academics.preview_course_set_terms,
            CourseSetTermsInput(course_id=course_id, term_ids=[term_id]),
        )
    assert card["changes"][1] == {"field": "term_usage", "after": preview["deleted"]}
    adding = await api.call(
        "POST", f"/courses/{course_id}/terms:preview", json={"term_ids": [term_id, summer_id]}
    )
    assert adding == {"removed_term_ids": [], "deleted": []}
    summer_exam = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Summer quiz",
            "start_at": "2026-06-01T09:00",
            "end_at": "2026-06-01T10:00",
            "course_id": course_id,
            "term_id": summer_id,
        },
    )

    # The clean-up is part of the change: when anything after it fails, the schedule stays.
    def _fail(ctx: SyncCtx, event: Event) -> None:
        raise AppError("common.conflict", 409)

    removing = events._in_transaction["academics.course.terms_removing"]  # pyright: ignore[reportPrivateUsage]
    removing.append(_fail)
    try:
        await api.call("PUT", f"/courses/{course_id}/terms", 409, json=leave)
    finally:
        removing.remove(_fail)
    assert (await api.call("GET", f"/courses/{course_id}"))["term_ids"] == [term_id, summer_id]
    assert len((await api.call("GET", f"/courses/{course_id}/sections"))["items"]) == 2
    # Leaving the summer term drops its meetings in the same transaction; its events keep the
    # course but not the term.
    with collect_events(app, user_id) as pushed:
        await api.call("PUT", f"/courses/{course_id}/terms", json=leave)
    assert {"schedule.section.deleted", "schedule.event.updated", "calendar.changed"} <= {
        m["type"] for m in pushed
    }
    async with system_ctx(app.state, user_id) as ctx:
        assert await ctx.run(academics.term_usage, course_id, [term_id]) == []
    sections = (await api.call("GET", f"/courses/{course_id}/sections"))["items"]
    assert [s["term_id"] for s in sections] == [term_id]
    quiz = await api.call("PATCH", f"/events/{summer_exam['id']}", json={"title": "Quiz"})
    assert (quiz["course_id"], quiz["term_id"]) == (course_id, None)
    await api.call("DELETE", f"/events/{summer_exam['id']}")

    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Exam",
            "start_at": "2026-04-20T09:00",
            "end_at": "2026-04-20T11:00",
            "course_id": course_id,
        },
    )
    # Deleting the course takes its classes and events off the calendar: reminders are planned
    # again and open calendars refetch.
    with collect_events(app, user_id) as pushed:
        await api.call("DELETE", f"/courses/{course_id}")
    assert {"type": "calendar.changed", "data": {"program_id": program_id}} in [
        {"type": m["type"], "data": m["data"]} for m in pushed
    ]
    assert (await api.call("GET", f"/programs/{program_id}/events"))["items"] == []
    assert classes(await api.calendar(program_id, "2026-01-05", "2026-02-01")) == []
    # The last Program cannot go.
    await api.call("POST", "/programs", json={"name": "Other", "timezone": "America/Toronto"})
    await api.call("DELETE", f"/programs/{program_id}")


async def test_other_users_data_is_not_found(
    api: Api, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    program_id, term_id, course_id = await api.setup()
    meeting = await api.meeting(course_id, term_id)
    section_id = meeting["section_id"]
    event = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={"title": "Exam", "start_at": "2026-04-20T09:00", "end_at": "2026-04-20T11:00"},
    )
    await login_as(client, await make_user(email="other@example.com"))
    for method, url in [
        ("GET", f"/programs/{program_id}/calendar?start=2026-01-05&end=2026-01-12"),
        ("GET", f"/programs/{program_id}/today"),
        ("GET", f"/programs/{program_id}/event-types"),
        ("GET", f"/courses/{course_id}/sections"),
        ("PATCH", f"/sections/{section_id}"),
        ("DELETE", f"/sections/{section_id}"),
        ("PATCH", f"/meetings/{meeting['id']}"),
        ("DELETE", f"/meetings/{meeting['id']}"),
        ("PUT", f"/meetings/{meeting['id']}/exceptions/2026-01-05"),
        ("PATCH", f"/events/{event['id']}"),
        ("DELETE", f"/events/{event['id']}"),
        ("GET", f"/terms/{term_id}/schedule-conflicts"),
        ("GET", f"/programs/{program_id}/calendar-feed"),
        ("GET", f"/programs/{program_id}/calendar.ics?start=2026-01-05&end=2026-01-12"),
    ]:
        body = {"kind": "cancelled"} if method == "PUT" else {} if method == "PATCH" else None
        r = await client.request(method, url, json=body)
        assert r.status_code == 404, (method, url, r.text)


async def test_agent_surface(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    user = await make_user()
    await login_as(client, user)
    api = Api(client)
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id)
    agent_names = {c.name for c in registry.list(expose="agent")}
    assert {
        "calendar.today.get",
        "calendar.occurrence.list",
        "schedule.exception.upsert",
    } <= agent_names
    assert "schedule.feed.create" not in agent_names  # the link is a secret
    assert registry.get("calendar.today.get").agent_core
    async with system_ctx(app.state, user.id) as ctx:
        result = await registry.invoke(
            ctx,
            "calendar.occurrence.list",
            {"program_id": program_id, "start": "2026-01-05", "end": "2026-01-06"},
            "agent",
        )
    assert isinstance(result, dict)
    assert result["timezone"] == "America/Toronto"
    (item,) = result["items"]
    # Trimmed for the model, and in the Program's time zone with its offset (EST in January).
    assert not {"source", "color_ref"} & set(item)
    assert (item["start_at"], item["end_at"]) == (
        "2026-01-05T10:00:00-05:00",
        "2026-01-05T11:00:00-05:00",
    )
    assert item["ref"]["entity"] == "schedule.meeting"
    assert "status" not in item  # null fields of list items are left out

    # A whole day across the DST change stays local midnight to local midnight; a clash names
    # the other occurrence by its id.
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Reading day",
            "start_date": "2026-03-08",
            "all_day": True,
        },
    )
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Dentist",
            "start_at": "2026-03-09T10:30:00-04:00",
            "end_at": "2026-03-09T11:30:00-04:00",
        },
    )
    args = {"program_id": program_id, "start": "2026-03-08", "end": "2026-03-10"}
    async with system_ctx(app.state, user.id) as ctx:
        week = await registry.invoke(ctx, "calendar.occurrence.list", args, "agent")
        mcp = await registry.invoke(ctx, "calendar.occurrence.list", args, "mcp")
    assert week == mcp  # MCP clients get what the assistant gets
    assert isinstance(week, dict)
    by_title = {o["title"]: o for o in week["items"]}
    reading = by_title["Reading day"]
    assert (reading["start_at"], reading["end_at"]) == (
        "2026-03-08T00:00:00-05:00",
        "2026-03-09T00:00:00-04:00",
    )
    lecture = next(o for o in week["items"] if o["kind"] == "class")
    assert lecture["start_at"] == "2026-03-09T10:00:00-04:00"
    assert lecture["meta"]["conflicts_with"] == [by_title["Dentist"]["id"]]
    # The assistant reads a whole term in one call (the app is limited to 120 days).
    async with system_ctx(app.state, user.id) as ctx:
        ctx.actor = "agent"
        term = await registry.invoke(
            ctx,
            "calendar.occurrence.list",
            {"program_id": program_id, "start": "2026-01-01", "end": "2026-06-01"},
            "agent",
        )
    assert isinstance(term, dict)
    assert len(term["items"]) > 1


async def test_the_feed_etag_follows_every_change_to_the_file(api: Api, app: FastAPI):
    """An unchanged feed is answered 304 from a few statements; every change that alters the
    file changes the ETag, so a calendar app never keeps an old file (M04 §4)."""
    program_id, term_id, course_id = await api.setup()
    section = await api.section(course_id, term_id, location="BA1130")
    meeting = section["meetings"][0]
    event_ = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={"title": "Exam", "start_at": "2026-02-05T09:00", "end_at": "2026-02-05T11:00"},
    )
    task = await api.call(
        "POST", f"/programs/{program_id}/tasks", json={"title": "Lab 1", "due_date": "2026-01-20"}
    )
    created = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    path = created["url"].removeprefix("https://test")

    async def fetch() -> tuple[str, bytes]:
        r = await api.client.get(path)
        assert r.status_code == 200
        # DTSTAMP is the time of the request.
        body = b"\n".join(x for x in r.content.splitlines() if not x.startswith(b"DTSTAMP"))
        return r.headers["etag"], body

    etag, body = await fetch()
    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(args[2])

    event.listen(app.state.engine, "before_cursor_execute", count)
    try:
        r = await api.client.get(path, headers={"If-None-Match": etag})
    finally:
        event.remove(app.state.engine, "before_cursor_execute", count)
    assert (r.status_code, r.headers["etag"]) == (304, etag)
    # The sources' rows are not read, only their versions.
    assert not [s for s in statements if "schedule_meetings.start_time" in s]
    print(len(statements), "statements for a 304")
    [print(" ", s[:150].replace("\n", " ")) for s in statements]

    changes: list[tuple[str, str, dict[str, Any]]] = [
        ("PATCH", f"/programs/{program_id}", {"name": "BASc 2"}),
        ("PATCH", f"/courses/{course_id}", {"code": "APS106H1"}),
        ("PATCH", f"/sections/{section['id']}", {"instructor": "Prof. Ada"}),
        ("PATCH", f"/meetings/{meeting['id']}", {"location": "SF1105"}),
        ("PUT", f"/meetings/{meeting['id']}/exceptions/2026-02-09", {"kind": "cancelled"}),
        (
            "PUT",
            f"/meetings/{meeting['id']}/exceptions/2026-02-09",
            {"kind": "moved", "new_date": "2026-02-10"},
        ),
        ("DELETE", f"/meetings/{meeting['id']}/exceptions/2026-02-09", {}),
        ("PATCH", f"/terms/{term_id}", {"breaks": []}),
        ("PATCH", f"/events/{event_['id']}", {"title": "Midterm"}),
        ("DELETE", f"/events/{event_['id']}", {}),
        ("PATCH", f"/tasks/{task['id']}", {"title": "Lab 1 report"}),
        ("POST", f"/tasks/{task['id']}:complete", {}),
        ("POST", f"/tasks/{task['id']}:complete", {"completed": False}),
        ("DELETE", f"/tasks/{task['id']}", {}),
        ("PATCH", f"/programs/{program_id}", {"timezone": "America/Vancouver"}),
    ]
    for method, url, body_ in changes:
        r = await api.client.request(method, url, json=None if method == "DELETE" else body_)
        assert r.status_code == 200, (url, r.text)
        assert (await api.client.get(path, headers={"If-None-Match": etag})).status_code == 200
        new_etag, new_body = await fetch()
        assert new_body != body, (method, url)
        assert new_etag != etag, (method, url)
        etag, body = new_etag, new_body
        assert (await api.client.get(path, headers={"If-None-Match": etag})).status_code == 304


async def test_the_feed_etag_follows_a_change_committed_after_a_later_one(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs, clock: Clock
):
    """Writers set `updated_at` to the time their request or job started, so a write that started
    first can commit last (an LMS sync moving a due date while the user edits another task). The
    ETag still changes when it commits."""
    user = await make_user()
    await login_as(client, user)
    api = Api(client)
    program_id, _, _ = await api.setup()
    first, second = [
        await api.call(
            "POST", f"/programs/{program_id}/tasks", json={"title": t, "due_date": "2026-01-20"}
        )
        for t in ("Lab 1", "Lab 2")
    ]
    created = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    path = created["url"].removeprefix("https://test")
    clock.advance(minutes=1)
    async with system_ctx(app.state, user.id) as job:  # starts now, commits last
        clock.advance(minutes=1)
        await api.call("PATCH", f"/tasks/{second['id']}", json={"title": "Lab 2 report"})
        etag = (await client.get(path)).headers["etag"]
        await registry.invoke(
            job, "tasks.item.update", {"task_id": first["id"], "due_date": "2026-01-27"}
        )
        await job.commit()
    r = await client.get(path, headers={"If-None-Match": etag})
    assert r.status_code == 200
    assert "20260127" in r.text
    assert r.headers["etag"] != etag


async def test_feed_window_moves_with_today(api: Api, clock: Clock):
    """The feed covers the last 12 months: a class from a year and a half ago drops out."""
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id)
    created = await api.call("POST", f"/programs/{program_id}/calendar-feed", json={})
    path = created["url"].removeprefix("https://test")
    clock.advance(days=540)
    r = await api.client.get(path)  # no session needed
    assert r.status_code == 200
    assert list(Calendar.from_ical(r.content).walk("VEVENT")) == []


async def test_calendar_hours_must_increase(api: Api):
    await api.setup()
    body = {"scope_type": "account", "values": {"day_start": "22:00", "day_end": "08:00"}}
    r = await api.call("PATCH", "/me/settings/calendar", 422, json=body)
    assert r["error"]["code"] == "settings.invalid_value"
    body["values"] = {"day_start": "09:00"}
    await api.call("PATCH", "/me/settings/calendar", json=body)
    await api.call(
        "PATCH",
        "/me/settings/calendar",
        422,
        json={"scope_type": "account", "values": {"day_end": "09:00"}},
    )


async def test_moving_an_all_day_event_keeps_its_days_across_dst(api: Api):
    program_id, _, _ = await api.setup()
    # Oct 31 to Nov 1 in Toronto spans the fall DST change, so it lasts 49 hours.
    event = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Retreat",
            "start_date": "2026-10-31",
            "end_date": "2026-11-01",
            "all_day": True,
        },
    )
    assert (event["start_at"], event["end_at"]) == ("2026-10-31T04:00:00Z", "2026-11-02T05:00:00Z")
    moved = await api.call("PATCH", f"/events/{event['id']}", json={"start_date": "2026-12-05"})
    assert (moved["start_date"], moved["end_date"]) == ("2026-12-05", "2026-12-06")
    assert (moved["start_at"], moved["end_at"]) == ("2026-12-05T05:00:00Z", "2026-12-07T05:00:00Z")
    # Times on an all-day event, or a timed event without its start, are refused.
    await api.call("PATCH", f"/events/{event['id']}", 422, json={"start_at": "2026-12-05T09:00"})
    await api.call("PATCH", f"/events/{event['id']}", 422, json={"all_day": False})
    timed = await api.call(
        "PATCH",
        f"/events/{event['id']}",
        json={"all_day": False, "start_at": "2026-12-05T09:00", "end_at": "2026-12-05T10:00"},
    )
    assert (timed["start_date"], timed["start_at"]) == (None, "2026-12-05T14:00:00Z")
    back = await api.call(
        "PATCH", f"/events/{timed['id']}", json={"all_day": True, "start_date": "2026-12-07"}
    )
    assert (back["start_date"], back["end_date"]) == ("2026-12-07", "2026-12-07")


async def test_an_all_day_event_keeps_its_days_when_the_program_changes_zone(api: Api):
    """Whole days are days in the Program's zone, not moments: moving the Program to another
    zone keeps them, and a timed event keeps its moment."""
    program_id, _, _ = await api.setup()
    week = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Reading week",
            "start_date": "2026-02-16",
            "end_date": "2026-02-20",
            "all_day": True,
        },
    )
    assert (week["start_date"], week["end_date"]) == ("2026-02-16", "2026-02-20")
    exam = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={"title": "Exam", "start_at": "2026-02-10T09:00", "end_at": "2026-02-10T11:00"},
    )
    await api.call("PATCH", f"/programs/{program_id}", json={"timezone": "Asia/Shanghai"})
    listed = await api.call("GET", f"/programs/{program_id}/events")
    events = {e["title"]: e for e in listed["items"]}
    assert (events["Reading week"]["start_date"], events["Reading week"]["end_date"]) == (
        "2026-02-16",
        "2026-02-20",
    )
    # Midnight in Shanghai now.
    assert events["Reading week"]["start_at"] == "2026-02-15T16:00:00Z"
    assert events["Exam"]["start_at"] == exam["start_at"]
    occurrences = await api.call(
        "GET",
        f"/programs/{program_id}/calendar",
        params={"start": "2026-02-20", "end": "2026-02-21"},
    )
    assert [o["title"] for o in occurrences["items"] if o["kind"] == "event"] == ["Reading week"]


async def test_editing_a_weekly_section_with_a_null_anchor(api: Api):
    _, term_id, course_id = await api.setup()
    section = await api.section(course_id, term_id, start_week=3)
    # Weekly sections carry no anchor.
    edited = await api.call(
        "PATCH",
        f"/sections/{section['id']}",
        json={"instructor": "Korst", "recurrence": "weekly", "anchor_week": None},
    )
    assert (edited["instructor"], edited["anchor_week"]) == ("Korst", 3)


async def test_recurrence_edits_drop_exceptions_on_dates_the_meeting_no_longer_has(api: Api):
    program_id, term_id, course_id = await api.setup()
    meeting = await api.meeting(course_id, term_id)
    mid = meeting["id"]
    await api.call("PUT", f"/meetings/{mid}/exceptions/2026-02-09", json={"kind": "cancelled"})
    kept = await api.call("PATCH", f"/meetings/{mid}", json={"location": "MY150"})
    assert [e["original_date"] for e in kept["exceptions"]] == ["2026-02-09"]
    moved = await api.call("PATCH", f"/meetings/{mid}", json={"weekday": 2})
    assert moved["exceptions"] == []
    back = await api.call("PATCH", f"/meetings/{mid}", json={"weekday": 1})
    assert back["exceptions"] == []
    got = classes(await api.calendar(program_id, "2026-02-09", "2026-02-10"))
    assert [o["status"] for o in got] == [None]


async def test_a_meeting_in_the_spring_forward_gap_keeps_its_length(api: Api):
    program_id, term_id, course_id = await api.setup()
    # Sunday Mar 8 2026: Toronto skips from 02:00 to 03:00, so 02:30 does not exist.
    await api.meeting(course_id, term_id, weekday=7, start_time="02:30", end_time="03:00")
    got = classes(await api.calendar(program_id, "2026-03-08", "2026-03-09"))
    assert [(o["start_at"], o["end_at"]) for o in got] == [
        ("2026-03-08T07:30:00Z", "2026-03-08T08:00:00Z")
    ]


async def test_calendar_day_end_accepts_only_midnight_past_23_59(api: Api):
    await api.setup()
    for value, status in (("24:30", 422), ("24:00", 200)):
        await api.call(
            "PATCH",
            "/me/settings/calendar",
            status,
            json={"scope_type": "account", "values": {"day_end": value}},
        )


async def test_a_moved_class_can_clear_its_location(api: Api):
    program_id, term_id, course_id = await api.setup()
    mid = (await api.meeting(course_id, term_id, location="BA1130"))["id"]
    for day, location in (("2026-02-09", None), ("2026-02-23", "")):
        await api.call(
            "PUT",
            f"/meetings/{mid}/exceptions/{day}",
            json={"kind": "moved", "new_date": day, "new_location": location},
        )
    got = classes(await api.calendar(program_id, "2026-02-09", "2026-02-24"))
    assert [o["location"] for o in got] == ["BA1130", None]


async def test_keep_only_one_section_in_one_change(api: Api):
    _, term_id, course_id = await api.setup()
    mon = await api.meeting(course_id, term_id, type_code="TUT", section_code="TUT0101")
    wed = await api.meeting(course_id, term_id, type_code="TUT", section_code="TUT0101", weekday=3)
    other = await api.meeting(course_id, term_id, type_code="TUT", section_code="TUT0102")
    changed = await api.call(
        "PUT",
        f"/courses/{course_id}/meetings:enabled",
        json={
            "meeting_ids": [mon["id"], wed["id"]],
            "enabled": True,
            "other_meeting_ids": [other["id"]],
        },
    )
    assert [(m["id"], m["enabled"]) for m in changed["items"]] == [(other["id"], False)]
    listed = await api.call("GET", f"/terms/{term_id}/sections")
    assert {m["id"]: m["enabled"] for s in listed["items"] for m in s["meetings"]} == {
        mon["id"]: True,
        wed["id"]: True,
        other["id"]: False,
    }


async def test_a_repeated_import_keeps_hidden_sections_and_does_not_duplicate_events(api: Api):
    program_id, term_id, course_id = await api.setup()
    item = {
        "term_id": term_id,
        "type_code": "TUT",
        "section_code": "TUT0101",
        "meetings": [
            {
                "weekday": 2,
                "start_time": "09:00",
                "end_time": "10:00",
                "source_kind": "ics",
                "source_ref": "uid-1:2",
            }
        ],
    }
    url = f"/courses/{course_id}/sections:batch"
    first = await api.call("POST", url, json={"sections": [item]})
    (meeting_id,) = first["created_ids"]
    await api.call(
        "PUT",
        f"/courses/{course_id}/meetings:enabled",
        json={"meeting_ids": [meeting_id], "enabled": False},
    )
    again = await api.call("POST", url, json={"sections": [item]})
    assert again["updated_ids"] == [meeting_id]
    assert [m["enabled"] for m in again["items"][0]["meetings"]] == [False]

    exam = {
        "title": "Midterm",
        "start_at": "2026-02-26T18:30",
        "end_at": "2026-02-26T20:30",
        "course_id": course_id,
        "source_kind": "ics",
        "source_ref": "uid-9",
    }
    url = f"/programs/{program_id}/events:batch"
    made = await api.call("POST", url, json={"events": [exam]})
    # The user's note survives a repeated import, which does not send one.
    await api.call(
        "PATCH", f"/events/{made['created_ids'][0]}", json={"note": "Bring a calculator"}
    )
    redo = await api.call("POST", url, json={"events": [{**exam, "location": "EX 100"}]})
    assert (redo["created_ids"], redo["updated_ids"]) == ([], made["created_ids"])
    events = (await api.call("GET", f"/programs/{program_id}/events"))["items"]
    assert [(e["title"], e["location"]) for e in events] == [("Midterm", "EX 100")]
    one = await api.call("GET", f"/events/{made['created_ids'][0]}")
    assert (one["location"], one["note"]) == ("EX 100", "Bring a calculator")


async def test_the_confirmation_counts_what_leaving_a_term_deletes_by_the_same_rule(
    api: Api, app: FastAPI
):
    program_id, term_id, course_id = await api.setup()
    user_id = (await api.call("GET", "/account/me"))["id"]
    terms = [term_id]
    for name, start, end in (
        ("Summer", "2026-05-11", "2026-08-14"),
        ("Fall", "2026-09-08", "2026-12-18"),
    ):
        made = await api.call(
            "POST",
            f"/programs/{program_id}/terms",
            json={"name": name, "start_date": start, "end_date": end},
        )
        terms.append(made["term"]["id"])
    winter, summer, fall = terms
    await api.call("PUT", f"/courses/{course_id}/terms", json={"term_ids": terms})
    await api.meeting(course_id, summer)
    await api.meeting(course_id, fall)
    # A section left in a term the course is no longer in (what the old after-commit clean-up
    # could leave behind) goes with the next change that leaves a term, and is counted first.
    async with system_ctx(app.state, user_id) as ctx:
        await ctx.run(
            lambda c: c.db.execute(
                delete(AcademicsCourseTerm).where(
                    AcademicsCourseTerm.course_id == course_id, AcademicsCourseTerm.term_id == fall
                )
            )
        )
        await ctx.commit()
    leave = {"term_ids": [winter]}
    preview = await api.call("POST", f"/courses/{course_id}/terms:preview", json=leave)
    assert preview["removed_term_ids"] == [summer]
    assert {"kind": "schedule.meetings", "count": 2} in preview["deleted"]
    await api.call("PUT", f"/courses/{course_id}/terms", json=leave)
    assert (await api.call("GET", f"/courses/{course_id}/sections"))["items"] == []


async def test_deleting_a_term_keeps_the_events_of_courses_that_stay(api: Api):
    program_id, term_id, course_id = await api.setup()
    summer = await api.call(
        "POST",
        f"/programs/{program_id}/terms",
        json={"name": "Summer", "start_date": "2026-05-11", "end_date": "2026-08-14"},
    )
    summer_id = summer["term"]["id"]
    await api.call("PUT", f"/courses/{course_id}/terms", json={"term_ids": [term_id, summer_id]})
    kept = await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Summer quiz",
            "start_at": "2026-06-01T09:00",
            "end_at": "2026-06-01T10:00",
            "course_id": course_id,
            "term_id": summer_id,
        },
    )
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={
            "title": "Summer party",
            "start_at": "2026-06-02T18:00",
            "end_at": "2026-06-02T20:00",
            "term_id": summer_id,
        },
    )
    await api.call("DELETE", f"/terms/{summer_id}")
    events = (await api.call("GET", f"/programs/{program_id}/events"))["items"]
    assert [(e["id"], e["term_id"]) for e in events] == [(kept["id"], None)]


async def test_kinds_skip_sources_and_conflicts_only_name_returned_items(
    api: Api, monkeypatch: pytest.MonkeyPatch
):
    program_id, term_id, course_id = await api.setup()
    await api.meeting(course_id, term_id)
    await api.call(
        "POST",
        f"/programs/{program_id}/events",
        json={"title": "Clash", "start_at": "2026-01-12T10:30", "end_at": "2026-01-12T11:30"},
    )
    both = await api.calendar(program_id, "2026-01-12", "2026-01-13")
    assert [len(o["meta"]["conflicts_with"]) for o in both["items"]] == [1, 1]
    only = await api.calendar(program_id, "2026-01-12", "2026-01-13", kinds=["class"])
    assert [o["meta"]["conflicts_with"] for o in only["items"]] == [[]]

    # Asking only for tasks does not expand the classes or events at all.
    async def must_not_run(*_: object) -> list[object]:
        raise AssertionError("source should be skipped")

    from semestra.modules.schedule.calendar import sources

    monkeypatch.setitem(sources._items, "schedule.meetings", must_not_run)
    monkeypatch.setitem(sources._items, "schedule.events", must_not_run)
    due = await api.calendar(program_id, "2026-01-12", "2026-01-13", kinds=["task"])
    assert due["items"] == []


async def test_ics_sequence_grows_when_a_class_changes(api: Api, clock: Clock):
    program_id, term_id, course_id = await api.setup()
    meeting = await api.meeting(course_id, term_id)

    async def sequence() -> int:
        r = await api.client.get(
            f"/programs/{program_id}/calendar.ics",
            params={"start": "2026-01-12", "end": "2026-01-13"},
        )
        (event,) = Calendar.from_ical(r.content).walk("VEVENT")
        assert event.get("last-modified") is not None
        return int(event.decoded("sequence"))

    before = await sequence()
    clock.advance(seconds=5)
    await api.call(
        "PUT",
        f"/meetings/{meeting['id']}/exceptions/2026-01-12",
        json={"kind": "moved", "new_location": "BA 1130"},
    )
    assert await sequence() > before


def test_only_imports_can_mark_an_exception_as_imported():
    from semestra.modules.schedule.schemas import ExceptionUpsertInput

    # Not offered to the assistant, MCP or the API clients (and ignored from the assistant).
    assert "imported" not in ExceptionUpsertInput.model_json_schema()["properties"]


async def test_section_save_replaces_its_meetings_in_one_change(api: Api):
    _, term_id, course_id = await api.setup()
    section = await api.section(
        course_id,
        term_id,
        recurrence="biweekly",
        anchor_week=2,
        start_week=2,
        meetings=[
            {"weekday": 1, "start_time": "10:00", "end_time": "11:00", "enabled": False},
            {"weekday": 3, "start_time": "10:00", "end_time": "11:00", "enabled": False},
        ],
    )
    mon, wed = section["meetings"]
    url = f"/courses/{course_id}/sections"
    body = {
        "section_id": section["id"],
        "term_id": term_id,
        "section_code": "LEC0201",
        "type_code": "LEC",
        "instructor": "Korst",
        "weeks": {"recurrence": "biweekly", "anchor_week": 2, "start_week": 2},
        "times": [
            {"meeting_id": mon["id"], "weekday": 2, "start_time": "09:00", "end_time": "10:00"},
            {"weekday": 5, "start_time": "09:00", "end_time": "10:00", "location": "BA 1160"},
        ],
    }
    saved = await api.call("PUT", url, json=body)
    # Monday's meeting moves to Tuesday, Wednesday's is deleted, Friday is new and stays off
    # with the rest of the section.
    assert (saved["id"], saved["section_code"], saved["instructor"]) == (
        section["id"],
        "LEC0201",
        "Korst",
    )
    assert [(m["weekday"], m["enabled"]) for m in saved["meetings"]] == [(2, False), (5, False)]
    assert saved["meetings"][0]["id"] == mon["id"]
    assert wed["id"] not in {m["id"] for m in saved["meetings"]}
    # A new section takes a code the course does not have yet in the term.
    new = {**body, "section_id": None, "times": body["times"][1:]}
    err = await api.call("PUT", url, 409, json=new)
    assert err["error"]["code"] == "schedule.section_exists"
    added = await api.call("PUT", url, json={**new, "section_code": "LEC0301"})
    assert [m["enabled"] for m in added["meetings"]] == [True]

    await api.call("DELETE", f"/sections/{section['id']}")
    listed = (await api.call("GET", f"/courses/{course_id}/sections"))["items"]
    assert [s["id"] for s in listed] == [added["id"]]


async def test_section_save_into_a_taken_code_fails_or_merges(api: Api):
    _, term_id, course_id = await api.setup()
    target = await api.section(course_id, term_id, section_code="LEC0101", instructor="")
    source = await api.section(
        course_id,
        term_id,
        section_code="LEC0102",
        instructor="Korst",
        recurrence="biweekly",
        anchor_week=2,
        start_week=2,
        start_time="13:00",
        end_time="14:00",
    )
    tue = source["meetings"][0]
    url = f"/courses/{course_id}/sections"
    body = {
        "section_id": source["id"],
        "term_id": term_id,
        "section_code": "LEC0101",
        "type_code": "LEC",
        "instructor": "Korst",
        "weeks": {"recurrence": "biweekly", "anchor_week": 2, "start_week": 2},
        "times": [
            {
                "meeting_id": tue["id"],
                "weekday": tue["weekday"],
                "start_time": "13:00",
                "end_time": "14:00",
            },
            {"weekday": 5, "start_time": "13:00", "end_time": "14:00"},
        ],
    }
    # Renaming into a code another section has is refused (not a failed write) ...
    err = await api.call("PUT", url, 409, json=body)
    assert err["error"]["code"] == "schedule.section_exists"
    # ... or, asked to, joins it: the times take its weeks, the emptied section goes.
    merged = await api.call("PUT", url, json={**body, "merge": True})
    assert merged["id"] == target["id"]
    assert (merged["recurrence"], merged["instructor"]) == ("weekly", "Korst")
    assert tue["id"] in {m["id"] for m in merged["meetings"]}
    assert len(merged["meetings"]) == 3
    listed = (await api.call("GET", url))["items"]
    assert [s["id"] for s in listed] == [target["id"]]


async def test_merging_a_duplicated_section_does_not_double_its_times(api: Api):
    _, term_id, course_id = await api.setup()
    target = await api.section(course_id, term_id, section_code="LEC0101")
    copy = await api.section(course_id, term_id, section_code="LEC0102")
    mt = copy["meetings"][0]
    merged = await api.call(
        "PUT",
        f"/courses/{course_id}/sections",
        json={
            "section_id": copy["id"],
            "term_id": term_id,
            "section_code": "LEC0101",
            "type_code": "LEC",
            "merge": True,
            "times": [
                {
                    "meeting_id": mt["id"],
                    "weekday": mt["weekday"],
                    "start_time": mt["start_time"],
                    "end_time": mt["end_time"],
                    "location": mt["location"],
                }
            ],
        },
    )
    assert [m["id"] for m in merged["meetings"]] == [m["id"] for m in target["meetings"]]
