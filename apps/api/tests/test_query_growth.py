"""The requests a page sends on opening run a fixed number of SQL statements, however much data
the account holds (a GitLab QueryRecorder-style check, backend perf plan §7).

The account is measured, then given as many courses again (each with a section, a gradebook,
tasks, an event and a link to a course with assignments on an LMS, synced once), then measured
again: a request whose statement count changed reads per
course (N+1). The requests are the benchmark's page lists (`devtools/bench/cases.py`), so a page
that starts sending a new request is covered here too.

`GROWS` lists the requests known to read per course, each with the plan item that fixes it. The
check goes both ways: a listed request that stops growing fails too, so its fix removes it here.
"""

from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import event

from devtools.bench.cases import PAGES, Get, fill
from semestra.modules.lms import sync
from semestra.modules.lms.providers import register_lms_provider, unregister_lms_provider
from semestra.modules.lms.schemas.dto import Assignment, LmsCourse
from semestra.modules.lms.tests.conftest import FakeProvider
from semestra.testing import Clock, MakeUser

# label → the plan item (reviews/2026-12-05-后端提速方案.md) that makes it a fixed count.
GROWS: dict[str, str] = {
    "GET /programs/{program}/lms/sync": "3.3: settings resolved per course",
}

# Requests that need something this account does not make (a Sem conversation needs a model).
NOT_MEASURED = {"GET /agent/sessions/{session}"}


@pytest.fixture
def fake() -> Iterator[FakeProvider]:
    provider = FakeProvider()
    register_lms_provider(provider)
    yield provider
    unregister_lms_provider("fake")


class Counter:
    def __init__(self, app: FastAPI) -> None:
        self.on = False
        self.n = 0
        event.listen(app.state.engine.sync_engine, "before_cursor_execute", self._count)

    def _count(self, *_: Any) -> None:
        if self.on:
            self.n += 1

    @contextmanager
    def counting(self) -> Iterator[None]:
        self.n, self.on = 0, True
        try:
            yield
        finally:
            self.on = False


class Account:
    def __init__(
        self,
        client: AsyncClient,
        today: date,
        lms: FakeProvider,
        run_jobs: Callable[[], Awaitable[None]],
    ) -> None:
        self.client = client
        self.today = today
        self.lms = lms
        self.run_jobs = run_jobs
        self.ids: dict[str, str] = {}
        self.made = 0

    async def call(self, method: str, path: str, body: Any = None) -> Any:
        response = await self.client.request(method, path, json=body)
        assert response.is_success, f"{method} {path}: {response.status_code} {response.text}"
        return None if response.status_code == 204 else response.json()

    async def start(self) -> None:
        program = await self.call(
            "POST", "/programs", {"name": "Engineering", "timezone": "America/Toronto"}
        )
        pid = program["id"]
        made = await self.call(
            "POST",
            f"/programs/{pid}/terms",
            {
                "name": "Winter",
                "start_date": (self.today - timedelta(weeks=3)).isoformat(),
                "end_date": (self.today + timedelta(weeks=10)).isoformat(),
            },
        )
        self.ids.update(program=pid, term=made["term"]["id"])
        connection = await self.call(
            "POST",
            "/lms/connections",
            {
                "provider": "fake",
                "config": {"base_url": "https://fake.example.edu"},
                "credentials": {"token": "good-token-1"},
            },
        )
        await self.call("PUT", f"/programs/{pid}/lms-binding", {"connection_id": connection["id"]})
        await self.call("PUT", "/plugins/canvas-tab/installation")  # the course Canvas page

    async def add_courses(self, n: int) -> None:
        pid, term = self.ids["program"], self.ids["term"]
        for _ in range(n):
            i = self.made = self.made + 1
            course = await self.call(
                "POST",
                f"/programs/{pid}/courses",
                {"code": f"ECE{100 + i}H1", "title": f"Course {i}", "term_ids": [term]},
            )
            cid = course["id"]
            self.ids.setdefault("course", cid)
            self.ids["other_course"] = cid
            await self.call(
                "PUT",
                f"/courses/{cid}/sections",
                {
                    "term_id": term,
                    "type_code": "LEC",
                    "section_code": "0101",
                    "times": [
                        {"weekday": d, "start_time": "10:00:00", "end_time": "11:00:00"}
                        for d in (1, 3)
                    ],
                },
            )
            category = await self.call(
                "POST", f"/courses/{cid}/grading-categories", {"name": "Labs"}
            )
            await self.call(
                "POST",
                f"/courses/{cid}/assessments:batch",
                {
                    "assessments": [
                        {
                            "title": f"Lab {k}",
                            "category_id": category["id"],
                            "weight": 10,
                            "due_date": (self.today + timedelta(days=k)).isoformat(),
                            "score_percentage": 80 if k == 0 else None,
                        }
                        for k in range(3)
                    ]
                },
            )
            for k in range(2):
                await self.call(
                    "POST",
                    f"/programs/{pid}/tasks",
                    {
                        "title": f"Read chapter {k}",
                        "course_id": cid,
                        "due_date": (self.today + timedelta(days=k)).isoformat(),
                    },
                )
            await self.link(cid, i)
            day = self.today + timedelta(days=2)
            await self.call(
                "POST",
                f"/programs/{pid}/events",
                {
                    "title": "Midterm",
                    "start_at": f"{day}T18:00:00",
                    "end_at": f"{day}T20:00:00",
                    "course_id": cid,
                    "term_id": term,
                },
            )

    async def link(self, course_id: str, i: int) -> None:
        external = str(1000 + i)
        self.lms.courses.append(
            LmsCourse(external_id=external, name=f"Course {i}", code=f"ECE{100 + i}H1",
                      term="Winter 2026")
        )  # fmt: skip
        due = datetime.combine(self.today + timedelta(days=5), datetime.min.time()).astimezone()
        self.lms.course_assignments[external] = [
            Assignment(external_id=f"{external}-a{k}", name=f"Problem set {k}", points=10,
                       due_at=due + timedelta(days=k), group_id="g", group_name="Homework",
                       group_weight=50)
            for k in range(3)
        ]  # fmt: skip
        await self.call("PUT", f"/courses/{course_id}/lms-link", {"external_course_id": external})

    async def sync(self) -> None:
        await self.call("POST", f"/programs/{self.ids['program']}/lms/sync", {"force": True})
        await self.run_jobs()

    def page_ids(self) -> dict[str, str]:
        week = self.today - timedelta(days=(self.today.weekday() + 1) % 7)
        days = {
            "today": self.today,
            "week_before": week - timedelta(days=7),
            "week": week,
            "week_end": week + timedelta(days=7),
            "week_after": week + timedelta(days=14),
        }
        return {**self.ids, **{k: d.isoformat() for k, d in days.items()}}


def requests() -> list[Get]:
    """The reads among the page requests. Writes (the calendar remembering its view, the sync
    on open) do work that depends on what the previous call left, not on the account's size."""
    seen: dict[str, Get] = {}
    for page in PAGES.values():
        for g in page:
            if g.method == "GET" or g.path.endswith(":get"):
                seen.setdefault(g.label, g)
    return list(seen.values())


async def measure(counter: Counter, account: Account) -> dict[str, int]:
    ids = account.page_ids()
    counts: dict[str, int] = {}
    for g in requests():
        if g.label in NOT_MEASURED:
            continue
        path, body = fill(g.path, ids), fill(g.body, ids)
        await account.call(g.method, path, body)  # first call: one-time work (defaults, caches)
        with counter.counting():
            await account.call(g.method, path, body)
        counts[g.label] = counter.n
    return counts


async def test_page_requests_do_not_read_per_course(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: Any,
    clock: Clock,
    fake: FakeProvider,
    run_jobs: Callable[[], Awaitable[None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sync, "COOLDOWN", timedelta(0))
    await login_as(client, await make_user())
    account = Account(client, clock.now.date(), fake, run_jobs)
    await account.start()
    counter = Counter(app)

    await account.add_courses(2)
    await account.sync()
    before = await measure(counter, account)
    await account.add_courses(2)
    await account.sync()
    after = await measure(counter, account)

    grew = {label for label in before if after[label] != before[label]}
    unexpected = {label: (before[label], after[label]) for label in grew - GROWS.keys()}
    fixed = GROWS.keys() - grew
    assert not unexpected, (
        f"these requests now run more statements with more courses (2 → 4): {unexpected}"
    )
    assert not fixed, f"these no longer read per course; remove them from GROWS: {fixed}"
    assert not NOT_MEASURED - {g.label for g in requests()}, "NOT_MEASURED lists a stale label"
