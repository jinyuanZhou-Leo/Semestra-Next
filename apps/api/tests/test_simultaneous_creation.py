"""Two requests that make the same thing at once: both look, neither finds it, both write it. The
database keeps one; the other request answers as if it had come second, never with a 500."""

import asyncio
import threading
from collections.abc import Generator
from contextlib import contextmanager
from typing import Any, cast

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import Engine, event

from semestra.core.db import write_queue
from semestra.modules.agent import outcome
from semestra.testing import TEST_ORIGIN, MakeUser


class Held:
    """The first INSERT into `table`, held just before the database gets it."""

    def __init__(self) -> None:
        self.arrived = threading.Event()
        self.go_on = threading.Event()


@contextmanager
def hold_first_insert(app: FastAPI, table: str) -> Generator[Held]:
    held = Held()

    def before(conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        if statement.startswith(f"INSERT INTO {table} ") and not held.arrived.is_set():
            # Holding the write lock here would only make the other request wait for it.
            queue = write_queue(app.state.engine)
            assert queue.holder() is not conn.connection.dbapi_connection
            held.arrived.set()
            assert held.go_on.wait(10)

    # On the class: it runs before the engine's own listener, which takes the write lock.
    event.listen(Engine, "before_cursor_execute", before)
    try:
        yield held
    finally:
        held.go_on.set()
        event.remove(Engine, "before_cursor_execute", before)


def fill(value: Any, ids: dict[str, str]) -> Any:
    """`value` with its `{fall}`-style placeholders filled in."""
    if isinstance(value, str):
        return value.format(**ids)
    if isinstance(value, list):
        return [fill(v, ids) for v in cast(list[Any], value)]
    if isinstance(value, dict):
        return {k: fill(v, ids) for k, v in cast(dict[str, Any], value).items()}
    return value


async def both(
    app: FastAPI, client: AsyncClient, table: str, method: str, path: str, body: Any
) -> tuple[Response, Response]:
    """The same request twice, the second one complete while the first is about to write."""
    with hold_first_insert(app, table) as held:
        first = asyncio.create_task(client.request(method, path, json=body))
        assert await asyncio.to_thread(held.arrived.wait, 10)
        second = await client.request(method, path, json=body)
        held.go_on.set()
        return second, await first


@pytest.fixture
async def ids(client: AsyncClient, make_user: MakeUser, login_as: Any) -> dict[str, str]:
    user = await make_user()
    await login_as(client, user)

    async def post(path: str, body: dict[str, Any]) -> Any:
        r = await client.post(path, json=body)
        assert r.status_code < 300, r.text
        return r.json()

    program = (await post("/programs", {"name": "BSc", "timezone": "UTC"}))["id"]
    terms = [
        (
            await post(
                f"/programs/{program}/terms",
                {"name": name, "start_date": start, "end_date": end},
            )
        )["term"]["id"]
        for name, start, end in (
            ("Fall", "2026-09-07", "2026-12-18"),
            ("Winter", "2027-01-04", "2027-04-16"),
        )
    ]
    course = await post(
        f"/programs/{program}/courses", {"title": "Calculus", "term_ids": terms[:1]}
    )
    return {
        "user": user.id,
        "program": program,
        "fall": terms[0],
        "winter": terms[1],
        "course": course["id"],
    }


@pytest.mark.parametrize(
    ("table", "path", "body", "code"),
    [
        (
            "grading_categories",
            "/courses/{course}/grading-categories",
            {"key": "essays", "name": "Essays"},
            "grading.category_key_conflict",
        ),
        (
            "tasks_lists",
            "/programs/{program}/task-lists",
            {"name": "Errands", "term_id": "{fall}"},
            "tasks.list_name_conflict",
        ),
        (
            "files_folders",
            "/courses/{course}/folders",
            {"name": "Slides"},
            "files.folder_name_taken",
        ),
        (
            "schedule_event_types",
            "/programs/{program}/event-types",
            {"code": "WRK", "name": "Workshop"},
            "common.conflict",
        ),
    ],
)
async def test_the_second_is_told_that_it_exists(
    app: FastAPI,
    client: AsyncClient,
    ids: dict[str, str],
    table: str,
    path: str,
    body: dict[str, Any],
    code: str,
):
    won, lost = await both(app, client, table, "POST", fill(path, ids), fill(body, ids))
    assert won.status_code < 300, won.text
    assert (lost.status_code, lost.json()["error"]["code"]) == (409, code)


@pytest.mark.parametrize(
    ("table", "method", "path", "body"),
    [
        ("settings_ui_state", "PUT", "/me/ui-state/tasks.sort", {"value": "due"}),
        ("settings_preferences", "PATCH", "/me/preferences", {"theme": "dark"}),
        (
            "layouts_nav",
            "PUT",
            "/layouts/nav/course",
            {"order": ["tasks", "files"], "hidden": []},
        ),
        (
            "academics_course_terms",
            "PUT",
            "/courses/{course}/terms",
            {"term_ids": ["{fall}", "{winter}"]},
        ),
        (
            "tasks_items",
            "POST",
            "/programs/{program}/tasks:batch",
            {"items": [{"title": "Read", "source_kind": "lms_announcement", "source_ref": "a"}]},
        ),
    ],
)
async def test_both_succeed_where_repeating_changes_nothing(
    app: FastAPI,
    client: AsyncClient,
    ids: dict[str, str],
    table: str,
    method: str,
    path: str,
    body: Any,
):
    won, lost = await both(app, client, table, method, fill(path, ids), fill(body, ids))
    assert won.status_code < 300, won.text
    assert lost.status_code < 300, lost.text
    if table == "tasks_items":
        page = (await client.get(f"/programs/{ids['program']}/tasks")).json()
        assert [t["title"] for t in page["items"]] == ["Read"]


async def test_sem_is_told_to_look_again(app: FastAPI, client: AsyncClient, ids: dict[str, str]):
    args = {"program_id": ids["program"], "term_id": ids["fall"], "name": "Errands"}
    with hold_first_insert(app, "tasks_lists") as held:
        first = asyncio.create_task(
            outcome.invoke(app.state, ids["user"], None, "tasks.list.create", args)
        )
        assert await asyncio.to_thread(held.arrived.wait, 10)
        r = await client.post(
            f"/programs/{ids['program']}/task-lists",
            json={"name": "Errands", "term_id": ids["fall"]},
        )
        assert r.status_code < 300, r.text
        held.go_on.set()
        lost = await first
    assert (lost.ok, lost.error_code) == (False, "common.conflict")


async def test_a_fault_is_answered_like_every_other_error(app: FastAPI, client: AsyncClient):
    async def broken() -> None:
        raise RuntimeError("a bug")

    app.add_api_route("/broken", broken)
    # As a server does: the exception goes to the log, the answer to the client.
    transport = ASGITransport(app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url=TEST_ORIGIN) as c:
        r = await c.get(
            "/broken", headers={"Origin": "http://localhost:5173", "X-Request-ID": "abc"}
        )
    assert r.status_code == 500
    assert r.json() == {"error": {"code": "common.internal", "params": {}, "request_id": "abc"}}
    # The web app on another origin can read it.
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert r.headers["x-request-id"] == "abc"
