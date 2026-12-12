import asyncio
import time

import pytest
from sqlalchemy import insert, select, text, update

from semestra.core import context
from semestra.core.context import own_session, session_turn, system_ctx, where_locked
from semestra.core.db import WriteLockHeld
from semestra.modules.auth.models import AuthUser
from semestra.modules.settings.models import SettingsUiState


async def test_many_concurrent_requests_all_finish(client, make_user, login_as):
    # More requests than database threads: sessions that hold a connection across awaits must
    # never wait on threads that are themselves waiting for a connection (#613 review).
    await login_as(client, await make_user())
    started = time.monotonic()
    responses = await asyncio.wait_for(
        asyncio.gather(*[client.get("/account/me") for _ in range(60)]), timeout=20
    )
    assert [r.status_code for r in responses] == [200] * 60
    assert time.monotonic() - started < 20


async def test_concurrent_writes_beyond_the_database_threads_all_succeed(
    app, client, make_user, login_as
):
    # A request that wrote holds SQLite's write lock until it commits, back on the event loop;
    # other writers wait for that lock inside database threads. The holder must never queue for a
    # thread behind them to commit, or every write waits for a lock timeout and fails with
    # `database is locked` (2.13.0 review). Two threads make the queue certain to fill.
    app.state.db_threads.shared.total_tokens = 2
    await login_as(client, await make_user())
    writes = [client.put(f"/me/ui-state/load.{i}", json={"value": {"n": i}}) for i in range(24)]
    started = time.monotonic()
    responses = await asyncio.wait_for(asyncio.gather(*writes), timeout=20)
    assert [r.status_code for r in responses] == [200] * 24
    # Far below one lock timeout (`busy_timeout`, 5 s): nobody waited for one.
    assert time.monotonic() - started < 4


WRITES_BESIDE_THE_LOCK = {
    "orm update": lambda db, uid: db.execute(
        update(AuthUser).where(AuthUser.id == uid).values(locale="en")
    ),
    "orm insert": lambda db, uid: db.execute(
        insert(SettingsUiState).values(user_id=uid, key="lock.test", value=1)
    ),
    "text with a CTE": lambda db, uid: db.execute(
        text(
            "WITH gone AS (SELECT :uid AS id) DELETE FROM settings_ui_state "
            "WHERE user_id IN (SELECT id FROM gone)"
        ),
        {"uid": uid},
    ),
    "text": lambda db, uid: db.execute(
        text("UPDATE auth_users SET locale = 'en' WHERE id = :uid"), {"uid": uid}
    ),
}
READS_BESIDE_THE_LOCK = {
    "orm select": lambda db, uid: db.scalar(select(AuthUser.id).where(AuthUser.id == uid)),
    "text with a CTE": lambda db, uid: db.scalar(
        text("WITH me AS (SELECT :uid AS id) SELECT id FROM me"), {"uid": uid}
    ),
}


def _hold(sync, user_id):
    sync.db.execute(update(AuthUser).where(AuthUser.id == user_id).values(locale="zh-CN"))


@pytest.mark.parametrize("write", WRITES_BESIDE_THE_LOCK.values(), ids=WRITES_BESIDE_THE_LOCK)
async def test_a_write_beside_the_tasks_own_write_lock_fails_at_once(app, make_user, write):
    """A task whose session wrote holds the write lock until it commits; a write it makes
    through another session (a session of its own, bookkeeping) would wait for that lock
    until `busy_timeout`, then fail with `database is locked`. It fails at once instead, with
    the reason, whatever the statement is written as (M00 §3.4)."""
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_hold, user.id)
        with pytest.raises(WriteLockHeld):
            await own_session(app.state, lambda db: write(db, user.id))
        await ctx.commit()
    # Committed: the lock is free, and the same write goes through.
    await own_session(app.state, lambda db: (write(db, user.id), db.commit()))


@pytest.mark.parametrize("read", READS_BESIDE_THE_LOCK.values(), ids=READS_BESIDE_THE_LOCK)
async def test_a_read_beside_the_tasks_own_write_lock_goes_through(app, make_user, read):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_hold, user.id)
        assert await own_session(app.state, lambda db: read(db, user.id)) == user.id
        await ctx.commit()


async def test_bookkeeping_written_as_its_session_begins_to_write_lands_in_that_transaction(
    app, make_user
):
    """`where_locked` picks a session of its own without waiting for the session's turn, and
    the session is noted as writing only when its call ends: a call under way may take the
    lock while the bookkeeping writes. The bookkeeping then gives up waiting for the lock and
    is written in the session's transaction, committed with it, instead of failing."""
    user = await make_user()
    threads = app.state.db_threads
    async with system_ctx(app.state, user.id) as ctx:

        def bookkeeping(db):
            if db is not ctx.db:
                # The session's call under way writes, and is noted as writing as it ends.
                _hold(ctx.sync_view(), user.id)
                threads.writing[ctx.db] = None
                # Give up at once rather than after `busy_timeout` (this test's own database).
                db.connection().exec_driver_sql("PRAGMA busy_timeout = 0")
            db.execute(insert(SettingsUiState).values(user_id=user.id, key="lock.test", value=1))

        await where_locked(app.state, ctx.db, bookkeeping)
        await ctx.commit()

    def saved(db):
        locale = db.scalar(select(AuthUser.locale).where(AuthUser.id == user.id))
        return locale, db.scalar(
            select(SettingsUiState.value).where(SettingsUiState.user_id == user.id)
        )

    assert await own_session(app.state, saved) == ("zh-CN", 1)


async def test_bookkeeping_that_found_its_session_writing_until_it_committed_writes_on_its_own(
    app, make_user, monkeypatch
):
    """The bookkeeping gave up waiting for the lock of a session under way, which then
    committed before the bookkeeping got its turn: it is written in a session of its own
    after all, not in the session's next transaction nor dropped."""
    user = await make_user()
    threads = app.state.db_threads
    tries = 0
    async with system_ctx(app.state, user.id) as ctx:
        waiting = asyncio.Event()
        turn = context.session_turn

        def session_turn_(db):
            if db is ctx.db and asyncio.current_task() is bookkeeper:
                waiting.set()  # about to wait for the session's turn
            return turn(db)

        monkeypatch.setattr(context, "session_turn", session_turn_)

        def bookkeeping(db):
            nonlocal tries
            tries += 1
            assert db is not ctx.db
            if tries == 1:
                # The session's call under way writes, and is noted as writing as it ends.
                _hold(ctx.sync_view(), user.id)
                threads.writing[ctx.db] = None
                # Give up at once rather than after `busy_timeout` (this test's own database).
                db.connection().exec_driver_sql("PRAGMA busy_timeout = 0")
            db.execute(insert(SettingsUiState).values(user_id=user.id, key="lock.test", value=1))

        async with session_turn(ctx.db):  # the call under way
            bookkeeper = asyncio.create_task(where_locked(app.state, ctx.db, bookkeeping))
            await waiting.wait()
            # It ends by committing.
            await asyncio.to_thread(ctx.db.commit)
            threads.note(ctx.db, False)
        await bookkeeper

    def saved(db):
        locale = db.scalar(select(AuthUser.locale).where(AuthUser.id == user.id))
        return locale, db.scalar(
            select(SettingsUiState.value).where(SettingsUiState.user_id == user.id)
        )

    assert tries == 2
    assert await own_session(app.state, saved) == ("zh-CN", 1)
