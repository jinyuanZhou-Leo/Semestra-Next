import asyncio
import time

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from semestra.core.context import own_session, system_ctx
from semestra.core.db import WriteLockHeld
from semestra.modules.auth.models import AuthUser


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


async def test_a_write_beside_the_tasks_own_write_lock_fails_at_once(app, make_user):
    """A task whose session wrote holds the write lock until it commits; a write it makes
    through another session (a session of its own, bookkeeping) would wait for that lock
    until `busy_timeout`, then fail with `database is locked`. It fails at once instead, with
    the reason; reading there stays fine (M00 §3.4)."""
    user = await make_user()

    def write(db: Session) -> None:
        db.execute(update(AuthUser).where(AuthUser.id == user.id).values(locale="en"))

    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(lambda sync: write(sync.db))
        with pytest.raises(WriteLockHeld):
            await own_session(app.state, write)
        assert await own_session(app.state, lambda db: db.scalar(select(1))) == 1
        await ctx.commit()
    # Committed: the lock is free, and the same write goes through.
    await own_session(app.state, lambda db: (write(db), db.commit()))
