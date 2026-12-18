"""Planning reminders (M18 §4) reads first and writes only what changed, in one short write at
the end; a user's plans run one at a time, and what is asked meanwhile is merged into one run.

It used to delete every pending reminder first and work the plan out after, holding SQLite's
write lock throughout (each calendar change, each to-do checked off), and every request planned
on its own."""

import asyncio
from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import AsyncExitStack, contextmanager
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import event, select, update

from semestra.core.context import Ctx, own_session, system_ctx
from semestra.core.events import drain
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.notifications import reminders
from semestra.modules.notifications.models import NotificationsReminder
from semestra.modules.settings.models import SettingsUiState
from semestra.testing import MakeUser, UserHandle, direct_session

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]
DEVICE = {
    "endpoint": "https://fcm.googleapis.com/fcm/send/device-1",
    "p256dh": (
        "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM"
    ),
    "auth": "tBHItJI5svbpez7KI4CCXg",
}


@pytest.fixture
async def program_id(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> str:
    await login_as(client, await make_user())
    r = await client.post("/programs", json={"name": "BASc", "timezone": "America/Toronto"})
    pid = r.json()["id"]
    # 2026-01-15 07:00 in Toronto: due at 10:00 there, reminded an hour before.
    r = await client.post(
        f"/programs/{pid}/tasks",
        json={"title": "Lab report", "due_date": "2026-01-15", "due_time": "10:00:00"},
    )
    assert r.status_code == 200, r.text
    assert (await client.post("/me/notifications/devices", json=DEVICE)).status_code == 200
    return pid


@contextmanager
def writes_to_reminders(app: FastAPI) -> Iterator[list[str]]:
    written: list[str] = []

    def note(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        words = statement.lstrip().split(None, 3)
        if words[0].upper() in ("INSERT", "UPDATE", "DELETE") and (
            "notifications_reminders" in statement
        ):
            written.append(words[0].upper())

    event.listen(app.state.engine, "before_cursor_execute", note)
    try:
        yield written
    finally:
        event.remove(app.state.engine, "before_cursor_execute", note)


def user_id_of(app: FastAPI, program_id: str) -> str:
    with direct_session(app) as db:
        program = db.get(AcademicsProgram, program_id)
        assert program is not None
        return program.user_id


def planned(app: FastAPI) -> list[tuple[str, str]]:
    with direct_session(app) as db:
        rows = db.scalars(select(NotificationsReminder).order_by(NotificationsReminder.key)).all()
        return [(r.kind, r.params["title"]) for r in rows if r.kind == "task"]


async def test_planning_again_writes_only_what_changed(
    app: FastAPI, client: AsyncClient, program_id: str
):
    user_id = user_id_of(app, program_id)
    await drain(app.state)
    assert planned(app) == [("task", "Lab report")]

    with writes_to_reminders(app) as written:
        await reminders.replan_user(app.state, user_id)
    assert written == []  # nothing changed: no write, so no write lock

    [task] = (await client.get(f"/programs/{program_id}/tasks")).json()["items"]
    with writes_to_reminders(app) as written:  # renaming it plans again (M18 §4)
        await client.patch(f"/tasks/{task['id']}", json={"title": "Lab report 2"})
        await drain(app.state)
    assert written == ["UPDATE"]  # the one reminder, kept in place
    assert planned(app) == [("task", "Lab report 2")]


async def test_planning_reads_without_holding_the_write_lock(
    app: FastAPI, program_id: str, monkeypatch: pytest.MonkeyPatch
):
    """While a plan works out its reminders, someone else can write: a plan of a source that
    writes through another session meanwhile (a request, the minute tick) goes through. It
    used to wait for the plan's own lock for `busy_timeout` and fail with "database is locked"."""
    user_id = user_id_of(app, program_id)
    await drain(app.state)

    async def plan(
        ctx: Ctx, programs: Sequence[AcademicsProgram], since: datetime, end: datetime
    ) -> list[reminders.Planned]:
        def write(db: Any) -> None:
            db.add(SettingsUiState(user_id=user_id, key="elsewhere", value=1))
            db.commit()

        await own_session(app.state, write)
        return []

    async def message(ctx: Ctx, row: NotificationsReminder) -> None:
        return None

    monkeypatch.setitem(
        reminders._EXTRA,  # pyright: ignore[reportPrivateUsage]
        "test",
        reminders.ReminderSource(plan=plan, message=message),
    )
    await reminders.replan_user(app.state, user_id)
    assert planned(app) == [("task", "Lab report")]


async def test_plans_asked_while_one_runs_are_merged_into_one(
    app: FastAPI, client: AsyncClient, program_id: str, monkeypatch: pytest.MonkeyPatch
):
    user_id = user_id_of(app, program_id)
    other = (
        await client.post("/programs", json={"name": "Minor", "timezone": "America/Toronto"})
    ).json()["id"]
    await drain(app.state)

    runs: list[list[str]] = []
    gate = asyncio.Event()
    started = asyncio.Event()

    async def plan(
        ctx: Ctx, programs: Sequence[AcademicsProgram], since: datetime, end: datetime
    ) -> list[reminders.Planned]:
        runs.append(sorted(p.id for p in programs))
        if len(runs) == 1:
            started.set()
            await gate.wait()
        return [
            reminders.Planned(
                key=f"test:{p.id}",
                program_id=p.id,
                fire_at=since + timedelta(hours=1),
                expires_at=since + timedelta(hours=2),
                params={"title": "x"},
            )
            for p in programs
        ]

    async def message(ctx: Ctx, row: NotificationsReminder) -> None:
        return None

    monkeypatch.setitem(
        reminders._EXTRA,  # pyright: ignore[reportPrivateUsage]
        "test",
        reminders.ReminderSource(plan=plan, message=message),
    )
    async with AsyncExitStack() as stack:
        ctxs = [await stack.enter_async_context(system_ctx(app.state, user_id)) for _ in range(4)]
        first = asyncio.create_task(reminders.plan(ctxs[0], [program_id]))
        await started.wait()
        # Asked while the first runs: one for each Program, then one for the first again. Each
        # asks on its first step, which runs at the next turn of the loop.
        waiting = [
            asyncio.create_task(reminders.plan(ctx, ids))
            for ctx, ids in zip(ctxs[1:], ([other], [program_id], [other]), strict=True)
        ]
        await asyncio.sleep(0)
        gate.set()
        await asyncio.gather(first, *waiting)

    assert runs == [[program_id], sorted([program_id, other])]
    with direct_session(app) as db:
        keys = set(
            db.scalars(
                select(NotificationsReminder.key).where(NotificationsReminder.kind == "test")
            ).all()
        )
    assert keys == {f"test:{program_id}", f"test:{other}"}


async def test_a_failed_plan_leaves_what_it_was_asked_to_the_next(
    app: FastAPI, client: AsyncClient, program_id: str, monkeypatch: pytest.MonkeyPatch
):
    """A request merged into a run that fails is planned by the next run; it used to be
    dropped as if planned, until the next six-hourly plan."""
    user_id = user_id_of(app, program_id)
    other = (
        await client.post("/programs", json={"name": "Minor", "timezone": "America/Toronto"})
    ).json()["id"]
    await drain(app.state)

    runs: list[list[str]] = []
    started, gate = asyncio.Event(), asyncio.Event()

    async def plan(
        ctx: Ctx, programs: Sequence[AcademicsProgram], since: datetime, end: datetime
    ) -> list[reminders.Planned]:
        runs.append(sorted(p.id for p in programs))
        if len(runs) == 1:
            started.set()
            await gate.wait()
            raise RuntimeError("a source failed")
        return [
            reminders.Planned(
                key=f"test:{p.id}",
                program_id=p.id,
                fire_at=since + timedelta(hours=1),
                expires_at=since + timedelta(hours=2),
                params={"title": "x"},
            )
            for p in programs
        ]

    async def message(ctx: Ctx, row: NotificationsReminder) -> None:
        return None

    monkeypatch.setitem(
        reminders._EXTRA,  # pyright: ignore[reportPrivateUsage]
        "test",
        reminders.ReminderSource(plan=plan, message=message),
    )
    async with AsyncExitStack() as stack:
        first_ctx, second_ctx = [
            await stack.enter_async_context(system_ctx(app.state, user_id)) for _ in range(2)
        ]
        first = asyncio.create_task(reminders.plan(first_ctx, [program_id]))
        await started.wait()
        second = asyncio.create_task(reminders.plan(second_ctx, [other]))
        await asyncio.sleep(0)  # the second asks on its first step
        gate.set()
        with pytest.raises(RuntimeError, match="a source failed"):
            await first
        await second

    assert runs == [[program_id], sorted([program_id, other])]
    with direct_session(app) as db:
        keys = set(
            db.scalars(
                select(NotificationsReminder.key).where(NotificationsReminder.kind == "test")
            ).all()
        )
    assert keys == {f"test:{program_id}", f"test:{other}"}


@pytest.mark.parametrize("change", ["rename", "delete"])
async def test_a_reminder_sent_while_planning_keeps_its_record(
    app: FastAPI, client: AsyncClient, program_id: str, change: str
):
    """The minute's send can claim a reminder after the plan read it and before the plan
    writes. The plan then neither changes nor deletes it: the sent row keeps the reminder
    from being sent twice. It used to write back what it had read."""
    await drain(app.state)
    [task] = (await client.get(f"/programs/{program_id}/tasks")).json()["items"]
    claimed: list[str] = []

    def send_first(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        # Right after the plan read the reminders, before its first write: the send claims
        # the one the plan read as pending.
        if claimed or not statement.lstrip().upper().startswith("SELECT"):
            return
        if "FROM notifications_reminders" not in statement or ".status" not in statement:
            return
        claimed.append(statement)
        with app.state.session_factory() as db:
            db.execute(update(NotificationsReminder).values(status="sent"))
            db.commit()

    event.listen(app.state.engine, "after_cursor_execute", send_first)
    try:
        if change == "rename":
            r = await client.patch(f"/tasks/{task['id']}", json={"title": "Lab report 2"})
        else:
            r = await client.delete(f"/tasks/{task['id']}")
        assert r.status_code in (200, 204), r.text
        await drain(app.state)
    finally:
        event.remove(app.state.engine, "after_cursor_execute", send_first)

    assert claimed
    with direct_session(app) as db:
        rows = db.scalars(
            select(NotificationsReminder).where(NotificationsReminder.kind == "task")
        ).all()
        assert [(r.status, r.params["title"]) for r in rows] == [("sent", "Lab report")]


async def test_planning_after_writing_fails_at_once(app: FastAPI, program_id: str):
    """Planning in a transaction that has written would hold the write lock while it reads
    and commit the caller's work with its own: it refuses, and says to commit first."""
    user_id = user_id_of(app, program_id)
    await drain(app.state)

    def write(sync: Any) -> None:
        sync.db.add(SettingsUiState(user_id=user_id, key="before.plan", value=1))
        sync.db.flush()

    async with system_ctx(app.state, user_id) as ctx:
        await ctx.run(write)
        with pytest.raises(RuntimeError, match="Commit first"):
            await reminders.plan(ctx)
        await ctx.rollback()
