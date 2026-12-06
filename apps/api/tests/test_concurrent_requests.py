import asyncio
import time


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
