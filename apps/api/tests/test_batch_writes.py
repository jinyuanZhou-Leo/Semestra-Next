"""Batch writes read what their items need once (backend perf plan §5.1): creating twice as many
items in one request runs as many statements. Like `test_query_growth.py`, the check is on how
the count grows, not on the count itself."""

from collections.abc import Awaitable, Callable
from datetime import date, timedelta
from typing import Any

from fastapi import FastAPI
from httpx import AsyncClient

from semestra.core.capability import registry
from semestra.core.context import system_ctx
from semestra.testing import Clock, MakeUser
from tests.test_query_growth import Counter


async def _call(client: AsyncClient, method: str, path: str, body: Any = None) -> Any:
    response = await client.request(method, path, json=body)
    assert response.is_success, f"{method} {path}: {response.status_code} {response.text}"
    return response.json()


async def _course(client: AsyncClient, today: date) -> tuple[str, str, str]:
    program = await _call(
        client, "POST", "/programs", {"name": "Engineering", "timezone": "America/Toronto"}
    )
    term = await _call(
        client,
        "POST",
        f"/programs/{program['id']}/terms",
        {
            "name": "Winter",
            "start_date": (today - timedelta(weeks=3)).isoformat(),
            "end_date": (today + timedelta(weeks=10)).isoformat(),
        },
    )
    term_id = term["term"]["id"]
    course = await _call(
        client,
        "POST",
        f"/programs/{program['id']}/courses",
        {"code": "ECE201H1", "title": "Circuits", "term_ids": [term_id]},
    )
    return program["id"], term_id, course["id"]


async def test_batch_creates_read_once(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: Callable[[AsyncClient, Any], Awaitable[str]],
    clock: Clock,
) -> None:
    await login_as(client, await make_user())
    today = clock.now.date()
    program_id, term_id, course_id = await _course(client, today)
    counter = Counter(app)

    async def events(n: int) -> int:
        day = today + timedelta(days=3)
        body = {
            "events": [
                {
                    "title": f"Review {n}-{k}",
                    "start_at": f"{day + timedelta(days=k % 7)}T10:00:00",
                    "end_at": f"{day + timedelta(days=k % 7)}T11:00:00",
                    "course_id": course_id,
                    "term_id": term_id,
                    "type_code": "TUT",
                }
                for k in range(n)
            ]
        }
        with counter.counting():
            await _call(client, "POST", f"/programs/{program_id}/events:batch", body)
        return counter.n

    async def assessments(n: int) -> int:
        # Each gets a to-do (M05 §3), made in the same request.
        body = {
            "assessments": [
                {
                    "title": f"Quiz {n}-{k}",
                    "weight": 1,
                    "due_date": (today + timedelta(days=k)).isoformat(),
                }
                for k in range(n)
            ]
        }
        with counter.counting():
            await _call(client, "POST", f"/courses/{course_id}/assessments:batch", body)
        return counter.n

    assert await events(5) == await events(10)
    assert await assessments(5) == await assessments(10)


async def test_import_commit_writes_items_together(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: Callable[[AsyncClient, Any], Awaitable[str]],
    clock: Clock,
) -> None:
    """An import's events go in one call (M08 §5): committing twice as many runs as many
    statements."""
    await login_as(client, await make_user())
    today = clock.now.date()
    program_id, term_id, _ = await _course(client, today)
    counter = Counter(app)

    async def commit(n: int) -> int:
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN"]
        for k in range(n):
            day = (today + timedelta(days=k + 1)).strftime("%Y%m%d")
            lines += ["BEGIN:VEVENT", f"UID:{n}-{k}", f"SUMMARY:Deadline {n}-{k}",
                      f"DTSTART;VALUE=DATE:{day}", "END:VEVENT"]  # fmt: skip
        body = ("\r\n".join([*lines, "END:VCALENDAR"]) + "\r\n").encode()
        response = await client.post(
            "/imports/uploads", files={"file": ("dates.ics", body, "text/calendar")}
        )
        assert response.is_success, response.text
        session = await _call(
            client,
            "POST",
            f"/programs/{program_id}/imports",
            {"source_kind": "ics", "target": {"kind": "term", "term_id": term_id},
             "upload_ids": [response.json()["id"]]},
        )  # fmt: skip
        with counter.counting():
            done = await _call(client, "POST", f"/imports/{session['id']}:commit", {})
        assert (done["created"], done["failed"]) == (n, 0)
        return counter.n

    assert await commit(5) == await commit(10)


async def test_upload_reads_once(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: Callable[[AsyncClient, Any], Awaitable[str]],
    clock: Clock,
) -> None:
    """Uploading twice as many files in one request (M07 §2.2) runs as many statements: the
    quota, the course's settings and the files' earlier jobs are read once for the batch.
    Checking twice as many files for duplicates first does too."""
    await login_as(client, await make_user())
    _, _, course_id = await _course(client, clock.now.date())
    counter = Counter(app)

    async def upload(n: int) -> int:
        files = [("files", (f"notes-{n}-{k}.txt", f"page {n} {k}".encode(), "text/plain"))
                 for k in range(n)]  # fmt: skip
        with counter.counting():
            response = await client.post(f"/courses/{course_id}/files", files=files)
        assert response.is_success, response.text
        assert len(response.json()["items"]) == n
        return counter.n

    async def check(n: int) -> int:
        body = {"files": [{"name": f"notes-5-{k}.txt", "size": 8} for k in range(n)]}
        with counter.counting():
            await _call(client, "POST", f"/courses/{course_id}/files:check-duplicates", body)
        return counter.n

    assert await upload(5) == await upload(10)
    assert await check(5) == await check(10)


async def test_import_review_edit_reads_courses_once(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: Callable[[AsyncClient, Any], Awaitable[str]],
    clock: Clock,
) -> None:
    """Editing one item of an import checks the whole session again (M08 §4) with what it needs
    of every course read at once: a session over twice as many courses runs as many
    statements."""
    user = await make_user()
    await login_as(client, user)
    today = clock.now.date()
    program_id, term_id, _ = await _course(client, today)
    counter = Counter(app)

    async def edit(n: int) -> int:
        items: list[dict[str, Any]] = []
        for k in range(n):
            course = await _call(
                client,
                "POST",
                f"/programs/{program_id}/courses",
                {"code": f"MAT{n}{k:02d}H1", "title": f"Course {n}-{k}", "term_ids": [term_id]},
            )
            await _call(
                client,
                "POST",
                f"/courses/{course['id']}/assessments",
                {"title": "Midterm", "weight": 30},
            )
            items.append(
                {"type": "assessment", "data": {"course_ref": f"course:{course['id']}",
                                                 "title": "Final", "weight": 40}}
            )  # fmt: skip
        async with system_ctx(app.state, user.id) as ctx:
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
                {"session_id": session["id"], "ready": True, "items": items},
                "agent",
            )
            await ctx.db.commit()
        assert isinstance(added, dict)
        item_id = added["items"][0]["id"]
        with counter.counting():
            await _call(
                client,
                "PATCH",
                f"/imports/{session['id']}/items/{item_id}",
                {"data": {"weight": 45}},
            )
        return counter.n

    assert await edit(2) == await edit(4)
