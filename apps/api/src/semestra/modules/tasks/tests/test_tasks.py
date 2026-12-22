"""Lists, tasks, smart views, cleanup and tasks from assessments (M05 §8)."""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import event

from semestra.core.capability import registry
from semestra.core.context import SyncCtx, system_ctx
from semestra.core.errors import AppError
from semestra.modules.schedule.calendar import Occurrence, OccurrenceQuery, collect
from semestra.modules.tasks import service
from semestra.modules.tasks.schemas import Task, TaskFindInput
from semestra.testing import Clock, MakeUser, UserHandle, collect_events

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]


class Api:
    def __init__(self, client: AsyncClient) -> None:
        self.client = client

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()

    async def setup(self) -> dict[str, Any]:
        """A Program with a fall, a winter and a summer term and three courses."""
        program = await self.call(
            "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto"}
        )
        pid = program["id"]
        terms = {}
        for key, name, start, end in (
            ("fall", "Fall 2025", "2025-09-04", "2025-12-20"),
            ("winter", "Winter 2026", "2026-01-06", "2026-04-30"),
        ):
            result = await self.call(
                "POST",
                f"/programs/{pid}/terms",
                json={"name": name, "start_date": start, "end_date": end},
            )
            terms[key] = result["term"]["id"]
        courses = {}
        for key, term_keys, code in (
            ("aps", ["winter"], "APS105H1"),
            ("year", ["fall", "winter"], "MAT137Y1"),
            ("fallonly", ["fall"], "CSC108H1"),
        ):
            course = await self.call(
                "POST",
                f"/programs/{pid}/courses",
                json={"title": code, "code": code, "term_ids": [terms[t] for t in term_keys]},
            )
            courses[key] = course["id"]
        return {"program": pid, "terms": terms, "courses": courses}

    async def task(self, pid: str, title: str = "Task", **body: Any) -> dict[str, Any]:
        return await self.call("POST", f"/programs/{pid}/tasks", json={"title": title, **body})

    async def terms_of(self, s: dict[str, Any], task_id: str) -> set[str]:
        """The terms (keys of `setup`'s) whose views show the task; all of them for a task that
        belongs to no term."""
        shown: set[str] = set()
        for key, term_id in s["terms"].items():
            page = await self.call(
                "GET",
                f"/programs/{s['program']}/tasks",
                params={"term_id": term_id, "completed": "include", "limit": 100},
            )
            if task_id in {t["id"] for t in page["items"]}:
                shown.add(key)
        return shown

    async def titles(self, pid: str, **params: Any) -> list[str]:
        page = await self.call("GET", f"/programs/{pid}/tasks", params=params)
        return [t["title"] for t in page["items"]]


@pytest.fixture
async def user(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> UserHandle:
    handle = await make_user()
    await login_as(client, handle)
    return handle


@pytest.fixture
async def api(client: AsyncClient, user: UserHandle) -> Api:
    del user
    return Api(client)


# --- lists ----------------------------------------------------------------------------------


async def test_list_crud_order_and_name_conflicts(api: Api):
    s = await api.setup()
    pid, winter = s["program"], s["terms"]["winter"]
    errands = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Errands"})
    labs = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Labs", "term_id": winter}
    )
    assert (errands["position"], labs["position"]) == (0, 1)
    assert labs["term_id"] == winter

    conflict = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": " errands "}, status=409
    )
    assert conflict["error"]["code"] == "tasks.list_name_conflict"
    # The same name in a term is a different list.
    await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Errands", "term_id": winter}
    )

    renamed = await api.call("PATCH", f"/task-lists/{labs['id']}", json={"name": "Lab work"})
    assert renamed["name"] == "Lab work"
    await api.call("PATCH", f"/task-lists/{errands['id']}", json={"name": "Lab work"}, status=200)
    await api.call(
        "PATCH",
        f"/task-lists/{errands['id']}",
        json={"name": "Labs", "term_id": winter},
        status=200,
    )

    order = await api.call(
        "PUT", f"/programs/{pid}/task-list-order", json={"list_ids": [labs["id"]]}
    )
    assert order["items"][0]["id"] == labs["id"]
    listed = await api.call("GET", f"/programs/{pid}/task-lists")
    assert [i["position"] for i in listed["items"]] == [0, 1, 2]


async def test_deleting_a_list_moves_or_deletes_its_tasks(api: Api):
    s = await api.setup()
    pid = s["program"]
    keep = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Keep"})
    drop = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Drop"})
    await api.task(pid, "a", list_id=keep["id"])
    await api.task(pid, "b", list_id=drop["id"])
    first = await api.call("DELETE", f"/task-lists/{keep['id']}")
    assert first == {"deleted_task_count": 0, "moved_task_count": 1}
    assert await api.titles(pid, view="inbox") == ["a"]
    second = await api.call("DELETE", f"/task-lists/{drop['id']}", params={"delete_tasks": True})
    assert second == {"deleted_task_count": 1, "moved_task_count": 0}
    assert await api.titles(pid, view="all") == ["a"]


# --- creating -------------------------------------------------------------------------------


async def test_a_tasks_term_follows_its_course_and_due_date(
    api: Api, app: FastAPI, user: UserHandle
):
    """M05 §3: a course's task is in the course's term (a year-long course's by due date: the
    latest of its terms started by then, else the first; undated in all of them); a task without
    a course is in the term its due date falls in, or in none (shown in every term)."""
    s = await api.setup()
    pid, courses = s["program"], s["courses"]
    year, fall_only = courses["year"], courses["fallonly"]
    cases = [
        (year, "2025-10-01", {"fall"}),
        (year, "2026-02-01", {"winter"}),
        (year, "2025-08-01", {"fall"}),  # before both: the first
        (year, "2025-12-28", {"fall"}),  # between them: the one that started
        (year, "2027-01-01", {"winter"}),  # after both: the last
        (year, None, {"fall", "winter"}),
        (fall_only, "2026-06-01", {"fall"}),  # its only term, whatever the date
        (None, "2026-02-01", {"winter"}),
        (None, "2026-06-01", {"fall", "winter"}),  # outside every term: no term
        (None, None, {"fall", "winter"}),
    ]
    made: list[tuple[str, str | None, date | None]] = []
    for course_id, due, expected in cases:
        task = await api.task(pid, course_id=course_id, due_date=due)
        assert await api.terms_of(s, task["id"]) == expected, (course_id, due)
        made.append((task["id"], course_id, date.fromisoformat(due) if due else None))
    # The rule in Python (the calendar's) and the views' SQL filter agree on every task.
    async with system_ctx(app.state, user.id) as ctx:

        def shown(ctx: SyncCtx) -> dict[str, set[str]]:
            return {
                term_id: {r.id for r in service.program_rows(ctx, pid, term_id=term_id)}
                for term_id in s["terms"].values()
            }

        views = await ctx.run(shown)
        plan = await ctx.run(service.term_plan, pid)
    for task_id, course_id, due in made:
        own = set(plan.of(course_id, due)) or set(s["terms"].values())
        assert {t for t in s["terms"].values() if task_id in views[t]} == own
    task = await api.task(pid, course_id=year, due_date="2026-02-01")
    await api.call("PATCH", f"/tasks/{task['id']}", json={"due_date": "2025-11-01"})
    assert await api.terms_of(s, task["id"]) == {"fall"}


async def test_a_tasks_term_follows_its_course_into_another_term(api: Api):
    """The term is derived, not stored: moving the course to another term moves its tasks."""
    s = await api.setup()
    task = await api.task(s["program"], course_id=s["courses"]["fallonly"], due_date="2025-10-01")
    assert await api.terms_of(s, task["id"]) == {"fall"}
    await api.call(
        "PUT",
        f"/courses/{s['courses']['fallonly']}/terms",
        json={"term_ids": [s["terms"]["winter"]]},
    )
    assert await api.terms_of(s, task["id"]) == {"winter"}


async def test_a_tasks_term_follows_the_terms_dates(api: Api):
    """Changing a term's dates changes which term a task's due date falls in."""
    s = await api.setup()
    pid, winter = s["program"], s["terms"]["winter"]
    early = await api.task(pid, course_id=s["courses"]["year"], due_date="2026-01-03")
    plain = await api.task(pid, due_date="2026-04-20")
    assert await api.terms_of(s, early["id"]) == {"fall"}
    assert await api.terms_of(s, plain["id"]) == {"winter"}
    await api.call(
        "PATCH", f"/terms/{winter}", json={"start_date": "2026-01-02", "end_date": "2026-04-10"}
    )
    assert await api.terms_of(s, early["id"]) == {"winter"}
    assert await api.terms_of(s, plain["id"]) == {"fall", "winter"}  # now outside every term


async def test_validation_errors(api: Api):
    s = await api.setup()
    pid = s["program"]
    other = await api.call(
        "POST", "/programs", json={"name": "Second", "timezone": "America/Toronto"}
    )
    foreign_course = await api.call(
        "POST",
        f"/programs/{other['id']}/terms",
        json={"name": "T", "start_date": "2026-01-01", "end_date": "2026-04-01"},
    )
    course = await api.call(
        "POST",
        f"/programs/{other['id']}/courses",
        json={"title": "X", "term_ids": [foreign_course["term"]["id"]]},
    )
    r = await api.call(
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "x", "course_id": course["id"]},
        status=422,
    )
    assert r["error"]["code"] == "tasks.course_not_in_program"
    r = await api.call(
        "POST", f"/programs/{pid}/tasks", json={"title": "x", "due_time": "09:00"}, status=422
    )
    assert r["error"]["code"] == "tasks.invalid_due"
    await api.call("POST", f"/programs/{pid}/tasks", json={"title": "  "}, status=422)
    created = await api.task(pid, "ok", due_date="2026-02-01", due_time="09:00:30")
    assert created["due_time"] == "09:00:00"
    cleared = await api.call("PATCH", f"/tasks/{created['id']}", json={"due_date": None})
    assert (cleared["due_date"], cleared["due_time"]) == (None, None)
    r = await api.call("PATCH", f"/tasks/{created['id']}", json={"due_time": "10:00"}, status=422)
    assert r["error"]["code"] == "tasks.invalid_due"
    r = await api.call("PATCH", f"/tasks/{created['id']}", json={"title": None}, status=422)
    assert r["error"]["code"] == "common.validation"


async def test_others_cannot_see_my_tasks(
    api: Api, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    s = await api.setup()
    mine = await api.task(s["program"], "private")
    stranger = await make_user(email="other@example.com")
    client.cookies.clear()
    await login_as(client, stranger)
    await api.call("GET", f"/tasks/{mine['id']}", status=404)
    await api.call("GET", f"/programs/{s['program']}/tasks", status=404)
    await api.call("DELETE", f"/tasks/{mine['id']}", status=404)


async def test_default_priority_comes_from_the_program_settings(api: Api):
    s = await api.setup()
    pid = s["program"]
    assert (await api.task(pid))["priority"] == "none"
    await api.call(
        "PATCH",
        "/me/settings/tasks",
        json={"scope_type": "program", "scope_id": pid, "values": {"default_priority": "high"}},
    )
    assert (await api.task(pid))["priority"] == "high"
    assert (await api.task(pid, priority="low"))["priority"] == "low"


async def test_create_many_skips_known_sources(api: Api):
    s = await api.setup()
    pid = s["program"]
    body = {
        "items": [
            {"title": "A", "source_kind": "lms", "source_ref": "1"},
            {"title": "B", "source_kind": "lms", "source_ref": "2"},
            {"title": "A again", "source_kind": "lms", "source_ref": "1"},
            {"title": "C"},
        ]
    }
    first = await api.call("POST", f"/programs/{pid}/tasks:batch", json=body)
    assert [t["title"] for t in first["created"]] == ["A", "B", "C"]
    assert first["skipped"] == [{"index": 2, "task_id": first["created"][0]["id"]}]
    second = await api.call("POST", f"/programs/{pid}/tasks:batch", json=body)
    assert [t["title"] for t in second["created"]] == ["C"]
    assert len(second["skipped"]) == 3


# --- views ----------------------------------------------------------------------------------


async def test_smart_views_and_counts(api: Api, clock: Clock):
    s = await api.setup()
    pid, courses = s["program"], s["courses"]
    clock.now = datetime(2026, 1, 15, 15, 0, tzinfo=UTC)  # 10:00 on Jan 15 in Toronto
    inbox = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "L"})
    await api.task(pid, "late", due_date="2026-01-14")
    await api.task(pid, "today", due_date="2026-01-15", due_time="18:00")
    await api.task(pid, "past today", due_date="2026-01-15", due_time="08:00")
    await api.task(pid, "later", due_date="2026-01-20", course_id=courses["aps"])
    flagged = await api.task(pid, "flag", flagged=True, list_id=inbox["id"])
    done = await api.task(pid, "done", due_date="2026-01-15")
    await api.call("POST", f"/tasks/{done['id']}:complete", json={})

    assert sorted(await api.titles(pid, view="today")) == ["late", "past today", "today"]
    assert await api.titles(pid, view="scheduled", sort="due") == [
        "late",
        "past today",
        "today",
        "later",
    ]
    assert await api.titles(pid, view="flagged") == ["flag"]
    assert await api.titles(pid, view="completed") == ["done"]
    assert sorted(await api.titles(pid, view="inbox")) == [
        "late",
        "later",
        "past today",
        "today",
    ]
    assert "done" not in await api.titles(pid, view="all")
    assert "done" in await api.titles(pid, view="all", completed="include")
    assert await api.titles(pid, course_id=courses["aps"]) == ["later"]
    assert await api.titles(pid, due_from="2026-01-15", due_to="2026-01-15", view="scheduled") == [
        "today",
        "past today",
    ] or sorted(
        await api.titles(pid, due_from="2026-01-15", due_to="2026-01-15", view="scheduled")
    ) == ["past today", "today"]

    counts = await api.call("GET", f"/programs/{pid}/task-counts")
    assert counts["today"] == 3
    assert counts["overdue"] == 2  # "late" and the timed task whose time has passed
    assert counts["scheduled"] == 4
    assert counts["all"] == 5
    assert counts["inbox"] == 4
    assert counts["flagged"] == 1
    assert counts["completed"] == 1
    assert counts["lists"] == {inbox["id"]: 1}
    assert counts["courses"] == {courses["aps"]: 1}
    assert flagged["flagged"]


async def test_today_and_overdue_follow_the_program_time_zone_across_midnight(
    api: Api, clock: Clock
):
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "due Jan 15", due_date="2026-01-15")
    clock.now = datetime(2026, 1, 16, 4, 30, tzinfo=UTC)  # 23:30 on Jan 15 in Toronto
    counts = await api.call("GET", f"/programs/{pid}/task-counts")
    assert (counts["today"], counts["overdue"]) == (1, 0)
    clock.now = datetime(2026, 1, 16, 5, 30, tzinfo=UTC)  # 00:30 on Jan 16
    counts = await api.call("GET", f"/programs/{pid}/task-counts")
    assert (counts["today"], counts["overdue"]) == (1, 1)
    page = await api.call("GET", f"/programs/{pid}/tasks", params={"view": "today"})
    assert page["items"][0]["overdue"] is True


async def test_lists_and_counts_say_when_the_answer_next_changes_by_itself(api: Api, clock: Clock):
    """A page left open reads the tasks again at that instant: a second after the earliest time
    still to come today, else at the end of the Program's day (Toronto)."""
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "morning", due_date="2026-01-15", due_time="09:00")
    await api.task(pid, "afternoon", due_date="2026-01-15", due_time="14:00")
    await api.task(pid, "tomorrow", due_date="2026-01-16", due_time="08:00")

    async def changes() -> tuple[int, int]:
        counts = await api.call("GET", f"/programs/{pid}/task-counts")
        page = await api.call("GET", f"/programs/{pid}/tasks", params={"view": "all"})
        return counts["next_change_in"], page["next_change_in"]

    clock.now = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)  # 09:00 in Toronto: due, not overdue
    assert await changes() == (1,) * 2  # 09:00:01
    clock.now = datetime(2026, 1, 15, 14, 30, 0, 500_000, tzinfo=UTC)  # 09:30:00.5
    assert await changes() == (16201,) * 2  # 14:00:01, rounded up
    clock.now = datetime(2026, 1, 15, 20, 0, tzinfo=UTC)  # 15:00: nothing left today
    assert await changes() == (9 * 3600,) * 2  # midnight


async def test_term_views_include_tasks_without_a_term(api: Api):
    s = await api.setup()
    pid, terms, courses = s["program"], s["terms"], s["courses"]
    await api.task(pid, "winter", course_id=courses["aps"])
    await api.task(pid, "fall", course_id=courses["fallonly"])
    await api.task(pid, "nowhere")
    assert sorted(await api.titles(pid, term_id=terms["winter"])) == ["nowhere", "winter"]
    counts = await api.call(
        "GET", f"/programs/{pid}/task-counts", params={"term_id": terms["fall"]}
    )
    assert counts["all"] == 2


async def test_sorting_search_and_paging(api: Api):
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "banana", priority="low", due_date="2026-03-02")
    await api.task(pid, "Apple", priority="high")
    await api.task(pid, "cherry lab report", priority="medium", due_date="2026-03-01")
    assert await api.titles(pid, sort="manual") == ["banana", "Apple", "cherry lab report"]
    assert await api.titles(pid, sort="title") == ["Apple", "banana", "cherry lab report"]
    assert await api.titles(pid, sort="due") == ["cherry lab report", "banana", "Apple"]
    assert await api.titles(pid, sort="priority") == ["Apple", "cherry lab report", "banana"]
    assert await api.titles(pid, sort="created") == ["cherry lab report", "Apple", "banana"]
    assert await api.titles(pid, search="labreport") == ["cherry lab report"]
    first = await api.call("GET", f"/programs/{pid}/tasks", params={"limit": 2})
    assert first["next_cursor"] == "2"
    rest = await api.call(
        "GET", f"/programs/{pid}/tasks", params={"limit": 2, "cursor": first["next_cursor"]}
    )
    assert len(rest["items"]) == 1
    assert rest["next_cursor"] is None


# --- completing, moving, deleting -----------------------------------------------------------


async def test_complete_reopen_and_events(api: Api, app: FastAPI, user: UserHandle):
    s = await api.setup()
    task = await api.task(s["program"], due_date="2026-02-01")
    tab = {"X-Request-ID": "req-1"}
    with collect_events(app, user.id) as messages:
        done = await api.call("POST", f"/tasks/{task['id']}:complete", json={}, headers=tab)
        again = await api.call("POST", f"/tasks/{task['id']}:complete", json={})
        reopened = await api.call(
            "POST", f"/tasks/{task['id']}:complete", json={"completed": False}
        )
    assert done["completed_at"] is not None
    assert again["completed_at"] == done["completed_at"]
    assert reopened["completed_at"] is None
    types = [m["type"] for m in messages]
    assert types == [
        "tasks.item.completed",
        "calendar.changed",
        "tasks.item.updated",
        "calendar.changed",
    ]
    # Both name the tab's request, which tells its own change from anyone else's.
    assert [m.get("origin") for m in messages][:2] == ["req-1", "req-1"]


async def test_completing_a_repeating_task_creates_the_next_one(api: Api, clock: Clock):
    clock.now = datetime(2026, 2, 4, 15, tzinfo=UTC)
    s = await api.setup()
    pid = s["program"]
    task = await api.task(
        pid,
        "Weekly reading",
        due_date="2026-02-06",
        due_time="17:00",
        priority="high",
        course_id=s["courses"]["aps"],
        repeat={"frequency": "weekly"},
    )
    assert task["repeat"] == {"frequency": "weekly", "interval": 1, "weekdays": [], "until": None}
    done = await api.call("POST", f"/tasks/{task['id']}:complete", json={})
    assert done["repeat"] is None
    [following] = (await api.call("GET", f"/programs/{pid}/tasks"))["items"]
    assert following["id"] != task["id"]
    assert (following["title"], following["due_date"], following["due_time"]) == (
        "Weekly reading",
        "2026-02-13",
        "17:00:00",
    )
    assert (following["priority"], following["course_id"]) == ("high", s["courses"]["aps"])
    assert following["repeat"] == task["repeat"]
    # Reopening the completed one does not take the repeat back or remove the next task.
    reopened = await api.call("POST", f"/tasks/{task['id']}:complete", json={"completed": False})
    assert reopened["repeat"] is None
    assert len((await api.call("GET", f"/programs/{pid}/tasks"))["items"]) == 2


async def test_a_monthly_repeat_on_the_31st_falls_on_the_last_day_of_shorter_months(
    api: Api, clock: Clock
):
    clock.now = datetime(2026, 1, 30, 15, tzinfo=UTC)
    s = await api.setup()
    pid = s["program"]
    task = await api.task(pid, "Rent", due_date="2026-01-31", repeat={"frequency": "monthly"})
    dues: list[str] = []
    for _ in range(3):
        await api.call("POST", f"/tasks/{task['id']}:complete", json={})
        [task] = (await api.call("GET", f"/programs/{pid}/tasks"))["items"]
        dues.append(task["due_date"])
        # Editing the Feb 28 task keeps it returning to the 31st.
        await api.call("PATCH", f"/tasks/{task['id']}", json={"title": "Rent!"})
        task = await api.call(
            "PATCH", f"/tasks/{task['id']}", json={"repeat": {"frequency": "monthly"}}
        )
    assert dues == ["2026-02-28", "2026-03-31", "2026-04-30"]
    # Moved to the 15th, it repeats on the 15th.
    moved = await api.call("PATCH", f"/tasks/{task['id']}", json={"due_date": "2026-04-15"})
    await api.call("POST", f"/tasks/{moved['id']}:complete", json={})
    [following] = (await api.call("GET", f"/programs/{pid}/tasks"))["items"]
    assert following["due_date"] == "2026-05-15"


async def test_a_repeat_ends_on_its_end_date_and_needs_a_due_date(api: Api, clock: Clock):
    clock.now = datetime(2026, 2, 4, 15, tzinfo=UTC)
    s = await api.setup()
    pid = s["program"]
    r = await api.call(
        "POST",
        f"/programs/{pid}/tasks",
        422,
        json={"title": "x", "repeat": {"frequency": "daily"}},
    )
    assert r["error"]["code"] == "tasks.repeat_needs_due"
    task = await api.task(
        pid, due_date="2026-02-06", repeat={"frequency": "weekly", "until": "2026-02-10"}
    )
    await api.call("POST", f"/tasks/{task['id']}:complete", json={})
    assert await api.titles(pid) == []
    # Clearing the date ends the repeat.
    task = await api.task(pid, due_date="2026-02-06", repeat={"frequency": "daily"})
    cleared = await api.call("PATCH", f"/tasks/{task['id']}", json={"due_date": None})
    assert cleared["repeat"] is None


async def test_a_repeat_never_ends_before_its_task_is_due(api: Api, clock: Clock):
    clock.now = datetime(2026, 2, 4, 15, tzinfo=UTC)
    s = await api.setup()
    pid = s["program"]
    weekly = {"frequency": "weekly", "until": "2026-02-10"}
    r = await api.call(
        "POST",
        f"/programs/{pid}/tasks",
        422,
        json={"title": "x", "due_date": "2026-02-13", "repeat": weekly},
    )
    assert r["error"]["code"] == "tasks.repeat_ends_before_due"
    task = await api.task(pid, due_date="2026-02-06", repeat=weekly)
    r = await api.call(
        "PATCH",
        f"/tasks/{task['id']}",
        422,
        json={"repeat": {"frequency": "weekly", "until": "2026-02-05"}},
    )
    assert r["error"]["code"] == "tasks.repeat_ends_before_due"
    # Nor can the date move past the end: the end moves first, or the repeat goes.
    r = await api.call("PATCH", f"/tasks/{task['id']}", 422, json={"due_date": "2026-02-13"})
    assert r["error"]["code"] == "tasks.repeat_ends_before_due"
    moved = await api.call("PATCH", f"/tasks/{task['id']}", json={"due_date": "2026-02-10"})
    assert moved["repeat"]["until"] == "2026-02-10"


async def test_a_repeat_goes_on_in_one_task_at_a_time(api: Api, clock: Clock):
    clock.now = datetime(2026, 2, 4, 15, tzinfo=UTC)
    s = await api.setup()
    pid = s["program"]
    task = await api.task(pid, "R", due_date="2026-02-06", repeat={"frequency": "weekly"})
    # Completed twice at once (a double click, the web and a phone): one next task.
    await asyncio.gather(
        *(api.call("POST", f"/tasks/{task['id']}:complete", json={}) for _ in range(2))
    )
    [following] = (await api.call("GET", f"/programs/{pid}/tasks"))["items"]
    # A completed task does not take a repeat; reopened, it may not start this one over.
    r = await api.call(
        "PATCH", f"/tasks/{task['id']}", 409, json={"repeat": {"frequency": "daily"}}
    )
    assert r["error"]["code"] == "tasks.repeat_needs_open"
    await api.call("POST", f"/tasks/{task['id']}:complete", json={"completed": False})
    r = await api.call(
        "PATCH", f"/tasks/{task['id']}", 409, json={"repeat": {"frequency": "daily"}}
    )
    assert r["error"] == {
        "code": "tasks.repeat_continues",
        "params": {"task_id": following["id"]},
        "request_id": r["error"]["request_id"],
    }
    # Once the later task no longer repeats, the earlier one can again.
    await api.call("PATCH", f"/tasks/{following['id']}", json={"repeat": None})
    again = await api.call("PATCH", f"/tasks/{task['id']}", json={"repeat": {"frequency": "daily"}})
    assert again["repeat"]["frequency"] == "daily"


async def test_move_between_lists_and_within_a_list(api: Api):
    s = await api.setup()
    pid, winter = s["program"], s["terms"]["winter"]
    shared = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Shared"})
    termed = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Termed", "term_id": winter}
    )
    a = await api.task(pid, "a", list_id=shared["id"])
    b = await api.task(pid, "b", list_id=shared["id"])
    c = await api.task(pid, "c", list_id=shared["id"])
    assert await api.titles(pid, list_id=shared["id"]) == ["a", "b", "c"]
    await api.call("POST", f"/tasks/{c['id']}:move", json={"before_task_id": a["id"]})
    assert await api.titles(pid, list_id=shared["id"]) == ["c", "a", "b"]
    await api.call("POST", f"/tasks/{a['id']}:move", json={"before_task_id": b["id"]})
    await api.call("POST", f"/tasks/{b['id']}:move", json={})
    assert await api.titles(pid, list_id=shared["id"]) == ["c", "a", "b"]
    await api.call("POST", f"/tasks/{a['id']}:move", json={"before_task_id": c["id"]})
    assert await api.titles(pid, list_id=shared["id"]) == ["a", "c", "b"]

    moved = await api.call("POST", f"/tasks/{b['id']}:move", json={"list_id": termed["id"]})
    assert moved["list_id"] == termed["id"]
    back = await api.call("POST", f"/tasks/{b['id']}:move", json={"list_id": None})
    assert back["list_id"] is None
    await api.call(
        "POST",
        f"/tasks/{b['id']}:move",
        json={"list_id": None, "before_task_id": a["id"]},
        status=404,
    )


async def test_clear_completed_by_scope(api: Api):
    s = await api.setup()
    pid, courses = s["program"], s["courses"]
    lst = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "L"})
    done = [
        await api.task(pid, "in list", list_id=lst["id"]),
        await api.task(pid, "in course", course_id=courses["aps"]),
        await api.task(pid, "plain"),
    ]
    for t in done:
        await api.call("POST", f"/tasks/{t['id']}:complete", json={})
    await api.task(pid, "open")
    r = await api.call(
        "POST", f"/programs/{pid}/tasks:clear-completed", json={"list_id": lst["id"]}
    )
    assert r == {"deleted": 1}
    r = await api.call(
        "POST", f"/programs/{pid}/tasks:clear-completed", json={"course_id": courses["aps"]}
    )
    assert r == {"deleted": 1}
    r = await api.call("POST", f"/programs/{pid}/tasks:clear-completed", json={})
    assert r == {"deleted": 1}
    assert await api.titles(pid, view="all", completed="include") == ["open"]
    r = await api.call("POST", f"/programs/{pid}/tasks:clear-completed", json={})
    assert r == {"deleted": 0}


# --- cleanup after academic changes ---------------------------------------------------------


async def test_deleting_a_course_keeps_its_tasks(api: Api):
    s = await api.setup()
    pid, courses = s["program"], s["courses"]
    task = await api.task(pid, course_id=courses["aps"])
    await api.call("DELETE", f"/courses/{courses['aps']}")
    kept = await api.call("GET", f"/tasks/{task['id']}")
    assert kept["course_id"] is None


async def test_deleting_a_term_removes_its_lists_and_moves_tasks_to_the_inbox(api: Api):
    s = await api.setup()
    pid, terms = s["program"], s["terms"]
    termed = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Labs", "term_id": terms["winter"]}
    )
    shared = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Shared"})
    in_termed = await api.task(pid, "in termed", list_id=termed["id"])
    in_shared = await api.task(pid, "in shared", list_id=shared["id"], due_date="2026-02-01")
    await api.call("DELETE", f"/terms/{terms['winter']}")
    lists = await api.call("GET", f"/programs/{pid}/task-lists")
    assert [i["id"] for i in lists["items"]] == [shared["id"]]
    moved = await api.call("GET", f"/tasks/{in_termed['id']}")
    assert moved["list_id"] is None
    kept = await api.call("GET", f"/tasks/{in_shared['id']}")
    assert kept["list_id"] == shared["id"]
    # Due in no term any more: the remaining term shows it.
    assert await api.titles(pid, term_id=terms["fall"]) == ["in termed", "in shared"]


async def test_deleting_a_program_removes_its_lists_and_tasks(
    api: Api, app: FastAPI, user: UserHandle
):
    s = await api.setup()
    pid = s["program"]
    await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "L"})
    await api.task(pid)
    # The last Program cannot go.
    await api.call("POST", "/programs", json={"name": "Other", "timezone": "America/Toronto"})
    await api.call("DELETE", f"/programs/{pid}")
    async with system_ctx(app.state, user.id) as ctx:
        from sqlalchemy import func, select

        from semestra.modules.tasks.models import TasksItem, TasksList

        assert (
            await ctx.run(lambda c: c.db.scalar(select(func.count()).select_from(TasksItem))) == 0
        )
        assert (
            await ctx.run(lambda c: c.db.scalar(select(func.count()).select_from(TasksList))) == 0
        )


# --- calendar and agent surface -------------------------------------------------------------


async def test_the_calendar_source_lists_dated_tasks(app: FastAPI, api: Api, user: UserHandle):
    s = await api.setup()
    pid, courses = s["program"], s["courses"]
    await api.task(pid, "overdue", due_date="2026-01-10")
    await api.task(
        pid,
        "in",
        due_date="2026-01-20",
        due_time="09:30",
        course_id=courses["aps"],
        location="EX 100",
    )
    await api.task(pid, "edge", due_date="2026-02-01")
    finished = await api.task(pid, "finished", due_date="2026-01-21")
    await api.call("POST", f"/tasks/{finished['id']}:complete", json={})
    await api.task(pid, "undated")
    zone = ZoneInfo("America/Toronto")

    async def occurrences(**kwargs: Any) -> list[Occurrence]:
        q = OccurrenceQuery(
            program_id=pid,
            range_start=datetime(2026, 1, 15, tzinfo=zone).astimezone(UTC),
            range_end=datetime(2026, 2, 1, tzinfo=zone).astimezone(UTC),
            **kwargs,
        )
        async with system_ctx(app.state, user.id) as ctx:
            return await collect(ctx, q, ["tasks.due"])

    item, done = sorted(await occurrences(), key=lambda o: o.start_at)
    assert (item.title, item.kind, item.all_day, item.status) == ("in", "task", False, None)
    # A finished task stays on its day, marked done; only unfinished ones come along as overdue.
    assert (done.title, done.status) == ("finished", "done")
    assert item.start_at == datetime(2026, 1, 20, 9, 30, tzinfo=zone).astimezone(UTC)
    assert item.color_ref is not None
    assert (item.course_id, item.location) == (courses["aps"], "EX 100")
    late = sorted(await occurrences(include_overdue=True), key=lambda o: o.start_at)
    assert [(o.title, o.status) for o in late] == [
        ("overdue", "overdue"),
        ("in", None),
        ("finished", "done"),
    ]
    assert late[0].all_day
    assert [o.title for o in await occurrences(course_ids=frozenset([courses["aps"]]))] == ["in"]
    # The calendar collects it with the other sources.
    async with system_ctx(app.state, user.id) as ctx:
        merged = await collect(
            ctx,
            OccurrenceQuery(
                pid,
                datetime(2026, 1, 15, tzinfo=zone).astimezone(UTC),
                datetime(2026, 2, 1, tzinfo=zone).astimezone(UTC),
            ),
            ["tasks.due"],
        )
    assert [o.title for o in merged] == ["in", "finished"]


@pytest.mark.parametrize("zone_name", ["Pacific/Auckland", "Pacific/Pago_Pago"])
async def test_the_calendar_source_keeps_the_local_days_far_from_utc(
    app: FastAPI, api: Api, user: UserHandle, zone_name: str
):
    program = await api.call("POST", "/programs", json={"name": "Far", "timezone": zone_name})
    pid = program["id"]
    await api.task(pid, "day before", due_date="2026-01-14")
    await api.task(pid, "late the day before", due_date="2026-01-14", due_time="23:30")
    await api.task(pid, "early first day", due_date="2026-01-15", due_time="00:30")
    await api.task(pid, "first day", due_date="2026-01-15")
    await api.task(pid, "late last day", due_date="2026-01-31", due_time="23:30")
    await api.task(pid, "day after", due_date="2026-02-01")
    await api.task(pid, "early day after", due_date="2026-02-01", due_time="00:30")
    zone = ZoneInfo(zone_name)
    q = OccurrenceQuery(
        program_id=pid,
        range_start=datetime(2026, 1, 15, tzinfo=zone).astimezone(UTC),
        range_end=datetime(2026, 2, 1, tzinfo=zone).astimezone(UTC),
    )
    async with system_ctx(app.state, user.id) as ctx:
        titles = {o.title for o in await collect(ctx, q, ["tasks.due"])}
    assert titles == {"early first day", "first day", "late last day"}


async def test_the_calendar_reads_courses_once_however_many_have_tasks(app: FastAPI, api: Api):
    s = await api.setup()
    pid, terms = s["program"], s["terms"]
    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(args[2])

    async def calendar_queries() -> int:
        statements.clear()
        await api.call(
            "GET", f"/programs/{pid}/calendar", params={"start": "2026-01-12", "end": "2026-01-19"}
        )
        return len(statements)

    await api.task(pid, "one", due_date="2026-01-14", course_id=s["courses"]["aps"])
    event.listen(app.state.engine, "before_cursor_execute", count)
    try:
        before = await calendar_queries()
        for n in range(5):
            course = await api.call(
                "POST",
                f"/programs/{pid}/courses",
                json={"title": f"C{n}", "code": f"CSC{n}00H1", "term_ids": [terms["winter"]]},
            )
            await api.task(pid, f"t{n}", due_date="2026-01-15", course_id=course["id"])
        assert await calendar_queries() == before
    finally:
        event.remove(app.state.engine, "before_cursor_execute", count)


async def test_only_completed_returns_the_finished_tasks_of_a_view(api: Api):
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "open")
    done = await api.task(pid, "done")
    await api.call("POST", f"/tasks/{done['id']}:complete", json={})
    assert await api.titles(pid, view="all", completed="only") == ["done"]
    assert await api.titles(pid, view="inbox", completed="only") == ["done"]
    assert await api.titles(pid, view="today", completed="only") == []  # it has no date


async def test_clear_completed_in_a_term_includes_tasks_without_a_term(api: Api):
    s = await api.setup()
    pid, winter = s["program"], s["terms"]["winter"]
    done = [
        await api.task(pid, "no term"),
        await api.task(pid, "winter", due_date="2026-02-01"),
        await api.task(pid, "fall", due_date="2025-10-01"),
    ]
    for t in done:
        await api.call("POST", f"/tasks/{t['id']}:complete", json={})
    r = await api.call("POST", f"/programs/{pid}/tasks:clear-completed", json={"term_id": winter})
    assert r == {"deleted": 2}  # what the winter view shows: its own and the term-less ones
    assert await api.titles(pid, view="completed") == ["fall"]


async def test_clearing_a_term_leaves_another_terms_lists_alone(api: Api):
    """Clearing the fall page deletes what it counts as completed: not the finished tasks of the
    winter list, which belong to winter (also for one course, a full-year one)."""
    s = await api.setup()
    pid, fall, winter = s["program"], s["terms"]["fall"], s["terms"]["winter"]
    year = s["courses"]["year"]
    winter_list = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Winter list", "term_id": winter}
    )
    for title, course_id in (("Errand", None), ("Problem set", year)):
        task = await api.task(
            pid, title, list_id=winter_list["id"], course_id=course_id, due_date="2026-02-10"
        )
        await api.call("POST", f"/tasks/{task['id']}:complete", json={})

    for scope in ({"term_id": fall, "course_id": year}, {"term_id": fall}):
        counts = await api.call("GET", f"/programs/{pid}/task-counts", params=scope)
        cleared = await api.call("POST", f"/programs/{pid}/tasks:clear-completed", json=scope)
        assert cleared["deleted"] == counts["completed"] == 0
    assert await api.titles(pid, view="completed", term_id=winter) == ["Problem set", "Errand"]


async def test_completed_count_in_a_term_includes_tasks_without_a_term(api: Api):
    s = await api.setup()
    pid, winter = s["program"], s["terms"]["winter"]
    for title, due in (("no term", None), ("winter", "2026-02-01"), ("fall", "2025-10-01")):
        task = await api.task(pid, title, due_date=due)
        await api.call("POST", f"/tasks/{task['id']}:complete", json={})
    await api.task(pid, "open", due_date="2026-02-02")
    counts = await api.call("GET", f"/programs/{pid}/task-counts", params={"term_id": winter})
    assert counts["completed"] == 2
    assert (await api.call("GET", f"/programs/{pid}/task-counts"))["completed"] == 3


async def test_agent_find_and_field_selection(app: FastAPI, api: Api, user: UserHandle):
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "Write lab report", due_date="2026-02-01")
    await api.task(pid, "Buy milk")
    async with system_ctx(app.state, user.id) as ctx:
        ctx.actor = "agent"
        found = await registry.invoke(
            ctx, "tasks.item.find", {"query": "lab report", "program_id": pid}, "agent"
        )
        assert [c["title"] for c in cast("dict[str, Any]", found)["items"]] == ["Write lab report"]
        slim = await registry.invoke(
            ctx, "tasks.item.query", {"program_id": pid, "fields": ["title"]}, "agent"
        )
        assert all(set(i) == {"id", "title"} for i in cast("dict[str, Any]", slim)["items"])
        # Without a Program: the user's only one, as for the other lookups.
        found = await registry.invoke(ctx, "tasks.item.find", {"query": "milk"}, "agent")
        assert [c["title"] for c in cast("dict[str, Any]", found)["items"]] == ["Buy milk"]
        fuzzy = await ctx.run(service.find_tasks, TaskFindInput(query="milk", program_id=pid))
        assert fuzzy.items[0].title == "Buy milk"
        made = await registry.invoke(
            ctx, "tasks.item.create", {"program_id": pid, "title": "Read ch. 3"}, "agent"
        )
        made_id = cast("dict[str, Any]", made)["id"]
        full = await registry.invoke(ctx, "tasks.item.get", {"task_id": made_id}, "http")
        assert cast("Task", full).source_kind == "agent"
        # Refused in the check, so before the assistant's confirmation card.
        for kind in ("lms",):
            with pytest.raises(AppError) as refused:
                await registry.validate(
                    ctx,
                    registry.get("tasks.item.create_many"),
                    {"program_id": pid, "items": [{"title": "x", "source_kind": kind}]},
                    "agent",
                )
            [error] = refused.value.params["errors"]
            assert error["loc"] == ["items", 0, "source_kind"]
    await api.call("GET", "/tasks/find", status=404)


# --- tasks from assessments -----------------------------------------------------------------


async def assessment(api: Api, course_id: str, title: str, **body: Any) -> dict[str, Any]:
    return await api.call(
        "POST", f"/courses/{course_id}/assessments", json={"title": title, **body}
    )


async def test_every_dated_assessment_has_one_task(api: Api):
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    await assessment(api, aps, "Midterm", due_date="2026-02-10", due_time="10:00")
    await assessment(api, aps, "Scored", due_date="2026-02-11", score_percentage=90)
    await assessment(api, aps, "Dropped", due_date="2026-02-12", dropped=True)
    await assessment(api, aps, "Past", due_date="2026-01-12", due_time="09:00")
    undated = await assessment(api, aps, "Undated")
    page = await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "include"})
    rows = {t["title"]: t for t in page["items"]}
    assert sorted(rows) == [
        "APS105H1 · Dropped",
        "APS105H1 · Midterm",
        "APS105H1 · Past",
        "APS105H1 · Scored",
    ]
    task = rows["APS105H1 · Midterm"]
    assert (task["due_date"], task["due_time"]) == ("2026-02-10", "10:00:00")
    assert (task["priority"], task["completed_at"]) == ("medium", None)
    assert task["course_id"] == aps
    assert await api.terms_of(s, task["id"]) == {"winter"}
    assert task["assessment_id"] is not None
    # Graded or dropped: nothing left to hand in.
    assert rows["APS105H1 · Scored"]["completed_at"] is not None
    assert rows["APS105H1 · Dropped"]["completed_at"] is not None
    # Already past due when it is added: open (overdue) until the user says it was handed in.
    assert rows["APS105H1 · Past"]["completed_at"] is None

    await api.call("PATCH", f"/assessments/{undated['id']}", json={"title": "Undated 1"})
    assert len(await api.titles(pid)) == 2  # an update does not create one without a date
    await api.call("PATCH", f"/assessments/{undated['id']}", json={"due_date": "2026-03-01"})
    assert len(await api.titles(pid)) == 3


async def test_assessment_changes_follow_through(app: FastAPI, api: Api, user: UserHandle):
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    a = await assessment(api, aps, "Essay", due_date="2026-02-10")
    [task] = (await api.call("GET", f"/programs/{pid}/tasks"))["items"]
    assert (task["due_date"], task["due_time"]) == ("2026-02-10", None)
    await api.call("PATCH", f"/tasks/{task['id']}", json={"priority": "high"})
    # Title, date and course follow the assessment: changing them on the task is refused,
    # sending them unchanged (a whole form) is fine.
    err = await api.call(
        "PATCH", f"/tasks/{task['id']}", 409, json={"due_date": "2026-02-12", "flagged": True}
    )
    assert err["error"] == {
        "code": "tasks.managed_by_assessment",
        "params": {"assessment_id": a["id"], "fields": ["due"]},
        "request_id": err["error"]["request_id"],
    }
    await api.call(
        "PATCH", f"/tasks/{task['id']}", json={"title": task["title"], "due_date": "2026-02-10"}
    )
    # The assistant gets the same answer before its confirmation card.
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(AppError) as refused:
            await registry.validate(
                ctx,
                registry.get("tasks.item.update"),
                {"task_id": task["id"], "title": "Essay draft"},
                "agent",
            )
    assert refused.value.code == "tasks.managed_by_assessment"
    # It goes only with its assessment.
    err = await api.call("DELETE", f"/tasks/{task['id']}", 409)
    assert err["error"]["params"]["fields"] == ["delete"]

    await api.call(
        "PATCH", f"/assessments/{a['id']}", json={"due_date": "2026-02-14", "due_time": "23:00"}
    )
    moved = await api.call("GET", f"/tasks/{task['id']}")
    assert (moved["due_date"], moved["due_time"]) == ("2026-02-14", "23:00:00")
    assert moved["priority"] == "high"  # the user's edit survives

    await api.call("PATCH", f"/assessments/{a['id']}", json={"score_percentage": 88})
    assert (await api.call("GET", f"/tasks/{task['id']}"))["completed_at"] is not None

    # Deleting the assessment deletes its task, finished or not, and says so.
    with collect_events(app, user.id) as messages:
        await api.call("DELETE", f"/assessments/{a['id']}", headers={"X-Request-ID": "req-1"})
    await api.call("GET", f"/tasks/{task['id']}", 404)
    [deleted] = [m for m in messages if m["type"] == "tasks.item.deleted"]
    assert deleted["data"]["task_ids"] == [task["id"]]
    # The gradebook's request caused it: its tab skips only what it fetched again after it.
    assert deleted["origin"] == "req-1"

    # Losing the due date removes the task as well.
    third = await assessment(api, aps, "Project", due_date="2026-03-05")
    assert len(await api.titles(pid)) == 1
    await api.call("PATCH", f"/assessments/{third['id']}", json={"due_date": None})
    assert await api.titles(pid) == []


async def test_a_reopened_assessment_task_stays_open_until_the_score_changes_again(api: Api):
    """Finishing follows the moment of scoring, not the state: a to-do the user reopened is not
    ticked again by an unrelated edit of its assessment, only by the next score change."""
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    a = await assessment(api, aps, "Essay", due_date="2026-02-10", score_percentage=70)
    [task] = (await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "include"}))[
        "items"
    ]
    assert task["completed_at"] is not None
    await api.call("POST", f"/tasks/{task['id']}:complete", json={"completed": False})

    for edit in ({"title": "Essay 1"}, {"weight": 10}, {"due_date": "2026-02-12"}):
        await api.call("PATCH", f"/assessments/{a['id']}", json=edit)
        assert (await api.call("GET", f"/tasks/{task['id']}"))["completed_at"] is None, edit

    await api.call("PATCH", f"/assessments/{a['id']}", json={"score_percentage": 80})
    assert (await api.call("GET", f"/tasks/{task['id']}"))["completed_at"] is not None


async def test_a_batch_finishes_only_the_tasks_of_the_assessments_whose_score_changed(api: Api):
    """One update of several assessments: the one that only changed its weight leaves its
    reopened to-do alone, even though another in the batch was dropped."""
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    a = await assessment(api, aps, "Essay", due_date="2026-02-10", dropped=True)
    b = await assessment(api, aps, "Quiz", due_date="2026-02-11")
    by_title = {
        t["title"]: t
        for t in (await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "include"}))[
            "items"
        ]
    }
    task_a, task_b = by_title["APS105H1 · Essay"], by_title["APS105H1 · Quiz"]
    assert (task_a["completed_at"] is None) is False
    await api.call("POST", f"/tasks/{task_a['id']}:complete", json={"completed": False})

    await api.call(
        "POST",
        f"/courses/{aps}/assessments:update",
        json={"assessment_ids": [a["id"], b["id"]], "weight": 7.77, "dropped": True},
    )
    assert (await api.call("GET", f"/tasks/{task_a['id']}"))["completed_at"] is None
    assert (await api.call("GET", f"/tasks/{task_b['id']}"))["completed_at"] is not None


async def test_a_new_time_zone_keeps_the_days_and_times_deadlines_read_as(api: Api):
    """A deadline is a date (and time) in the Program's zone: moving the Program to another zone
    (a student going home) keeps the assessment and its to-do on the same day and time."""
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    await assessment(api, aps, "Essay", due_date="2026-02-10")
    await assessment(api, aps, "Quiz", due_date="2026-02-11", due_time="09:00")
    await api.call("PATCH", f"/programs/{pid}", json={"timezone": "Asia/Shanghai"})
    page = await api.call("GET", f"/courses/{aps}/assessments")
    essay, quiz = (next(a for a in page["items"] if a["title"] == t) for t in ("Essay", "Quiz"))
    assert (essay["due_date"], essay["due_time"]) == ("2026-02-10", None)
    assert (quiz["due_date"], quiz["due_time"]) == ("2026-02-11", "09:00:00")
    # Its moment is read in the new zone: 09:00 in Shanghai.
    assert quiz["due_at"] == "2026-02-11T01:00:00Z"
    tasks = {t["title"]: t for t in (await api.call("GET", f"/programs/{pid}/tasks"))["items"]}
    assert (tasks["APS105H1 · Essay"]["due_date"], tasks["APS105H1 · Essay"]["due_time"]) == (
        "2026-02-10",
        None,
    )
    assert tasks["APS105H1 · Quiz"]["due_time"] == "09:00:00"


async def test_assessment_due_dates_reach_the_calendar_through_their_tasks(
    app: FastAPI, api: Api, user: UserHandle
):
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    await assessment(api, aps, "Midterm", due_date="2026-02-10")
    await api.task(pid, "Own task", due_date="2026-02-10")
    zone = ZoneInfo("America/Toronto")
    async with system_ctx(app.state, user.id) as ctx:
        merged = await collect(
            ctx,
            OccurrenceQuery(
                pid,
                datetime(2026, 2, 1, tzinfo=zone).astimezone(UTC),
                datetime(2026, 3, 1, tzinfo=zone).astimezone(UTC),
            ),
        )
    assert sorted((o.source, o.title) for o in merged) == [
        ("tasks.due", "APS105H1 · Midterm"),
        ("tasks.due", "Own task"),
    ]


async def test_deleting_a_course_settles_the_tasks_of_its_assessments(api: Api):
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    await assessment(api, aps, "Midterm", due_date="2026-02-10")
    done = await assessment(api, aps, "Quiz", due_date="2026-02-01")
    await api.call("PATCH", f"/assessments/{done['id']}", json={"score_percentage": 80})
    own = await api.task(pid, "Own", course_id=aps)
    await api.call("DELETE", f"/courses/{aps}")
    # The assessments' tasks go with them; the user's own task only loses the course.
    page = await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "include"})
    [row] = page["items"]
    assert (row["id"], row["course_id"]) == (own["id"], None)


async def test_lists_and_clearing_never_delete_an_assessment_task(api: Api):
    s = await api.setup()
    pid, aps = s["program"], s["courses"]["aps"]
    a = await assessment(api, aps, "Essay", due_date="2026-02-10", score_percentage=70)
    [task] = (await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "include"}))[
        "items"
    ]
    drop = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Drop"})
    await api.call("POST", f"/tasks/{task['id']}:move", json={"list_id": drop["id"]})
    result = await api.call("DELETE", f"/task-lists/{drop['id']}", params={"delete_tasks": True})
    assert (result["deleted_task_count"], result["moved_task_count"]) == (0, 1)
    await api.call("POST", f"/programs/{pid}/tasks:clear-completed", json={})
    kept = await api.call("GET", f"/tasks/{task['id']}")
    assert (kept["list_id"], kept["assessment_id"]) == (None, a["id"])


async def test_deleting_a_list_with_its_tasks_announces_them(
    api: Api, app: FastAPI, user: UserHandle
):
    s = await api.setup()
    pid = s["program"]
    drop = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Drop"})
    a = await api.task(pid, "a", list_id=drop["id"], due_date="2026-02-01")
    b = await api.task(pid, "b", list_id=drop["id"])
    with collect_events(app, user.id) as messages:
        await api.call("DELETE", f"/task-lists/{drop['id']}", params={"delete_tasks": True})
    [deleted] = [m["data"] for m in messages if m["type"] == "tasks.item.deleted"]
    assert sorted(deleted["task_ids"]) == sorted([a["id"], b["id"]])
    assert "calendar.changed" in [m["type"] for m in messages]


async def test_a_term_list_shows_its_tasks_whatever_term_their_course_gives_them(api: Api):
    s = await api.setup()
    pid, fall = s["program"], s["terms"]["fall"]
    aps = s["courses"]["aps"]  # a winter course
    fall_list = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Fall list", "term_id": fall}
    )
    shared = await api.call("POST", f"/programs/{pid}/task-lists", json={"name": "Shared"})
    task = await api.task(pid, "Winter work", list_id=fall_list["id"], course_id=aps)
    assert await api.terms_of(s, task["id"]) == {"winter"}
    assert await api.titles(pid, list_id=fall_list["id"], term_id=fall) == ["Winter work"]
    counts = await api.call("GET", f"/programs/{pid}/task-counts", params={"term_id": fall})
    assert counts["lists"] == {fall_list["id"]: 1}
    # A Program-wide list still shows only the term's tasks on a term page.
    await api.task(pid, "Winter errand", list_id=shared["id"], due_date="2026-02-01")
    assert await api.titles(pid, list_id=shared["id"], term_id=fall) == []


async def test_a_term_lists_count_matches_its_rows(api: Api):
    """A full-year course's task filed in the fall list but due in winter belongs to winter; the
    fall list still shows it, and its count on the fall page says so."""
    s = await api.setup()
    pid, fall = s["program"], s["terms"]["fall"]
    fall_list = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Fall list", "term_id": fall}
    )
    await api.task(
        pid,
        "Spring essay",
        list_id=fall_list["id"],
        course_id=s["courses"]["year"],
        due_date="2026-02-10",
    )
    rows = await api.titles(pid, list_id=fall_list["id"], term_id=fall)
    counts = await api.call("GET", f"/programs/{pid}/task-counts", params={"term_id": fall})
    assert (rows, counts["lists"]) == (["Spring essay"], {fall_list["id"]: 1})


async def test_saving_on_a_term_page_says_where_a_task_went(api: Api):
    """Created or edited on the fall page, a task the page no longer shows because its term is
    another one (by course and due date) comes back with that term; one the page still shows,
    a change that keeps it in fall, and a call without `viewing` come back without."""
    s = await api.setup()
    pid, fall, winter = s["program"], s["terms"]["fall"], s["terms"]["winter"]
    on_fall = {"viewing": {"term_id": fall}}

    rent = await api.task(pid, "Rent", due_date="2026-01-10", **on_fall)
    assert rent["left_for"] == {"id": winter, "name": "Winter 2026"}
    essay = await api.task(pid, "Essay", due_date="2025-10-01", **on_fall)
    assert essay["left_for"] is None
    assert (await api.task(pid, "Undated", **on_fall))["left_for"] is None  # in every term
    assert (await api.task(pid, "Quiet", due_date="2026-01-10"))["left_for"] is None

    edits = (
        ({"due_date": "2025-11-01"}, None),  # still fall
        ({"course_id": s["courses"]["aps"]}, "Winter 2026"),  # a winter course
    )
    for body, went in edits:
        saved = await api.call("PATCH", f"/tasks/{essay['id']}", json={**body, **on_fall})
        assert (saved["left_for"] or {}).get("name") == went


async def test_a_viewed_term_of_another_program_or_none_is_ignored(api: Api):
    """`viewing` names a term the Program does not have (another Program's, or none): the task
    is saved and comes back without `left_for`, as if the page had not been named."""
    s = await api.setup()
    other = await api.setup()
    for term in (other["terms"]["fall"], "0194c0de-0000-7000-8000-000000000000"):
        saved = await api.task(
            s["program"], "Rent", due_date="2026-01-10", viewing={"term_id": term}
        )
        assert saved["left_for"] is None


async def test_a_task_the_term_page_still_shows_did_not_leave_it(api: Api):
    """In the fall page's own list a full-year course's task due in winter still shows (M05
    §10), so saving it there says nothing; the same task saved on the fall page's All view, or
    moved out of the list, has left. A task the page did not show (opened from a link) did not
    leave it either."""
    s = await api.setup()
    pid, fall = s["program"], s["terms"]["fall"]
    fall_list = await api.call(
        "POST", f"/programs/{pid}/task-lists", json={"name": "Fall list", "term_id": fall}
    )
    year = {"course_id": s["courses"]["year"], "list_id": fall_list["id"]}
    in_list = {"viewing": {"term_id": fall, "list_id": fall_list["id"]}}
    on_fall = {"viewing": {"term_id": fall}}

    filed = await api.task(pid, "Spring essay", due_date="2026-02-10", **year, **in_list)
    assert filed["left_for"] is None
    moved = await api.task(pid, "Spring quiz", due_date="2025-12-01", **year, **in_list)
    patched = await api.call(
        "PATCH", f"/tasks/{moved['id']}", json={"due_date": "2026-02-01", **in_list}
    )
    assert patched["left_for"] is None
    from_all = await api.task(pid, "Spring lab", due_date="2026-02-10", **year, **on_fall)
    assert from_all["left_for"]["name"] == "Winter 2026"
    out = await api.call("PATCH", f"/tasks/{filed['id']}", json={"list_id": None, **in_list})
    assert out["left_for"]["name"] == "Winter 2026"

    elsewhere = await api.task(pid, "Winter errand", due_date="2026-02-01")
    linked = await api.call(
        "PATCH", f"/tasks/{elsewhere['id']}", json={"due_date": "2026-03-01", **on_fall}
    )
    assert linked["left_for"] is None


async def test_pages_report_the_total(api: Api):
    s = await api.setup()
    pid = s["program"]
    for n in range(5):
        task = await api.task(pid, f"t{n}")
        if n < 3:
            await api.call("POST", f"/tasks/{task['id']}:complete", json={})
    page = await api.call("GET", f"/programs/{pid}/tasks", params={"completed": "only", "limit": 2})
    assert (len(page["items"]), page["total"], page["next_cursor"]) == (2, 3, "2")
    open_page = await api.call("GET", f"/programs/{pid}/tasks", params={"limit": 10})
    assert (open_page["total"], open_page["next_cursor"]) == (2, None)
    searched = await api.call("GET", f"/programs/{pid}/tasks", params={"search": "t1"})
    assert searched["total"] == len(searched["items"])


async def test_moving_into_a_used_up_gap_spaces_the_list_out(api: Api):
    s = await api.setup()
    pid = s["program"]
    await api.task(pid, "first")
    last = await api.task(pid, "last")
    names = []
    for n in range(60):  # each move halves the gap between `first` and the one before it
        task = await api.task(pid, f"m{n}")
        await api.call("POST", f"/tasks/{task['id']}:move", json={"before_task_id": last["id"]})
        names.append(f"m{n}")
    assert await api.titles(pid, view="inbox") == ["first", *names, "last"]
