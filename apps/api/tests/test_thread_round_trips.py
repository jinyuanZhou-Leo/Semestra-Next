"""A request's database work costs a thread round trip each time it enters a database thread
(about 0.12 ms plus the wake-up, perf review 2026-12-15). A capability route signs the request
in at the start of its first database call, not in a call of its own (`Registry.invoke_http`)."""

from collections.abc import Awaitable, Callable
from typing import Any

import anyio.to_thread
import pytest
from httpx import AsyncClient

from semestra.testing import MakeUser, UserHandle

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]


@pytest.fixture
def round_trips(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []
    run_sync = anyio.to_thread.run_sync

    async def counted(fn: Any, *args: Any, **kwargs: Any) -> Any:
        calls.append(getattr(fn, "__qualname__", repr(fn)))
        return await run_sync(fn, *args, **kwargs)

    monkeypatch.setattr(anyio.to_thread, "run_sync", counted)
    return calls


async def test_a_synchronous_capability_takes_one_round_trip(
    client: AsyncClient, make_user: MakeUser, login_as: LoginAs, round_trips: list[str]
):
    await login_as(client, await make_user())
    assert (await client.get("/me/preferences")).status_code == 200
    round_trips.clear()
    assert (await client.get("/me/preferences")).status_code == 200
    assert len(round_trips) == 1, round_trips


async def test_signing_in_in_that_call_still_refuses_strangers(
    client: AsyncClient, round_trips: list[str]
):
    r = await client.get("/me/preferences")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "common.unauthenticated"
