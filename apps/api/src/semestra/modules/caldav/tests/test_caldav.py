"""CalDAV for to-do lists (M05 §11), driven the way Apple Reminders drives it: discovery,
PROPFIND of the home and lists, multiget, PUT/DELETE of VTODOs."""

import base64
import hashlib
import plistlib
import xml.etree.ElementTree as ET
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

import defusedxml.ElementTree as SafeET  # pyright: ignore[reportMissingTypeStubs]
import httpx
import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from icalendar import Calendar

import semestra
from semestra.core.jobs import run_periodic
from semestra.modules.caldav import store as caldav_store
from semestra.modules.caldav import vtodo as caldav_vtodo
from semestra.modules.caldav.store import course_for_title
from semestra.modules.caldav.vtodo import OWNED, TaskState, render
from semestra.testing import TEST_ORIGIN, Clock, MakeUser, UserHandle

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]
D = "{DAV:}"
C = "{urn:ietf:params:xml:ns:caldav}"
CS = "{http://calendarserver.org/ns/}"

PROPFIND_LISTS = b"""<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"
  xmlns:cs="http://calendarserver.org/ns/">
  <d:prop><d:displayname/><d:resourcetype/><cs:getctag/>
  <c:supported-calendar-component-set/><d:sync-token/></d:prop>
</d:propfind>"""
PROPFIND_ETAGS = b"""<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>"""


def multiget(*hrefs: str) -> bytes:
    links = "".join(f"<d:href>{h}</d:href>" for h in hrefs)
    return f"""<?xml version="1.0"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>{links}
</c:calendar-multiget>""".encode()


def vtodo(uid: str, title: str, *lines: str) -> bytes:
    body = "\r\n".join(
        [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Apple Inc.//iOS 26.1//EN",
            "BEGIN:VTODO",
            f"UID:{uid}",
            "DTSTAMP:20260115T120000Z",
            f"SUMMARY:{title}",
            *lines,
            "END:VTODO",
            "END:VCALENDAR",
            "",
        ]
    )
    return body.encode()


class Device:
    """A CalDAV client signed in with a connection's password."""

    def __init__(self, app: FastAPI, password: str | None) -> None:
        token = base64.b64encode(f"someone@example.com:{password}".encode()).decode()
        self.headers = {"Authorization": f"Basic {token}", "User-Agent": "iOS/26.1 dataaccessd/1.0"}
        self.client = AsyncClient(transport=ASGITransport(app), base_url=TEST_ORIGIN)

    async def request(self, method: str, path: str, body: bytes = b"", **headers: str) -> Any:
        return await self.client.request(
            method, path, content=body, headers={**self.headers, **headers}
        )

    async def propfind(self, path: str, body: bytes, depth: str = "1") -> ET.Element:
        r = await self.request("PROPFIND", path, body, Depth=depth)
        assert r.status_code == 207, r.text
        return SafeET.fromstring(r.content)

    async def lists(self) -> dict[str, dict[str, Any]]:
        """displayname → href, ctag of each calendar in the home."""
        root = await self.propfind("/caldav/lists/", PROPFIND_LISTS)
        out: dict[str, dict[str, Any]] = {}
        for response in root.iter(f"{D}response"):
            prop = response.find(f"{D}propstat/{D}prop")
            assert prop is not None
            if prop.find(f"{D}resourcetype/{C}calendar") is None:
                continue
            name = prop.findtext(f"{D}displayname")
            assert name
            out[name] = {
                "href": response.findtext(f"{D}href"),
                "ctag": prop.findtext(f"{CS}getctag"),
            }
        return out

    async def todos(self, href: str) -> dict[str, tuple[str, Any]]:
        """SUMMARY → (href, VTODO) of a list, read the way a device syncs: ETags, then multiget."""
        return {str(todo["SUMMARY"]): (h, todo) for h, todo in await self.all_todos(href)}

    async def all_todos(self, href: str) -> list[tuple[str, Any]]:
        root = await self.propfind(href, PROPFIND_ETAGS)
        hrefs = [h for r in root.iter(f"{D}response") if (h := r.findtext(f"{D}href")) != href]
        assert all(h for h in hrefs)
        r = await self.request("REPORT", href, multiget(*[h for h in hrefs if h]), Depth="1")
        assert r.status_code == 207, r.text
        out: list[tuple[str, Any]] = []
        for response in SafeET.fromstring(r.content).iter(f"{D}response"):
            data = response.findtext(f"{D}propstat/{D}prop/{C}calendar-data")
            assert data
            todo = next(iter(Calendar.from_ical(data).walk("VTODO")))
            out.append((str(response.findtext(f"{D}href")), todo))
        return out


@pytest.fixture
async def user(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> UserHandle:
    handle = await make_user()
    await login_as(client, handle)
    return handle


@pytest.fixture
def caldav_on(app: FastAPI) -> None:
    app.state.settings.caldav = True


async def call(client: AsyncClient, method: str, url: str, status: int = 200, **kw: Any) -> Any:
    r = await client.request(method, url, **kw)
    assert r.status_code == status, r.text
    return r.json()


async def setup(client: AsyncClient) -> dict[str, str]:
    program = await call(
        client, "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto"}
    )
    pid = program["id"]
    winter = await call(
        client,
        "POST",
        f"/programs/{pid}/terms",
        json={"name": "Winter 2026", "start_date": "2026-01-06", "end_date": "2026-04-30"},
    )
    course = await call(
        client,
        "POST",
        f"/programs/{pid}/courses",
        json={"title": "Programming", "code": "APS105H1", "term_ids": [winter["term"]["id"]]},
    )
    errands = await call(client, "POST", f"/programs/{pid}/task-lists", json={"name": "Errands"})
    return {"program": pid, "course": course["id"], "errands": errands["id"]}


async def connect(app: FastAPI, client: AsyncClient, pid: str) -> Device:
    created = await call(client, "POST", f"/programs/{pid}/caldav-connections")
    return Device(app, created["password"])


async def tasks(client: AsyncClient, pid: str) -> dict[str, dict[str, Any]]:
    page = await call(client, "GET", f"/programs/{pid}/tasks", params={"completed": "include"})
    return {t["title"]: t for t in page["items"]}


async def test_discovery_and_sign_in(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    device = await connect(app, client, s["program"])

    r = await device.request("PROPFIND", "/.well-known/caldav")
    assert (r.status_code, r.headers["location"]) == (301, "/caldav/")
    principal = (
        b'<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
    )
    root = await device.propfind("/caldav/", principal, depth="0")
    assert root.findtext(f".//{D}current-user-principal/{D}href") == "/caldav/principal/"
    home = (
        b'<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
        b"<d:prop><c:calendar-home-set/><d:getetag/></d:prop></d:propfind>"
    )
    root = await device.propfind("/caldav/principal/", home, depth="0")
    assert root.findtext(f".//{C}calendar-home-set/{D}href") == "/caldav/lists/"
    # Unknown properties are reported missing, not left out.
    assert root.find(f".//{D}status") is not None

    lists = await device.lists()
    assert list(lists) == ["Inbox", "Errands"]

    wrong = Device(app, "not-the-password")
    r = await wrong.request("PROPFIND", "/caldav/")
    assert r.status_code == 401
    assert r.headers["www-authenticate"].startswith("Basic")

    # The device is listed once it has synced; deleting it locks it out.
    state = await call(client, "GET", f"/programs/{s['program']}/caldav-connections")
    [item] = state["items"]
    assert (item["client"], item["last_seen_at"] is not None) == ("ios", True)
    await call(client, "DELETE", f"/caldav-connections/{item['id']}")
    assert (await device.request("PROPFIND", "/caldav/")).status_code == 401


async def test_a_reminder_moved_to_another_programs_account_is_there_once(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    """In the order that loses nothing: written into the new account, then deleted from the old."""
    first = (await setup(client))["program"]
    second = (await call(client, "POST", "/programs", json={"name": "Minor", "timezone": "UTC"}))[
        "id"
    ]
    old, new = await connect(app, client, first), await connect(app, client, second)
    path, text = "/caldav/lists/inbox/ZZ.ics", vtodo("ZZ", "Move me")
    assert (await old.request("PUT", path, text)).status_code == 201
    assert (await new.request("PUT", path, text)).status_code == 201
    assert (await old.request("DELETE", path)).status_code == 204
    assert list(await tasks(client, first)) == []
    assert list(await tasks(client, second)) == ["Move me"]
    # The new one answers to its name and can move back.
    assert (await new.request("GET", path)).status_code == 200
    assert (await old.request("PUT", path, text)).status_code == 201
    assert (await new.request("DELETE", path)).status_code == 204
    assert (list(await tasks(client, first)), list(await tasks(client, second))) == (
        ["Move me"],
        [],
    )


async def test_an_alert_with_two_triggers_is_kept(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    device = await connect(app, client, s["program"])
    alarm = ("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT5M", "TRIGGER:-PT10M", "END:VALARM")
    body = vtodo("A", "Essay", "DUE:20260201T170000Z", *alarm)
    assert (await device.request("PUT", "/caldav/lists/inbox/A.ics", body)).status_code == 201
    got = await device.request("GET", "/caldav/lists/inbox/A.ics")
    assert "TRIGGER:-PT10M" in got.text


async def test_off_unless_turned_on(app: FastAPI, client: AsyncClient, user: UserHandle):
    s = await setup(client)
    state = await call(client, "GET", f"/programs/{s['program']}/caldav-connections")
    assert (state["available"], state["items"]) == (False, [])
    r = await call(client, "POST", f"/programs/{s['program']}/caldav-connections", status=404)
    assert r["error"]["code"] == "caldav.unavailable"
    assert (await client.get("/.well-known/caldav")).status_code == 404
    assert (await client.options("/caldav/")).status_code == 404


async def test_tasks_reach_the_device(
    app: FastAPI, client: AsyncClient, user: UserHandle, clock: Clock, caldav_on: None
):
    s = await setup(client)
    pid = s["program"]
    await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Buy milk", "due_date": "2026-01-20", "priority": "high"},
    )
    await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={
            "title": "Lab report",
            "due_date": "2026-01-20",
            "due_time": "17:00",
            "list_id": s["errands"],
            "notes": "Section 2",
            "location": "BA1160",
        },
    )
    old = await call(client, "POST", f"/programs/{pid}/tasks", json={"title": "Old"})
    await call(client, "POST", f"/tasks/{old['id']}:complete", json={"completed": True})
    device = await connect(app, client, pid)

    lists = await device.lists()
    inbox = await device.todos(lists["Inbox"]["href"])
    assert set(inbox) == {"Buy milk", "Old"}
    milk = inbox["Buy milk"][1]
    assert milk.decoded("DUE").isoformat() == "2026-01-20"  # a date, no time
    assert (int(milk["PRIORITY"]), str(milk["STATUS"])) == (1, "NEEDS-ACTION")
    assert str(inbox["Old"][1]["STATUS"]) == "COMPLETED"

    report = (await device.todos(lists["Errands"]["href"]))["Lab report"][1]
    assert report.decoded("DUE").isoformat() == "2026-01-20T17:00:00-05:00"
    assert (str(report["DESCRIPTION"]), str(report["LOCATION"])) == ("Section 2", "BA1160")
    [alarm] = report.walk("VALARM")
    assert alarm.decoded("TRIGGER") == report.decoded("DUE")
    # An absolute trigger has to say so (the default type is a duration, RFC 5545 §3.8.6.3).
    assert b"TRIGGER;VALUE=DATE-TIME:20260120T220000Z" in alarm.to_ical()

    # Finished more than 30 days ago: no longer sent; the list's ctag changes.
    clock.advance(days=31)
    again = await device.lists()
    assert set(await device.todos(again["Inbox"]["href"])) == {"Buy milk"}
    assert again["Inbox"]["ctag"] != lists["Inbox"]["ctag"]
    assert again["Errands"]["ctag"] == lists["Errands"]["ctag"]


async def test_edits_from_the_device(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    lists = await device.lists()
    inbox = lists["Inbox"]["href"]

    # A new reminder: a course code in the title links the course, like a typed task.
    body = vtodo(
        "AAA-1",
        "APS105 problem set",
        "DUE;TZID=America/Toronto:20260122T090000",
        "PRIORITY:5",
        "LOCATION:EX 100",
        # "The first Monday of every month": a repeat Semestra cannot keep.
        "RRULE:FREQ=MONTHLY;BYDAY=1MO",
        "X-APPLE-SORT-ORDER:12",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "TRIGGER:-PT1H",
        "END:VALARM",
    )
    r = await device.request("PUT", f"{inbox}AAA-1.ics", body, **{"If-None-Match": "*"})
    assert r.status_code == 201
    assert "etag" not in r.headers
    created = (await tasks(client, pid))["APS105 problem set"]
    assert (created["due_date"], created["due_time"]) == ("2026-01-22", "09:00:00")
    assert (created["priority"], created["course_id"], created["list_id"]) == (
        "medium",
        s["course"],
        None,
    )
    assert created["location"] == "EX 100"

    # What Semestra cannot store comes back unchanged, except a repeat it cannot keep (the device
    # then shows that the task does not repeat); Semestra's own fields follow the task.
    await call(
        client, "PATCH", f"/tasks/{created['id']}", json={"title": "APS105 PS1", "flagged": True}
    )
    href, todo = (await device.todos(inbox))["APS105 PS1"]
    assert href == f"{inbox}AAA-1.ics"
    assert str(todo["UID"]) == "AAA-1"
    assert "RRULE" not in todo
    assert str(todo["X-APPLE-SORT-ORDER"]) == "12"
    triggers = sorted(str(a["TRIGGER"].to_ical().decode()) for a in todo.walk("VALARM"))
    assert triggers == ["-PT1H", "20260122T140000Z"]

    # Ticked off and moved to another list on the device: course and flag stay.
    moved = vtodo(
        "AAA-1", "APS105 PS1", "STATUS:COMPLETED", "COMPLETED:20260115T130000Z", "PRIORITY:1"
    )
    r = await device.request("PUT", f"{lists['Errands']['href']}AAA-1.ics", moved)
    assert r.status_code == 204
    r = await device.request("DELETE", f"{inbox}AAA-1.ics")
    assert r.status_code == 404  # already moved
    after = (await tasks(client, pid))["APS105 PS1"]
    assert after["completed_at"] is not None
    assert after["list_id"] == s["errands"]
    assert (after["course_id"], after["flagged"], after["priority"]) == (s["course"], True, "high")
    assert after["due_date"] is None

    # MOVE between lists changes only the list.
    href = f"{lists['Errands']['href']}AAA-1.ics"
    back = f"{TEST_ORIGIN}{inbox}AAA-1.ics"
    assert (await device.request("MOVE", href, Destination="http://[bad")).status_code == 403
    assert (await device.request("MOVE", href, Destination=back)).status_code == 201
    after = (await tasks(client, pid))["APS105 PS1"]
    assert (after["list_id"], after["course_id"]) == (None, s["course"])
    assert set(await device.todos(lists["Errands"]["href"])) == set()
    r = await device.request("MOVE", f"{inbox}AAA-1.ics", Destination=f"{TEST_ORIGIN}{href}")
    assert r.status_code == 201

    # A stale ETag is refused; deleting removes the task.
    r = await device.request("PUT", href, moved, **{"If-Match": '"stale"'})
    assert r.status_code == 412
    etag = (await device.request("GET", href)).headers["etag"]
    assert (await device.request("DELETE", href, **{"If-Match": etag})).status_code == 204
    assert "APS105 PS1" not in await tasks(client, pid)


async def test_repeats_both_ways(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None, clock: Clock
):
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]

    # A weekly reminder from the device repeats in Semestra, its end date kept.
    body = vtodo(
        "R-1",
        "Reading",
        "DTSTART;TZID=America/Toronto:20260116T170000",
        "DUE;TZID=America/Toronto:20260116T170000",
        "RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20260320T035959Z",
    )
    assert (await device.request("PUT", f"{inbox}R-1.ics", body)).status_code == 201
    task = (await tasks(client, pid))["Reading"]
    assert task["repeat"] == {
        "frequency": "weekly",
        "interval": 1,
        "weekdays": [],
        "until": "2026-03-19",
    }

    # Completed in Semestra: the device sees this one done, without a repeat, and the next one.
    await call(client, "POST", f"/tasks/{task['id']}:complete", json={})
    todos = sorted(await device.all_todos(inbox), key=lambda t: str(t[1]["STATUS"]))
    [(done_href, done), (next_href, following)] = todos
    assert (done_href, str(done["STATUS"]), "RRULE" in done) == (
        f"{inbox}R-1.ics",
        "COMPLETED",
        False,
    )
    assert str(following["STATUS"]) == "NEEDS-ACTION"
    # In the Program's time zone, so the device repeats it at 17:00 across daylight saving time.
    assert following.decoded("DUE").isoformat() == "2026-01-23T17:00:00-05:00"
    assert following["DUE"].to_ical() == b"20260123T170000"
    assert following["DUE"].params["TZID"] == "America/Toronto"
    assert following.decoded("DTSTART") == following.decoded("DUE")
    assert following["RRULE"].to_ical() == b"FREQ=WEEKLY;UNTIL=20260320T035959Z"
    page = await call(client, "GET", f"/programs/{pid}/tasks")
    [open_one] = page["items"]
    await call(
        client,
        "PATCH",
        f"/tasks/{open_one['id']}",
        json={"course_id": s["course"], "flagged": True},
    )

    # Completed on the device the way Reminders does it: a finished copy under a new UID, and
    # the repeating one moved on to its next date. Nothing more is made in Semestra.
    copy = vtodo(
        "R-2",
        "Reading",
        "DUE;TZID=America/Toronto:20260123T170000",
        "STATUS:COMPLETED",
        "COMPLETED:20260123T120000Z",
    )
    assert (await device.request("PUT", f"{inbox}R-2.ics", copy)).status_code == 201
    moved_on = vtodo(
        str(following["UID"]),
        "Reading",
        "DTSTART;TZID=America/Toronto:20260130T170000",
        "DUE;TZID=America/Toronto:20260130T170000",
        "RRULE:FREQ=WEEKLY;UNTIL=20260320T035959Z",
    )
    assert (await device.request("PUT", next_href, moved_on)).status_code == 204
    page = await call(client, "GET", f"/programs/{pid}/tasks", params={"completed": "include"})
    rows = sorted(
        (t["due_date"], t["completed_at"] is not None, t["repeat"] is not None)
        for t in page["items"]
    )
    assert rows == [
        ("2026-01-16", True, False),
        ("2026-01-23", True, False),
        ("2026-01-30", False, True),
    ]
    # The finished copy is that occurrence: it keeps the course and flag of the repeat.
    [copied] = [t for t in page["items"] if t["due_date"] == "2026-01-23"]
    assert (copied["course_id"], copied["flagged"]) == (s["course"], True)

    # An old copy of the first one written back (not synced since): it opens again, as written,
    # but the repeat goes on only in the latest task.
    stale = vtodo(
        "R-1",
        "Reading",
        "DTSTART;TZID=America/Toronto:20260116T170000",
        "DUE;TZID=America/Toronto:20260116T170000",
        "RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=20260320T035959Z",
    )
    assert (await device.request("PUT", f"{inbox}R-1.ics", stale)).status_code == 204
    page = await call(client, "GET", f"/programs/{pid}/tasks", params={"completed": "include"})
    assert sorted(
        (t["due_date"], t["completed_at"] is not None, t["repeat"] is not None)
        for t in page["items"]
    ) == [
        ("2026-01-16", False, False),
        ("2026-01-23", True, False),
        ("2026-01-30", False, True),
    ]


async def test_a_reminder_due_next_term_stays_on_the_device(
    app: FastAPI,
    client: AsyncClient,
    user: UserHandle,
    login_as: LoginAs,
    clock: Clock,
    caldav_on: None,
):
    """In December a reminder due in January (next term, no course) is written to the inbox:
    it reads back, so the device keeps it (M05 §11)."""
    s = await setup(client)
    pid = s["program"]
    await call(
        client,
        "POST",
        f"/programs/{pid}/terms",
        json={"name": "Fall 2025", "start_date": "2025-09-02", "end_date": "2025-12-20"},
    )
    clock.now = datetime(2025, 12, 10, 17, 0, tzinfo=UTC)
    await login_as(client, user)
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    body = vtodo("RENT-1", "Pay rent", "DUE;VALUE=DATE:20260110")
    r = await device.request("PUT", f"{inbox}RENT-1.ics", body, **{"If-None-Match": "*"})
    assert r.status_code == 201
    assert set(await device.todos(inbox)) == {"Pay rent"}


async def test_semestra_tasks_edited_on_the_device(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    pid = s["program"]
    task = await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Read", "priority": "low", "course_id": s["course"]},
    )
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    href, _ = (await device.todos(inbox))["Read"]
    assert href == f"{inbox}{task['id']}.ics"
    r = await device.request("PUT", href, vtodo(task["id"], "Read ch. 3", "PRIORITY:1"))
    assert r.status_code == 204
    after = (await tasks(client, pid))["Read ch. 3"]
    assert (after["priority"], after["course_id"]) == ("high", s["course"])


async def test_assessment_tasks(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    pid = s["program"]
    await call(
        client,
        "POST",
        f"/courses/{s['course']}/assessments",
        json={"title": "Lab 1", "due_date": "2026-02-10", "due_time": "10:00"},
    )
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    href, todo = (await device.todos(inbox))["APS105H1 · Lab 1"]
    uid = str(todo["UID"])

    # A new title is ignored; a new due date moves the assessment; ticking it off works.
    body = vtodo(uid, "Lab one", "DUE;TZID=America/Toronto:20260212T100000", "STATUS:COMPLETED")
    assert (await device.request("PUT", href, body)).status_code == 204
    task = (await tasks(client, pid))["APS105H1 · Lab 1"]
    assert (task["due_date"], task["completed_at"] is not None) == ("2026-02-12", True)
    gradebook = await call(client, "GET", f"/courses/{s['course']}/assessments")
    [lab] = gradebook["items"]
    assert lab["due_date"] == "2026-02-12"
    # It goes with the assessment, not on its own.
    assert (await device.request("DELETE", href)).status_code == 403
    assert "APS105H1 · Lab 1" in await tasks(client, pid)


async def test_bad_requests(app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None):
    s = await setup(client)
    device = await connect(app, client, s["program"])
    inbox = (await device.lists())["Inbox"]["href"]
    assert (await device.request("PUT", f"{inbox}x.ics", b"not ical")).status_code == 400
    event = vtodo("E", "x").replace(b"VTODO", b"VEVENT")
    assert (await device.request("PUT", f"{inbox}x.ics", event)).status_code == 400
    bomb = (
        b'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaa">]>'
        b'<d:propfind xmlns:d="DAV:">&a;</d:propfind>'
    )
    assert (await device.request("PROPFIND", inbox, bomb)).status_code == 400
    assert (await device.request("MKCOL", "/caldav/lists/new/")).status_code == 403
    assert (await device.request("DELETE", inbox)).status_code == 403
    assert (
        await device.request("PROPFIND", "/caldav/lists/nope/", PROPFIND_ETAGS)
    ).status_code == 404


async def test_setup_profile(
    app: FastAPI, client: AsyncClient, user: UserHandle, clock: Clock, caldav_on: None
):
    s = await setup(client)
    created = await call(client, "POST", f"/programs/{s['program']}/caldav-connections")
    anonymous = AsyncClient(transport=ASGITransport(app), base_url=TEST_ORIGIN)
    path = created["setup"]["url"].removeprefix(TEST_ORIGIN)
    r = await anonymous.get(path)
    assert r.status_code == 200
    [account] = plistlib.loads(r.content)["PayloadContent"]
    assert account["CalDAVPassword"] == created["password"]
    assert account["CalDAVPrincipalURL"] == f"{TEST_ORIGIN}/caldav/principal/"
    clock.advance(minutes=16)
    assert (await anonymous.get(path)).status_code == 404

    # The password is shown only when the connection is made; a new link needs it.
    state = await call(client, "GET", f"/programs/{s['program']}/caldav-connections")
    assert "password" not in state["items"][0]
    url = f"/caldav-connections/{created['id']}/setup-link"
    await call(client, "POST", url, json={"password": "wrong"}, status=404)
    link = await call(client, "POST", url, json={"password": created["password"]})
    assert (await anonymous.get(link["url"].removeprefix(TEST_ORIGIN))).status_code == 200

    # Setting the device up again gives it a new password; the old one stops working.
    device = Device(app, created["password"])
    await device.lists()
    reset = await call(client, "POST", f"/caldav-connections/{created['id']}:reset")
    assert reset["password"] != created["password"]
    assert (await device.request("PROPFIND", "/caldav/")).status_code == 401
    assert (await Device(app, reset["password"]).request("PROPFIND", "/caldav/")).status_code == 207


def _md5(text: str) -> str:
    return hashlib.md5(text.encode(), usedforsecurity=False).hexdigest()


def nonce_of(header: str) -> str:
    return header.split('nonce="', 1)[1].split('"', 1)[0]


def apple_digest(account: dict[str, Any], method: str, uri: str, nonce: str, cnonce: str) -> str:
    """`Authorization: Digest …` the way Apple's CFNetwork signs a request (RFC 7616, MD5)."""
    user, password = account["CalDAVUsername"], account["CalDAVPassword"]
    ha1 = _md5(f"{user}:Semestra:{password}")
    response = _md5(f"{ha1}:{nonce}:00000001:{cnonce}:auth:{_md5(f'{method}:{uri}')}")
    return (
        f'Digest username="{user}", realm="Semestra", nonce="{nonce}", uri="{uri}", '
        f'qop=auth, nc=00000001, cnonce="{cnonce}", response="{response}", algorithm=MD5'
    )


async def test_plain_http_signs_in_with_digest(
    app: FastAPI, client: AsyncClient, user: UserHandle, clock: Clock, caldav_on: None
):
    """Apple devices send no Basic password over http, so a server without https offers Digest
    (macOS: "Cancelling authentication challenge for insecure connection using basic")."""
    origin = "http://localhost:8066"
    app.state.settings.public_api_origin = origin
    s = await setup(client)
    created = await call(client, "POST", f"/programs/{s['program']}/caldav-connections")
    anonymous = AsyncClient(transport=ASGITransport(app), base_url=origin)

    # What the server supports is answered before signing in.
    r = await anonymous.options("/caldav/principal/")
    assert r.status_code == 200
    assert "calendar-access" in r.headers["dav"]
    r = await anonymous.request("PROPFIND", "/caldav/principal/")
    assert r.status_code == 401
    assert [v.split()[0] for v in r.headers.get_list("www-authenticate")] == ["Digest", "Basic"]

    # The account the profile sets up signs in with Digest.
    profile = await anonymous.get(created["setup"]["url"].removeprefix(origin))
    [account] = plistlib.loads(profile.content)["PayloadContent"]
    assert account["CalDAVUseSSL"] is False
    sent: list[str] = []

    async def keep(request: httpx.Request) -> None:
        sent.append(request.headers.get("authorization", ""))

    device = AsyncClient(
        transport=ASGITransport(app),
        base_url=origin,
        auth=httpx.DigestAuth(account["CalDAVUsername"], account["CalDAVPassword"]),
        event_hooks={"request": [keep]},
    )
    principal = b'<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>'
    r = await device.request("PROPFIND", "/caldav/principal/", content=principal)
    assert r.status_code == 207
    signed = sent[-1]
    assert signed.startswith("Digest ")
    lists = await device.request("PROPFIND", "/caldav/lists/", content=PROPFIND_LISTS)
    assert b"Inbox" in lists.content

    wrong = AsyncClient(
        transport=ASGITransport(app),
        base_url=origin,
        auth=httpx.DigestAuth(account["CalDAVUsername"], "not-the-password"),
    )
    assert (await wrong.request("PROPFIND", "/caldav/principal/")).status_code == 401
    for uri, made_up in (("http://[bad", "n"), ("/caldav/principal/", "1.é")):
        unreadable = apple_digest(account, "PROPFIND", uri, made_up, "c").encode("latin-1")
        r = await anonymous.request(
            "PROPFIND", "/caldav/principal/", headers={b"Authorization": unreadable}
        )
        assert r.status_code == 401

    # Apple devices reuse the nonce for every request, each at nc=1 with a new cnonce.
    first = await anonymous.request("PROPFIND", "/caldav/principal/")
    nonce = nonce_of(first.headers.get_list("www-authenticate")[0])
    for cnonce in ("a1", "b2"):
        apple = apple_digest(account, "PROPFIND", "/caldav/principal/", nonce, cnonce)
        r = await anonymous.request(
            "PROPFIND", "/caldav/principal/", content=principal, headers={"Authorization": apple}
        )
        assert r.status_code == 207

    # An overheard request cannot be sent again: the device just signs in afresh.
    replay = await anonymous.request(
        "PROPFIND", "/caldav/principal/", content=principal, headers={"Authorization": signed}
    )
    assert replay.status_code == 401
    assert "stale=true" in replay.headers.get_list("www-authenticate")[0]

    # A response made for one address does not open another.
    elsewhere = await anonymous.request(
        "PROPFIND", "/caldav/lists/", headers={"Authorization": signed}
    )
    assert elsewhere.status_code == 401

    # An old nonce is answered as stale, so the device signs in again without asking the user.
    clock.advance(minutes=11)
    r = await anonymous.request(
        "PROPFIND", "/caldav/principal/", content=principal, headers={"Authorization": signed}
    )
    assert r.status_code == 401
    assert "stale=true" in r.headers.get_list("www-authenticate")[0]
    assert (await device.request("PROPFIND", "/caldav/principal/")).status_code == 207


async def test_unused_connections_go_after_a_day(
    app: FastAPI, client: AsyncClient, user: UserHandle, clock: Clock, caldav_on: None
):
    s = await setup(client)
    used = await connect(app, client, s["program"])
    await call(client, "POST", f"/programs/{s['program']}/caldav-connections")
    await used.lists()
    clock.advance(hours=25)
    await run_periodic(app.state, "caldav.cleanup")
    state = await call(client, "GET", f"/programs/{s['program']}/caldav-connections")
    assert [item["client"] for item in state["items"]] == ["ios"]


def test_course_codes_in_titles():
    class Course:
        def __init__(self, id: str, code: str | None) -> None:
            self.id, self.code = id, code

    courses: Any = [Course("a", "MAT135H1"), Course("b", "MAT135H5"), Course("c", "APS105H1")]
    assert course_for_title("aps 105 lab", courses) == "c"
    assert course_for_title("MAT135 quiz", courses) is None  # two courses start with it
    assert course_for_title("MAT135H5作业", courses) == "b"
    assert course_for_title("call mom", courses) is None


async def test_a_reminder_past_its_repeat_end_lands_without_the_repeat(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None, clock: Clock
):
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    body = vtodo(
        "R-9",
        "Reading",
        "DUE;TZID=America/Toronto:20260327T170000",
        "RRULE:FREQ=WEEKLY;UNTIL=20260320T035959Z",
    )
    assert (await device.request("PUT", f"{inbox}R-9.ics", body)).status_code == 201
    assert (await tasks(client, pid))["Reading"]["repeat"] is None


async def test_a_reminder_moved_past_its_repeat_end_comes_in_whole(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None, clock: Clock
):
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]

    def put(due: str, until: str) -> bytes:
        return vtodo(
            "R-8",
            "Reading",
            f"DUE;TZID=America/Toronto:{due}T170000",
            f"RRULE:FREQ=WEEKLY;UNTIL={until}",
        )

    assert (
        await device.request("PUT", f"{inbox}R-8.ics", put("20260116", "20260131T045959Z"))
    ).status_code == 201
    # Moved past the end together with a later end: both land.
    assert (
        await device.request("PUT", f"{inbox}R-8.ics", put("20260206", "20260228T045959Z"))
    ).status_code == 204
    task = (await tasks(client, pid))["Reading"]
    assert (task["due_date"], task["repeat"]["until"]) == ("2026-02-06", "2026-02-27")
    # Moved past an end it keeps: the repeat is over.
    assert (
        await device.request("PUT", f"{inbox}R-8.ics", put("20260306", "20260228T045959Z"))
    ).status_code == 204
    task = (await tasks(client, pid))["Reading"]
    assert (task["due_date"], task["repeat"]) == ("2026-03-06", None)


async def test_a_month_end_repeat_reaches_the_device_in_the_same_form(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None, clock: Clock
):
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    body = vtodo(
        "R-7",
        "Rent",
        "DTSTART;VALUE=DATE:20260131",
        "DUE;VALUE=DATE:20260131",
        "RRULE:FREQ=MONTHLY",
    )
    assert (await device.request("PUT", f"{inbox}R-7.ics", body)).status_code == 201
    [(href, todo)] = await device.all_todos(inbox)
    assert todo["RRULE"].to_ical() == b"FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"
    # Moved on by the device to Feb 28, the next date in that form: it keeps returning to the 31st.
    moved_on = vtodo(
        "R-7",
        "Rent",
        "DTSTART;VALUE=DATE:20260228",
        "DUE;VALUE=DATE:20260228",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1",
    )
    assert (await device.request("PUT", href, moved_on)).status_code == 204
    task = (await tasks(client, pid))["Rent"]
    await call(client, "POST", f"/tasks/{task['id']}:complete", json={})
    assert (await tasks(client, pid))["Rent"]["due_date"] == "2026-03-31"


def test_text_kept_before_location_was_owned_takes_the_task_location():
    # Stored before Semestra owned LOCATION: the device's location is still in the kept text.
    kept = vtodo("R-6", "Exam", "LOCATION:EX 100").decode()
    now = datetime(2026, 2, 1, tzinfo=UTC)

    def location_of(location: str | None) -> list[str]:
        task = TaskState(
            title="Exam",
            notes="",
            location=location,
            due_date=None,
            due_time=None,
            priority="none",
            repeat_rule=None,
            completed_at=None,
            updated_at=now,
            created_at=now,
        )
        text = render(task, "R-6", kept, ZoneInfo("UTC")).decode()
        return [
            line.removeprefix("LOCATION:")
            for line in text.splitlines()
            if line.startswith("LOCATION:")
        ]

    assert location_of("BA1160") == ["BA1160"]
    assert location_of(None) == []


async def test_every_owned_property_moves_the_etag(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    """ETags are remembered by what the text is made of (M05 §11): every change to a property
    Semestra writes must still reach the device as a new ETag, for the member and for its list's
    ctag."""
    s = await setup(client)
    pid = s["program"]
    task = await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Lab report", "due_date": "2026-01-20", "due_time": "17:00"},
    )
    device = await connect(app, client, pid)
    inbox = (await device.lists())["Inbox"]["href"]
    href = f"{inbox}{task['id']}.ics"
    # Task changes and the properties `vtodo` rewrites for them.
    changes: list[tuple[set[str], str, dict[str, Any]]] = [
        ({"SUMMARY"}, "PATCH", {"title": "Lab report 2"}),
        ({"DESCRIPTION"}, "PATCH", {"notes": "Section 3"}),
        ({"LOCATION"}, "PATCH", {"location": "BA1200"}),
        ({"DUE"}, "PATCH", {"due_time": "18:00"}),
        ({"PRIORITY"}, "PATCH", {"priority": "low"}),
        ({"STATUS", "COMPLETED", "PERCENT-COMPLETE"}, "complete", {"completed": True}),
        ({"STATUS", "COMPLETED", "PERCENT-COMPLETE"}, "complete", {"completed": False}),
        ({"DTSTART", "RRULE"}, "PATCH", {"repeat": {"frequency": "weekly", "interval": 1}}),
        # Any change stamps the text; a flag is not in it otherwise.
        ({"DTSTAMP", "LAST-MODIFIED"}, "PATCH", {"flagged": True}),
    ]
    assert set().union(*(props for props, _, _ in changes)) == set(OWNED)

    async def read() -> tuple[str, bytes, str]:
        r = await device.request("GET", href)
        assert r.status_code == 200, r.text
        return r.headers["etag"], r.content, (await device.lists())["Inbox"]["ctag"]

    before = await read()
    assert await read() == before
    for prop, how, body in changes:
        if how == "complete":
            await call(client, "POST", f"/tasks/{task['id']}:complete", json=body)
        else:
            await call(client, "PATCH", f"/tasks/{task['id']}", json=body)
        after = await read()
        assert after[1] != before[1], prop
        assert after[0] != before[0], prop
        assert after[2] != before[2], prop
        before = after


async def _release(
    monkeypatch: pytest.MonkeyPatch, version: str, render: Callable[..., bytes] | None = None
) -> None:
    """Start the next release: another version, maybe another way of writing VTODOs, and a new
    process (nothing remembered from the old one)."""
    monkeypatch.setattr(semestra, "__version__", version)
    monkeypatch.setattr(caldav_store, "_ETAGS", caldav_store._Etags())
    if render is not None:
        monkeypatch.setattr(caldav_vtodo, "render", render)


async def _one_task(app: FastAPI, client: AsyncClient) -> tuple[Device, str, bytes]:
    s = await setup(client)
    pid = s["program"]
    task = await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Lab report", "due_date": "2026-01-20"},
    )
    device = await connect(app, client, pid)
    href = f"{(await device.lists())['Inbox']['href']}{task['id']}.ics"
    edit = vtodo(task["id"], "Lab report v2", "DUE;VALUE=DATE:20260120")
    return device, href, edit


async def test_a_release_that_writes_the_same_text_keeps_etags(
    app: FastAPI,
    client: AsyncClient,
    user: UserHandle,
    caldav_on: None,
    monkeypatch: pytest.MonkeyPatch,
):
    """The ETag changes only when the text the device gets does (M05 §11): after a release
    that writes VTODOs the same way, an edit the device made against the old ETag still saves."""
    device, href, edit = await _one_task(app, client)
    before = await device.request("GET", href)
    ctag = (await device.lists())["Inbox"]["ctag"]

    await _release(monkeypatch, "99.0.0")
    after = await device.request("GET", href)
    assert after.content == before.content
    assert after.headers["etag"] == before.headers["etag"]
    assert (await device.lists())["Inbox"]["ctag"] == ctag
    r = await device.request("PUT", href, edit, **{"If-Match": before.headers["etag"]})
    assert r.status_code == 204, r.text


async def test_a_release_that_writes_other_text_moves_etags(
    app: FastAPI,
    client: AsyncClient,
    user: UserHandle,
    caldav_on: None,
    monkeypatch: pytest.MonkeyPatch,
):
    """A release that writes VTODOs differently gives new ETags and ctags, so devices read the
    new text, and an edit made against the old text is refused for the device to read it first."""
    device, href, edit = await _one_task(app, client)
    before = await device.request("GET", href)
    ctag = (await device.lists())["Inbox"]["ctag"]

    old = caldav_vtodo.render

    def render(*args: Any) -> bytes:
        return old(*args).replace(b"\r\nSUMMARY:", b"\r\nX-NEW:1\r\nSUMMARY:")

    await _release(monkeypatch, "99.0.0", render)
    after = await device.request("GET", href)
    assert after.content != before.content
    assert after.headers["etag"] != before.headers["etag"]
    assert (await device.lists())["Inbox"]["ctag"] != ctag
    r = await device.request("PUT", href, edit, **{"If-Match": before.headers["etag"]})
    assert r.status_code == 412


A = "{http://apple.com/ns/ical/}"


def mkcalendar(name: str, color: str, component: str = "VTODO") -> bytes:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<B:mkcalendar xmlns:B="urn:ietf:params:xml:ns:caldav">
  <A:set xmlns:A="DAV:"><A:prop>
    <D:calendar-order xmlns:D="http://apple.com/ns/ical/">3</D:calendar-order>
    <B:supported-calendar-component-set>
      <B:comp name="{component}"/>
    </B:supported-calendar-component-set>
    <D:calendar-color xmlns:D="http://apple.com/ns/ical/">{color}</D:calendar-color>
    <A:displayname>{name}</A:displayname>
  </A:prop></A:set>
</B:mkcalendar>""".encode()


def proppatch(*props: str, remove: tuple[str, ...] = ()) -> bytes:
    removing = f"<A:remove><A:prop>{''.join(remove)}</A:prop></A:remove>" if remove else ""
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<A:propertyupdate xmlns:A="DAV:" xmlns:D="http://apple.com/ns/ical/">
  <A:set><A:prop>{"".join(props)}</A:prop></A:set>{removing}
</A:propertyupdate>""".encode()


def statuses(r: Any) -> dict[str, int]:
    assert r.status_code == 207, r.text
    out: dict[str, int] = {}
    for stat in SafeET.fromstring(r.content).iter(f"{D}propstat"):
        code = int(str(stat.findtext(f"{D}status")).split()[1])
        prop = stat.find(f"{D}prop")
        assert prop is not None
        out.update(dict.fromkeys((p.tag for p in prop), code))
    return out


async def task_lists(client: AsyncClient, pid: str) -> dict[str, dict[str, Any]]:
    page = await call(client, "GET", f"/programs/{pid}/task-lists")
    return {x["name"]: x for x in page["items"]}


async def list_props(device: Device, href: str) -> dict[str, str | None]:
    body = (
        b'<d:propfind xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/"><d:prop>'
        b"<d:displayname/><a:calendar-color/><a:calendar-order/></d:prop></d:propfind>"
    )
    root = await device.propfind(href, body, depth="0")
    prop = root.find(f"{D}response/{D}propstat/{D}prop")
    assert prop is not None
    return {p.tag: p.text for p in prop}


async def test_lists_made_and_changed_on_the_device(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    """Reminders makes a list with MKCALENDAR at a path it chooses, renames and recolors lists
    with PROPPATCH, and keeps properties Semestra has no field for (M05 §11)."""
    s = await setup(client)
    pid = s["program"]
    device = await connect(app, client, pid)
    other = await connect(app, client, pid)

    href = "/caldav/lists/2B13B9B9-1229-4714-9E2C-BC635F6FE906/"
    r = await device.request("MKCALENDAR", href, mkcalendar("Groceries", "#1E59CDFF"))
    assert r.status_code == 201, r.text
    # A Program-wide list in a palette color; the device finds it where it made it.
    made = await task_lists(client, pid)
    assert (made["Groceries"]["term_id"], made["Groceries"]["color"]) == (None, "subject-8")
    assert (await other.lists())["Groceries"]["href"] == href
    assert await list_props(other, href) == {
        f"{D}displayname": "Groceries",
        f"{A}calendar-color": "#1e59cd",
        f"{A}calendar-order": "2",  # asked for 3: after Errands, the last Program-wide list
    }
    r = await device.request("PUT", f"{href}milk.ics", vtodo("milk-1", "Milk"))
    assert r.status_code == 201
    assert (await tasks(client, pid))["Milk"]["list_id"] == made["Groceries"]["id"]
    assert (
        await device.request("MKCALENDAR", href, mkcalendar("Again", "#000000"))
    ).status_code == 405
    taken = await device.request("MKCALENDAR", "/caldav/lists/X/", mkcalendar("Errands", "#000000"))
    assert taken.status_code == 409
    events = await device.request(
        "MKCALENDAR", "/caldav/lists/Y/", mkcalendar("Cal", "#000000", "VEVENT")
    )
    assert events.status_code == 403

    # Renaming and recoloring a list changes it in Semestra.
    errands = (await device.lists())["Errands"]["href"]
    r = await device.request(
        "PROPPATCH",
        errands,
        proppatch(
            "<A:displayname>Chores</A:displayname>",
            "<D:calendar-color>#FF2968FF</D:calendar-color>",
        ),
    )
    assert statuses(r) == {f"{D}displayname": 200, f"{A}calendar-color": 200}
    row = (await task_lists(client, pid))["Chores"]
    assert (row["id"], row["color"]) == (s["errands"], "#ff2968")

    # All or nothing: a taken name fails the request and leaves the color.
    r = await device.request(
        "PROPPATCH",
        errands,
        proppatch(
            "<A:displayname>Groceries</A:displayname>",
            "<D:calendar-color>#000000</D:calendar-color>",
        ),
    )
    assert statuses(r) == {f"{D}displayname": 409, f"{A}calendar-color": 424}
    assert (await task_lists(client, pid))["Chores"]["color"] == "#ff2968"

    # Moving a list on the device moves it in the app, and the app's order reaches devices.
    r = await device.request("PROPPATCH", href, proppatch("<D:calendar-order>1</D:calendar-order>"))
    assert statuses(r) == {f"{A}calendar-order": 200}
    assert list(await task_lists(client, pid)) == ["Groceries", "Chores"]
    assert list(await other.lists()) == ["Inbox", "Groceries", "Chores"]
    await call(
        client,
        "PUT",
        f"/programs/{pid}/task-list-order",
        json={"list_ids": [s["errands"], made["Groceries"]["id"]]},
    )
    assert (await list_props(other, href))[f"{A}calendar-order"] == "2"

    # The inbox keeps its name and its place; its color is kept for every device.
    inbox = (await device.lists())["Inbox"]["href"]
    before = (await other.lists())["Inbox"]["ctag"]
    r = await device.request("PROPPATCH", inbox, proppatch("<A:displayname>Mine</A:displayname>"))
    assert statuses(r) == {f"{D}displayname": 403}
    r = await device.request(
        "PROPPATCH",
        inbox,
        proppatch(
            "<D:calendar-color>#34C759FF</D:calendar-color>",
            "<D:calendar-order>7</D:calendar-order>",
        ),
    )
    assert statuses(r) == {f"{A}calendar-color": 424, f"{A}calendar-order": 403}
    r = await device.request(
        "PROPPATCH",
        inbox,
        proppatch(
            "<D:calendar-color>#34C759FF</D:calendar-color>",
            "<D:calendar-order>0</D:calendar-order>",
        ),
    )
    assert statuses(r) == {f"{A}calendar-color": 200, f"{A}calendar-order": 200}
    assert await list_props(other, inbox) == {
        f"{D}displayname": "Inbox",
        f"{A}calendar-color": "#34C759FF",
        f"{A}calendar-order": "0",
    }
    # What the calendar shows is in its ctag, so devices read it again.
    assert (await other.lists())["Inbox"]["ctag"] != before
    r = await device.request("PROPPATCH", inbox, proppatch(remove=("<D:calendar-color/>",)))
    assert statuses(r) == {f"{A}calendar-color": 200}
    assert f"{A}calendar-color" not in await list_props(other, inbox)
    r = await device.request("PROPPATCH", inbox, proppatch("<A:resourcetype/>"))
    assert statuses(r) == {f"{D}resourcetype": 403}

    # Removing a list removes its tasks; the inbox stays.
    assert (await device.request("DELETE", href)).status_code == 204
    assert list(await task_lists(client, pid)) == ["Chores"]
    assert "Milk" not in await tasks(client, pid)
    assert list(await other.lists()) == ["Inbox", "Chores"]


async def test_removing_a_list_on_the_device_keeps_what_the_device_never_showed(
    app: FastAPI,
    client: AsyncClient,
    user: UserHandle,
    login_as: LoginAs,
    clock: Clock,
    caldav_on: None,
):
    """A device deletes the to-dos it showed; the list's others (another term's, finished more
    than 30 days ago) move to the inbox, as when the list is deleted in the app (M05 §11)."""
    s = await setup(client)
    pid = s["program"]
    fall = await call(
        client,
        "POST",
        f"/programs/{pid}/terms",
        json={"name": "Fall 2025", "start_date": "2025-09-02", "end_date": "2025-12-20"},
    )
    old_course = await call(
        client,
        "POST",
        f"/programs/{pid}/courses",
        json={"title": "Calculus", "code": "MAT186H1", "term_ids": [fall["term"]["id"]]},
    )
    errands = {"list_id": s["errands"]}
    await call(
        client,
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Last term", "course_id": old_course["id"], **errands},
    )
    done = await call(client, "POST", f"/programs/{pid}/tasks", json={"title": "Done", **errands})
    await call(client, "POST", f"/tasks/{done['id']}:complete", json={"completed": True})
    await call(client, "POST", f"/programs/{pid}/tasks", json={"title": "Visible", **errands})
    clock.advance(days=31)
    await login_as(client, user)
    device = await connect(app, client, pid)
    href = (await device.lists())["Errands"]["href"]
    assert set(await device.todos(href)) == {"Visible"}

    assert (await device.request("DELETE", href)).status_code == 204
    assert "Errands" not in await task_lists(client, pid)
    left = await tasks(client, pid)
    assert set(left) == {"Last term", "Done"}
    assert {t["list_id"] for t in left.values()} == {None}


async def test_a_due_date_out_of_range_is_refused_and_the_list_goes_on(
    app: FastAPI, client: AsyncClient, user: UserHandle, caldav_on: None
):
    s = await setup(client)
    device = await connect(app, client, s["program"])
    for uid, due in (("A", "DUE;VALUE=DATE:00010101"), ("B", "DUE:99991231T235900Z")):
        r = await device.request("PUT", f"/caldav/lists/inbox/{uid}.ics", vtodo(uid, uid, due))
        assert r.status_code == 400
    # "Repeat forever", as some clients write it, in a zone behind UTC.
    forever = vtodo(
        "C", "Rent", "DUE;VALUE=DATE:20260201", "RRULE:FREQ=MONTHLY;UNTIL=99991231T235959Z"
    )
    r = await device.request("PUT", "/caldav/lists/inbox/C.ics", forever)
    assert r.status_code == 201
    await call(client, "POST", f"/programs/{s['program']}/tasks", json={
        "title": "Last day", "due_date": "2199-12-31", "due_time": "23:59",
    })  # fmt: skip
    assert set(await device.todos("/caldav/lists/inbox/")) == {"Rent", "Last day"}
