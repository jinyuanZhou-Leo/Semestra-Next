"""SQLite's write lock is handed to writers in the order they ask (`core/db.WriteQueue`, M00 §3.4).

SQLite's own wait (`busy_timeout`) does not queue: a writer that finds the lock taken sleeps and
tries again, and gives up 5 s after it began. In a load test on a slow machine (2026-12-18) every
"database is locked" came while the transaction holding the lock had held it for under 2 s: the
failing writer had lost try after try to writers that came later. These tests pin the queue that
replaced it, with a clock the test moves, so nothing depends on how fast the machine is."""

import asyncio
import threading
from collections.abc import Callable
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import insert, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from structlog.testing import capture_logs

from semestra.core.db import WriteQueue, write_queue
from semestra.modules.settings.models import SettingsUiState


class Clock:
    def __init__(self, queue: WriteQueue) -> None:
        self.now = 0.0
        self.queue = queue
        queue.clock = lambda: self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds
        self.queue.wake()


class Writer:
    """A session in a thread of its own: writes when started, then holds the write lock until
    told to commit (or roll back). Its outcome is `error`, or `wrote` once it holds the lock."""

    def __init__(self, app: FastAPI, user_id: str, key: str, taken: list[str]) -> None:
        self.app, self.user_id, self.key, self.taken = app, user_id, key, taken
        self.wrote = threading.Event()
        self.go = threading.Event()
        self.end: Callable[[Session], None] = Session.commit
        self.error: BaseException | None = None
        self.thread = threading.Thread(target=self._run)

    def _run(self) -> None:
        db: Session = self.app.state.session_factory()
        try:
            db.execute(insert(SettingsUiState).values(user_id=self.user_id, key=self.key, value=1))
            self.taken.append(self.key)
            self.wrote.set()
            self.go.wait()
            self.end(db)
        except BaseException as exc:
            self.error = exc
            self.wrote.set()
        finally:
            db.close()

    async def start(self) -> Writer:
        self.thread.start()
        return self

    async def finish(self) -> None:
        self.go.set()
        await asyncio.to_thread(self.thread.join)


async def _until(check: Callable[[], Any]) -> None:
    """Waits (at most 10 s) until `check()` holds: the threads got where the test needs them."""
    for _ in range(1000):
        if check():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("the writers never got there")


@pytest.fixture
def queue(app: FastAPI, client: Any) -> WriteQueue:
    # The engine is made as the app starts (`client`).
    return write_queue(app.state.engine)


async def test_writers_take_the_lock_in_the_order_they_asked(app, make_user, queue):
    user = await make_user()
    taken: list[str] = []
    holder = await Writer(app, user.id, "holder", taken).start()
    await asyncio.to_thread(holder.wrote.wait)
    first = await Writer(app, user.id, "first", taken).start()
    await _until(lambda: queue.waiting == 1)
    second = await Writer(app, user.id, "second", taken).start()
    await _until(lambda: queue.waiting == 2)

    await holder.finish()
    await asyncio.to_thread(first.wrote.wait)
    # The later one does not get in ahead, nor beside it.
    assert taken == ["holder", "first"]
    assert queue.waiting == 1
    await first.finish()
    await asyncio.to_thread(second.wrote.wait)
    await second.finish()
    assert taken == ["holder", "first", "second"]
    assert (holder.error, first.error, second.error) == (None, None, None)


async def test_a_long_wait_behind_several_short_holds_does_not_fail(app, make_user, queue):
    clock = Clock(queue)
    user = await make_user()
    taken: list[str] = []
    holder = await Writer(app, user.id, "holder", taken).start()
    await asyncio.to_thread(holder.wrote.wait)
    first = await Writer(app, user.id, "first", taken).start()
    await _until(lambda: queue.waiting == 1)
    second = await Writer(app, user.id, "second", taken).start()
    await _until(lambda: queue.waiting == 2)

    clock.advance(4)
    await holder.finish()
    await asyncio.to_thread(first.wrote.wait)
    # `second` has waited 8 s, longer than the limit, but no one held the lock for 5 s.
    clock.advance(4)
    await first.finish()
    await asyncio.to_thread(second.wrote.wait)
    await second.finish()
    assert second.error is None
    assert taken == ["holder", "first", "second"]


async def test_a_transaction_holding_the_lock_too_long_fails_those_waiting_and_is_named(
    app, make_user, queue
):
    clock = Clock(queue)
    user = await make_user()
    taken: list[str] = []
    holder = await Writer(app, user.id, "holder", taken).start()
    await asyncio.to_thread(holder.wrote.wait)
    waiting = await Writer(app, user.id, "waiting", taken).start()
    await _until(lambda: queue.waiting == 1)

    with capture_logs() as logs:
        clock.advance(4.9)
        await asyncio.sleep(0.05)
        assert not waiting.wrote.is_set()
        clock.advance(0.1)
        await asyncio.to_thread(waiting.wrote.wait)
    assert isinstance(waiting.error, OperationalError)
    assert "database is locked" in str(waiting.error)
    [entry] = [e for e in logs if e["event"] == "db_write_lock_held_too_long"]
    assert entry["held_seconds"] == 5.0
    assert entry["first_write"].startswith("INSERT INTO settings_ui_state")
    assert queue.waiting == 0

    await holder.finish()
    after = await Writer(app, user.id, "after", taken).start()
    await after.finish()
    assert after.error is None


@pytest.mark.parametrize(
    "end",
    [Session.rollback, Session.close],
    ids=["rollback", "close without committing"],
)
async def test_the_lock_is_free_once_the_transaction_ends_without_a_commit(
    app, make_user, queue, end
):
    user = await make_user()
    holder = Writer(app, user.id, "holder", [])
    holder.end = end
    await holder.start()
    await asyncio.to_thread(holder.wrote.wait)
    assert queue.holder() is not None
    await holder.finish()
    assert queue.holder() is None
    after = await Writer(app, user.id, "after", []).start()
    await after.finish()
    assert after.error is None


async def test_a_write_that_fails_before_it_begins_a_transaction_leaves_the_lock_free(app, queue):
    def write(db: Session) -> None:
        with pytest.raises(OperationalError):
            db.execute(text("INSERT INTO no_such_table VALUES (1)"))

    await asyncio.to_thread(lambda: _with_session(app, write))
    assert queue.holder() is None
    assert queue.waiting == 0


def _with_session(app: FastAPI, fn: Callable[[Session], None]) -> None:
    with app.state.session_factory() as db:
        fn(db)
