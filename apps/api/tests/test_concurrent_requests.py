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
