"""Cancelling code that waits for a database thread (M00 §3.4). `asyncio.Task.cancel()` (Stop in a
chat, the server shutting down, a timeout) does not stop the thread, and closing the session
under a running statement crashes the process."""

import asyncio
import threading
from collections.abc import Awaitable, Callable

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.orm import Session
from starlette.datastructures import State

from semestra.core.context import (
    DbThreads,
    close_session,
    db_thread,
    own_session,
    session_idle,
    session_thread,
    system_ctx,
)
from semestra.modules.auth.models import AuthUser
from semestra.testing import MakeUser


class Held:
    """Database work that stays in its thread until `let_go`."""

    def __init__(self) -> None:
        self._started, self._go = threading.Event(), threading.Event()
        self.ended = False

    def __call__(self, db: Session) -> None:
        db.execute(text("select 1"))
        self._started.set()
        assert self._go.wait(10)
        db.execute(text("select 1"))
        self.ended = True

    async def started(self) -> None:
        assert await asyncio.to_thread(self._started.wait, 10)

    def let_go(self) -> None:
        self._go.set()


async def _settle() -> None:
    """Long enough for a cancelled task to end, if nothing holds it."""
    for _ in range(20):
        await asyncio.sleep(0)


async def _with_ctx(state: State, work: Callable[[Session], None]) -> None:
    async with system_ctx(state) as ctx:
        await ctx.run(lambda c: work(c.db))


@pytest.mark.parametrize("run", [_with_ctx, own_session])
async def test_a_cancelled_call_ends_after_its_thread(
    app: FastAPI,
    client: AsyncClient,
    run: Callable[[State, Callable[[Session], None]], Awaitable[None]],
):
    work = Held()
    task = asyncio.ensure_future(run(app.state, work))
    await work.started()
    try:
        for _ in range(2):  # Stop, then the server shuts down
            task.cancel()
            await _settle()
            assert not task.done()
    finally:
        work.let_go()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert work.ended


async def test_a_call_cancelled_before_its_thread_began_never_runs(
    app: FastAPI, client: AsyncClient
):
    app.state.db_threads = DbThreads(1)
    work, ran = Held(), list[int]()
    busy = asyncio.ensure_future(own_session(app.state, work))
    await work.started()
    try:
        queued = asyncio.ensure_future(db_thread(app.state, ran.append, 1))
        await _settle()
        queued.cancel()
        await _settle()
        assert queued.cancelled()
    finally:
        work.let_go()
    await busy
    assert ran == []


async def test_a_session_is_closed_even_when_the_closing_is_cancelled(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    state = app.state

    def rename(db: Session, name: str) -> None:
        db.execute(update(AuthUser).where(AuthUser.id == user.id).values(display_name=name))

    db: Session = state.session_factory()
    await session_thread(state, db, rename, db, "lost")
    work = Held()
    running = asyncio.ensure_future(session_thread(state, db, work, db))
    await work.started()
    closing = asyncio.ensure_future(close_session(state, db))  # waits for its turn
    try:
        await _settle()
        closing.cancel()
        await _settle()
        assert not closing.done()
    finally:
        work.let_go()
    await running
    with pytest.raises(asyncio.CancelledError):
        await closing
    assert session_idle(db)

    # Rolled back, and the write lock it held is free.
    def rename_and_commit(own: Session) -> None:
        assert own.scalar(select(AuthUser.display_name).where(AuthUser.id == user.id)) != "lost"
        rename(own, "kept")
        own.commit()

    await own_session(state, rename_and_commit)
