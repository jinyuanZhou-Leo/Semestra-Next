"""What is measured: the requests each page sends when opened, typical writes, and background work.

The page lists are what the SPA really sends on a cold open, taken with
`pnpm --filter @semestra/web requests <page>` on `pnpm dev:demo` (2026-12-05), plus the two
interface-state reads that script answers in the browser. When a page starts sending other
requests, update its list here, so later results stay comparable with the baseline (a result is
compared by these labels).
"""

import asyncio
import base64
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import defusedxml.ElementTree as SafeET  # pyright: ignore[reportMissingTypeStubs]
import httpx
from sqlalchemy import delete
from sqlalchemy.orm import Session

from devtools.bench.harness import Driver, Failed, Req, Sample, check
from devtools.bench.world import World
from devtools.fake_canvas.content import pdf
from semestra.core.context import own_session
from semestra.core.events import drain
from semestra.modules.auth.models import AuthRateLimit

Json = dict[str, Any]


@dataclass(frozen=True)
class Get:
    """A page request. `label` is its stable name in results (ids are placeholders)."""

    label: str
    method: str
    path: str
    body: Any = None


def r(request: str, body: Any = None, name: str | None = None) -> Get:
    """`r("GET /path?query")`; `name` tells apart requests to one path (and stands for a long
    query in the label)."""
    method, path = request.split(" ", 1)
    if name:
        return Get(f"{method} {path.split('?')[0]} ({name})", method, path, body)
    return Get(request, method, path, body)


UI_PREFIXES = [
    *("layout.", "commands.", "release.", "academics.", "onboarding.", "grading.", "ai."),
    *("assistant.", "calendar.", "files.", "tasks.", "lms.", "portability.", "pomodoro."),
    "canvas-tab.",
]

# Sent by every signed-in page (the app shell, the sidebar status lines, sync on open).
SHELL = [
    r("GET /account/me"),
    r("GET /me/preferences"),
    r("GET /plugins/catalog"),
    r("GET /ai/status"),
    r("GET /layouts/nav/program"),
    r("GET /layouts/nav/term"),
    r("GET /programs"),
    r("GET /programs/{program}"),
    r("GET /programs/{program}/terms"),
    r("GET /programs/{program}/courses?limit=500&term_id={term}"),
    r("GET /jobs?limit=20&with_active=true"),
    r("GET /programs/{program}/lms-links?term_id={term}"),
    r("GET /programs/{program}/lms/sync/summary"),
    r("POST /programs/{program}/lms/sync", {}, "sync on open"),
    r("GET /programs/{program}/imports?unfinished=true&limit=100"),
    r("GET /programs/{program}/file-organizations"),
    r("GET /me/files/processing/summary"),
    r("POST /me/ui-state:get", {"keys": ["academics.current_term.{program}"]}, "current term"),
    r("POST /me/ui-state:get", {"prefixes": UI_PREFIXES}, "prefixes"),
]

COURSE_SHELL = [r("GET /courses/{course}"), r("GET /layouts/nav/course")]
CALENDAR = (
    "GET /programs/{program}/calendar?start={%s}&end={%s}&term_id={term}&sources=schedule.meetings"
    "&sources=schedule.events&sources=tasks.due&sources=lms.events"
)

PAGES: dict[str, list[Get]] = {
    "Shell (every page)": SHELL,
    "Program today": [
        *SHELL,
        r("GET /layouts/boards/today/{program}"),
        r("GET /programs/{program}/tasks?view=today&sort=due&limit=100"),
        r("GET /programs/{program}/today"),
        r("GET /me/settings/tasks?scope_type=program&scope_id={program}"),
    ],
    "Term calendar": [
        *SHELL,
        r("GET /programs/{program}/event-types"),
        r("GET /me/settings/calendar?scope_type=term&scope_id={term}"),
        r("GET /terms/{term}/calendar-info"),
        r("GET /terms/{term}"),
        r("GET /programs/{program}/lms-binding"),
        r(CALENDAR % ("week", "week_end"), name="this week"),
        r(CALENDAR % ("week_before", "week"), name="week before"),
        r(CALENDAR % ("week_end", "week_after"), name="week after"),
        r("PUT /me/ui-state/calendar.nav.{term}", {"value": {"view": "week", "date": "{today}"}}),
    ],
    "Term grades": [
        *SHELL,
        r("GET /terms/{term}/grade-summary"),
        r("GET /terms/{term}"),
    ],
    "Course grades": [
        *SHELL,
        *COURSE_SHELL,
        r("GET /programs/{program}/grading-scale"),
        r("GET /programs/{program}/lms/assignment-targets"),
        r("GET /courses/{course}/lms-link"),
        r("GET /programs/{program}/lms-binding"),
        r("GET /courses/{course}/gradebook"),
        r("GET /programs/{program}/tasks?course_id={course}&completed=include&limit=500"),
        r("GET /courses/{other_course}"),
        r("GET /programs/{program}/lms-links"),
        r("GET /programs/{program}/lms/announcements/unread"),
    ],
    "Tasks": [
        *SHELL,
        r("GET /programs/{program}/lms/announcement-tasks"),
        r("GET /programs/{program}/lms/assignment-targets"),
        r("GET /me/settings/tasks?scope_type=program&scope_id={program}"),
        r("GET /programs/{program}/task-lists"),
        r("GET /programs/{program}/task-counts"),
        r("GET /programs/{program}/courses?limit=500"),
        r("GET /programs/{program}/tasks?view=all&sort=manual&limit=500"),
        r("GET /programs/{program}/tasks?view=all&sort=created&completed=only&limit=1"),
    ],
    "Course files": [
        *SHELL,
        *COURSE_SHELL,
        r("GET /courses/{course}/files?recursive=true&limit=500&sort=name"),
        r("GET /courses/{other_course}"),
        r("GET /files-usage"),
        r("GET /programs/{program}/lms-links"),
        r("GET /courses/{course}/files:organize"),
        r("GET /programs/{program}/lms/announcements/unread"),
    ],
    "Course Canvas": [
        *SHELL,
        *COURSE_SHELL,
        r("GET /courses/{course}/lms"),
        r("GET /courses/{course}/lms/modules"),
        r("GET /programs/{program}/lms-links"),
        r("GET /courses/{other_course}"),
        r("GET /me/settings/lms"),
        r("GET /programs/{program}/lms/announcements/unread"),
    ],
    "Sem conversation": [
        *SHELL,
        r("GET /agent/sessions?limit=100"),
        r("GET /agent/routines?program_id={program}"),
        r("GET /me/settings/assistant"),
        r("GET /agent/sessions/{session}"),
        r("GET /programs/{program}/courses?limit=500"),
        r("GET /agent/skills"),
    ],
}


def fill(value: Any, ids: dict[str, str]) -> Any:
    """Puts the ids into a path or a JSON body (`{program}` etc.)."""
    if isinstance(value, str):
        for k, v in ids.items():
            value = value.replace("{" + k + "}", v)
        return value
    if isinstance(value, list):
        return [fill(v, ids) for v in value]  # pyright: ignore[reportUnknownVariableType]
    if isinstance(value, dict):
        return {k: fill(v, ids) for k, v in value.items()}  # pyright: ignore[reportUnknownVariableType]
    return value


def page_ids(world: World) -> dict[str, str]:
    today = datetime.now(ZoneInfo("America/Toronto")).date()  # the demo Program's time zone
    week = today - timedelta(days=(today.weekday() + 1) % 7)  # weeks start on Sunday (en)
    days = {
        "today": today,
        "week_before": week - timedelta(days=7),
        "week": week,
        "week_end": week + timedelta(days=7),
        "week_after": week + timedelta(days=14),
    }
    return {**world.ids, **{k: d.isoformat() for k, d in days.items()}}


@dataclass
class Case:
    """Something measured `runs` times after `warmup` runs; `once(i)` is iteration i."""

    label: str
    once: Callable[[int], Awaitable[Sample]]
    runs: int
    warmup: int


class Api:
    """Untimed calls for setting a case up and cleaning after it."""

    def __init__(self, d: Driver):
        self.d = d

    async def __call__(self, method: str, path: str, **kw: Any) -> Any:
        req = Req.build(method, path, **kw)
        response = await self.d.send(req)
        check(response, req)
        await drain(self.d.app.state)
        return (
            None
            if response.status == 204 or not response.body
            else httpx.Response(response.status, content=response.body).json()
        )


def http_case(d: Driver, label: str, req: Req, runs: int, warmup: int) -> Case:
    async def once(_: int) -> Sample:
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        return sample

    return Case(label, once, runs, warmup)


def page_cases(d: Driver, world: World, runs: int, warmup: int) -> list[Case]:
    ids = page_ids(world)
    seen: dict[str, Case] = {}
    for requests in PAGES.values():
        for g in requests:
            if g.label not in seen:
                kw = {"json": fill(g.body, ids)} if g.body is not None else {}
                req = Req.build(g.method, fill(g.path, ids), **kw)
                seen[g.label] = http_case(d, g.label, req, runs, warmup)
    return list(seen.values())


# --- writes ---------------------------------------------------------------------------------


def write_cases(d: Driver, world: World, runs: int, warmup: int) -> list[Case]:
    api, ids = Api(d), world.ids
    pid, course = ids["program"], ids["course"]
    cases: list[Case] = []

    task_id: list[str] = []

    async def complete(i: int) -> Sample:
        if not task_id:
            page = await api("GET", f"/programs/{pid}/tasks?view=all&limit=500")
            task_id.append(next(t["id"] for t in page["items"] if t.get("due_date")))
        # Done, then not done again: every other run puts it back.
        req = Req.build("POST", f"/tasks/{task_id[0]}:complete", json={"completed": i % 2 == 0})
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        return sample

    cases.append(Case("Complete a to-do (with a due date)", complete, runs, warmup))

    async def assessments(i: int) -> Sample:
        body = {
            "assessments": [
                {"title": f"Bench quiz {i}-{n}", "weight": 1, "due_date": f"2026-12-{n + 1:02d}"}
                for n in range(20)
            ]
        }
        req = Req.build("POST", f"/courses/{course}/assessments:batch", json=body)
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        made = httpx.Response(200, content=response.body).json()["created"]
        await api(
            "POST",
            f"/courses/{course}/assessments:delete",
            json={"assessment_ids": [a["id"] for a in made]},
        )
        return sample

    cases.append(Case("Create 20 assessments (batch)", assessments, runs, warmup))

    async def events(i: int) -> Sample:
        day = datetime.now().date() + timedelta(days=3)
        body = {
            "events": [
                {
                    "title": f"Bench event {i}-{n}",
                    "start_at": f"{day + timedelta(days=n % 10)}T{9 + n % 8:02d}:00:00",
                    "end_at": f"{day + timedelta(days=n % 10)}T{10 + n % 8:02d}:00:00",
                    "course_id": course,
                    "term_id": ids["term"],
                }
                for n in range(40)
            ]
        }
        req = Req.build("POST", f"/programs/{pid}/events:batch", json=body)
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        for event_id in httpx.Response(200, content=response.body).json()["created_ids"]:
            await api("DELETE", f"/events/{event_id}")
        return sample

    cases.append(Case("Create 40 events (batch)", events, runs, warmup))

    files = [(f"Bench notes {n}.pdf", pdf(f"Bench notes {n}", "circuits", 2)) for n in range(5)]

    async def upload(i: int) -> Sample:
        parts = [("files", (f"{i}-{name}", data, "application/pdf")) for name, data in files]
        req = Req.build("POST", f"/courses/{course}/files", files=parts)
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        made = httpx.Response(200, content=response.body).json()["items"]
        await api(
            "POST",
            f"/courses/{course}/files:delete",
            json={"item_ids": [f["id"] for f in made]},
        )
        return sample

    cases.append(Case("Upload 5 PDFs", upload, runs, warmup))

    async def importable() -> list[str]:
        listed = await api("GET", f"/courses/{course}/lms/assignments?limit=500")
        return [a["external_id"] for a in listed["items"] if not a.get("imported_as")][:200]

    async def lms_import(_: int) -> Sample:
        todo = await importable()
        if not todo and "large_course" not in ids:
            # The demo's assignments are all bound to its assessments already: the teacher
            # posts 20 more (on the fake Canvas) and a sync reads them, before measuring.
            async with httpx.AsyncClient(base_url=world.canvas, timeout=10) as canvas:
                for n in range(20):
                    change = {"op": "add_assignment", "course": "ECE201H1",
                              "name": f"Practice set {n + 1}", "due_in_days": 3 + n}  # fmt: skip
                    (await canvas.post("/_fake/changes", json=change)).raise_for_status()
            world.clock.advance(minutes=31)
            await api(
                "POST", f"/programs/{pid}/lms/sync", json={"force": True, "course_id": course}
            )
            await run_jobs(world)
            todo = await importable()
        if not todo:
            raise Failed(f"no assignment left to import in {course}")
        before = await _owned(api, pid, course)
        started = await api(
            "POST", f"/courses/{course}/lms/imports:assignments", json={"external_ids": todo}
        )
        req = Req.build("POST", f"/imports/{started['session_id']}:commit", json={})
        response, sample = await d.measure(lambda: d.send(req))
        check(response, req)
        # Delete what it made, so the next run imports the same assignments again.
        assessments, tasks = (
            now - was for now, was in zip(await _owned(api, pid, course), before, strict=True)
        )
        if assessments:
            await api(
                "POST",
                f"/courses/{course}/assessments:delete",
                json={"assessment_ids": sorted(assessments)},
            )
        tasks &= await _owned_tasks(api, pid, course)  # their assessments' to-dos went with them
        for task in tasks:
            await api("DELETE", f"/tasks/{task}")
        return sample

    lms_runs = max(3, runs // 6)
    cases.append(Case("Commit a Canvas assignment import (whole course)", lms_import, lms_runs, 1))
    return cases


async def _owned_tasks(api: Api, pid: str, course: str) -> set[str]:
    page = await api("GET", f"/programs/{pid}/tasks?course_id={course}&completed=include&limit=500")
    return {t["id"] for t in page["items"]}


async def _owned(api: Api, pid: str, course: str) -> tuple[set[str], set[str]]:
    page = await api("GET", f"/courses/{course}/assessments?limit=500")
    return {a["id"] for a in page["items"]}, await _owned_tasks(api, pid, course)


# --- background -----------------------------------------------------------------------------


async def run_jobs(world: World) -> None:
    """Every due job, one at a time, and the jobs their events start (like the tests)."""
    state = world.app.state
    while True:
        await state.jobs.run_until_idle()
        if not getattr(state, "event_tasks", None):
            return
        await drain(state)


PROPFIND_LISTS = b"""<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"
  xmlns:cs="http://calendarserver.org/ns/">
  <d:prop><d:displayname/><d:resourcetype/><cs:getctag/>
  <c:supported-calendar-component-set/><d:sync-token/></d:prop>
</d:propfind>"""
PROPFIND_ETAGS = b"""<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>"""
D, C = "{DAV:}", "{urn:ietf:params:xml:ns:caldav}"


def _multiget(hrefs: list[str]) -> bytes:
    links = "".join(f"<d:href>{h}</d:href>" for h in hrefs)
    return f"""<?xml version="1.0"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>{links}
</c:calendar-multiget>""".encode()


def background_cases(d: Driver, world: World, runs: int, warmup: int) -> list[Case]:
    ids, cases = world.ids, []
    pid = ids["program"]

    def sync_round(body: Json, before: Callable[[int], Awaitable[None]] | None = None):
        async def once(i: int) -> Sample:
            if before:
                await before(i)
            world.clock.advance(minutes=31)  # the next time the app is opened (`ON_OPEN`)
            req = Req.build("POST", f"/programs/{pid}/lms/sync", json=body)

            async def round_() -> None:
                check(await d.send(req), req)
                await run_jobs(world)

            return (await d.measure(round_))[1]

        return once

    sync_runs = max(2, runs // 6)
    cases.append(
        Case(
            "LMS sync round, nothing changed (all courses)",
            sync_round({"force": True}),
            sync_runs,
            1,
        )
    )
    if "large_course" in ids:
        cases.append(
            Case(
                "LMS sync round, nothing changed (the 300-file course)",
                sync_round({"force": True, "course_id": ids["large_course"]}),
                sync_runs,
                1,
            )
        )

    targets: list[int] = []

    async def teacher_changes(i: int) -> None:
        if not targets:
            listed = await Api(d)("GET", f"/courses/{ids['course']}/lms/assignments?limit=500")
            targets.extend(int(a["external_id"]) for a in listed["items"][:3])
        code = "APS360H1" if "large_course" in ids else "ECE201H1"
        for change in (
            {"op": "change_due", "assignment": targets[0], "due_in_days": 5 + i % 3},
            {"op": "change_due", "assignment": targets[1], "due_in_days": 8 + i % 3},
            {"op": "grade", "assignment": targets[2], "score": 5 + i % 4, "comment": f"Run {i}"},
            {"op": "announce", "course": code, "title": f"Update {i}", "message": "<p>Room</p>"},
        ):
            async with httpx.AsyncClient(base_url=world.canvas, timeout=10) as canvas:
                (await canvas.post("/_fake/changes", json=change)).raise_for_status()

    cases.append(
        Case(
            "LMS sync round, teacher changed 4 things (all courses)",
            sync_round({"force": True}, teacher_changes),
            sync_runs,
            1,
        )
    )

    feed = f"/feeds/{ids['feed_token']}.ics"
    etag: list[str] = []

    async def unlimited() -> None:
        # The feed is limited to 60 fetches an hour; the counter is reset between runs.
        def reset(db: Session) -> None:
            db.execute(delete(AuthRateLimit).where(AuthRateLimit.scope == "schedule.feed"))
            db.commit()

        await own_session(world.app.state, reset)

    def poll(conditional: bool):
        async def once(_: int) -> Sample:
            await unlimited()
            headers = {"if-none-match": etag[0]} if conditional and etag else {}
            req = Req.build("GET", feed, headers=headers, auth=False)
            response, sample = await d.measure(lambda: d.send(req))
            check(response, req, (304,) if conditional else (200,))
            if not etag:
                etag.append(response.headers["etag"])
            return sample

        return once

    cases.append(Case("Calendar feed poll (200)", poll(False), runs, warmup))
    cases.append(Case("Calendar feed poll (304)", poll(True), runs, warmup))

    token = base64.b64encode(f"demo@example.com:{ids['caldav_password']}".encode())
    dav_headers = {
        "authorization": f"Basic {token.decode()}",
        "user-agent": "iOS/26.1 dataaccessd/1.0",
        "content-type": "application/xml; charset=utf-8",
    }

    def dav(method: str, path: str, body: bytes, depth: str = "1") -> Req:
        headers = {**dav_headers, "depth": depth}
        return Req.build(method, path, content=body, headers=headers, scheme="https", auth=False)

    async def ok(req: Req) -> bytes:
        response = await d.send(req)
        check(response, req, (207,))
        return response.body

    async def propfind_home(_: int) -> Sample:
        req = dav("PROPFIND", "/caldav/lists/", PROPFIND_LISTS)
        return (await d.measure(lambda: ok(req)))[1]

    async def device_sync(_: int) -> Sample:
        async def sync() -> None:
            home = SafeET.fromstring(await ok(dav("PROPFIND", "/caldav/lists/", PROPFIND_LISTS)))
            for response in home.iter(f"{D}response"):
                prop = response.find(f"{D}propstat/{D}prop")
                href = response.findtext(f"{D}href")
                if prop is None or prop.find(f"{D}resourcetype/{C}calendar") is None or not href:
                    continue
                listing = SafeET.fromstring(await ok(dav("PROPFIND", href, PROPFIND_ETAGS)))
                hrefs = [
                    h for x in listing.iter(f"{D}response") if (h := x.findtext(f"{D}href")) != href
                ]
                if hrefs:
                    await ok(dav("REPORT", href, _multiget([h for h in hrefs if h])))

        return (await d.measure(sync))[1]

    cases.append(Case("CalDAV PROPFIND of the lists (ctags)", propfind_home, runs, warmup))
    cases.append(
        Case(
            "CalDAV full device sync (PROPFIND + etags + REPORT per list)",
            device_sync,
            max(3, runs // 3),
            1,
        )
    )
    return cases


async def idle_cpu(world: World, seconds: float) -> dict[str, float]:
    """Process CPU while the job worker runs with nothing to do."""
    runner = world.app.state.jobs
    runner.start()
    try:
        cpu, start = time.process_time(), time.perf_counter()
        await asyncio.sleep(seconds)
        used, wall = time.process_time() - cpu, time.perf_counter() - start
    finally:
        await runner.stop()
    return {"seconds": round(wall, 1), "cpu_percent": round(100 * used / wall, 3)}
