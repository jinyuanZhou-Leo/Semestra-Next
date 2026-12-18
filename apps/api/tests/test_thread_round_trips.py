"""A request's database work costs a thread round trip each time it enters a database thread
(about 0.12 ms plus the wake-up, perf review 2026-12-15). A capability route signs the request
in at the start of its first database call, not in a call of its own (`Registry.invoke`)."""

from collections.abc import Awaitable, Callable
from typing import Any

import anyio.to_thread
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from pydantic import BaseModel, Field
from sqlalchemy import select

from semestra.core.capability import Http, Registry, TokenPolicy, capability, mount_http, registry
from semestra.core.context import AuthInfo, Ctx, SyncCtx
from semestra.core.db import write_queue
from semestra.modules.agent.runtime import agent_ctx
from semestra.modules.auth.identity import SESSION_COOKIE
from semestra.modules.auth.models import AuthSession
from semestra.modules.plugins.service import installed_ids
from semestra.modules.settings.models import SettingsUiState
from semestra.testing import Clock, MakeUser, UserHandle, direct_session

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


async def test_a_renewed_session_and_the_write_after_it_both_hold(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    clock: Clock,
    round_trips: list[str],
):
    """Sign-in commits the session's renewal, then the capability writes, in one database
    call: both are kept, and the session ends the call holding nothing (#784 review)."""
    session_id = await login_as(client, await make_user())
    clock.advance(days=2)  # past `_RENEW_AFTER`: this request renews the session
    round_trips.clear()
    r = await client.put("/me/ui-state/renewal.check", json={"value": 1})
    assert r.status_code == 200, r.text
    assert len(round_trips) == 2, round_trips  # sign-in with the write, then the commit
    assert SESSION_COOKIE in r.headers.get("set-cookie", "")
    with direct_session(app) as db:
        session = db.get(AuthSession, session_id)
        assert session is not None
        assert session.last_used_at == clock.now
        assert (
            db.scalar(select(SettingsUiState.value).where(SettingsUiState.key == "renewal.check"))
            == 1
        )
    assert not app.state.db_threads.writing
    # The write after the renewal's commit took a turn of its own, and that turn ended too.
    queue = write_queue(app.state.engine)
    assert queue.holder() is None
    assert queue.waiting == 0


async def test_signing_in_in_that_call_still_refuses_strangers(
    client: AsyncClient, round_trips: list[str]
):
    r = await client.get("/me/preferences")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "common.unauthenticated"


# --- nothing of a capability runs before the request is signed in and admitted ---------------


class _Note(BaseModel):
    text: str = Field(description="Text.")


def _parts(kind: str, ran: list[str]) -> dict[str, tuple[Any, Any]]:
    def sync_check(ctx: SyncCtx, inp: _Note) -> None:
        ran.append(f"sync.{kind}.check")

    def sync_handler(ctx: SyncCtx, inp: _Note) -> _Note:
        ran.append(f"sync.{kind}.handler")
        return inp

    async def async_check(ctx: Ctx, inp: _Note) -> None:
        ran.append(f"async.{kind}.check")

    async def async_handler(ctx: Ctx, inp: _Note) -> _Note:
        ran.append(f"async.{kind}.handler")
        return inp

    return {"sync": (sync_check, sync_handler), "async": (async_check, async_handler)}


def _registry(policy: TokenPolicy | None, ran: list[str]) -> Registry:
    """Write capabilities that note when their `check` or handler runs: synchronous ones (one
    database call with the sign-in) and asynchronous ones (steps from the event loop), each
    as exposed to MCP, for the app only, and in a plugin nobody has installed."""
    reg = Registry()
    reg.set_plugin_gate(installed_ids)
    reg.set_token_policy(policy)
    kinds: dict[str, dict[str, Any]] = {
        "open": {},
        "app": {"expose": ("http",)},
        "plugin": {"plugin_id": "not-in-the-catalog"},
    }
    for kind, options in kinds.items():
        for mode, (check, handler) in _parts(kind, ran).items():
            capability(
                name=f"test.{mode}.{kind}",
                summary="Note.",
                description="Test.",
                effect="write",
                http=Http("POST", f"/test-admission/{mode}/{kind}"),
                check=check,
                target=reg,
                **options,
            )(handler)
    return reg


@pytest.mark.parametrize("policy", ["set", "unset"])
async def test_no_part_of_a_capability_runs_before_admission(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    policy: str,
):
    """In production the token policy is always set (`agent/__init__.py`); without it the
    synchronous path admits a personal access token in the same call as the sign-in. A status
    code alone would not show it: the handler's writes roll back with the refusal."""
    ran: list[str] = []
    mount_http(app, _registry(registry._token_policy if policy == "set" else None, ran))  # pyright: ignore[reportPrivateUsage]
    await login_as(client, await make_user())
    read_only = await client.post("/account/tokens", json={"name": "r", "scopes": ["read"]})
    writing = await client.post("/account/tokens", json={"name": "w", "scopes": ["read", "write"]})
    transport = client._transport  # pyright: ignore[reportPrivateUsage]

    def as_(token: str | None = None, headers: dict[str, str] | None = None) -> AsyncClient:
        auth = {"authorization": f"Bearer {token}"} if token else {}
        return AsyncClient(
            transport=transport, base_url=str(client.base_url), headers={**auth, **(headers or {})}
        )

    no_csrf = as_()
    no_csrf.cookies = client.cookies
    refused = {
        "signed out": (as_(), ["open"], 401),
        "write without the CSRF header": (no_csrf, ["open"], 403),
        "read-only token writing": (as_(read_only.json()["token"]), ["open"], 403),
        "token on an app-only capability": (as_(writing.json()["token"]), ["app"], 403),
        "plugin not installed": (client, ["plugin"], 403),
    }
    for case, (caller, kinds, status) in refused.items():
        for mode in ("sync", "async"):
            for kind in kinds:
                r = await caller.post(f"/test-admission/{mode}/{kind}", json={"text": "hi"})
                assert r.status_code == status, (case, mode, r.text)
                assert ran == [], (case, mode)
    # The same capabilities do run once admitted, so the cases above did reach them.
    for mode in ("sync", "async"):
        assert (await client.post(f"/test-admission/{mode}/open", json={"text": "hi"})).is_success
        token = as_(writing.json()["token"])
        assert (await token.post(f"/test-admission/{mode}/open", json={"text": "hi"})).is_success
    assert ran == [
        f"{mode}.open.{part}"
        for mode in ("sync", "async")
        for _ in range(2)
        for part in ("check", "handler")
    ]


async def test_a_token_call_under_the_token_policy_skips_the_single_call(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    monkeypatch: pytest.MonkeyPatch,
):
    """An MCP tool call arrives signed in with a personal access token, and the token policy
    (always set in production) waits: `invoke` goes straight to the steps from the event loop,
    without a database call that would only find that out (review of #779)."""
    ran: list[str] = []
    reg = _registry(registry._token_policy, ran)  # pyright: ignore[reportPrivateUsage]
    entered: list[str] = []
    here = reg._invoke_here  # pyright: ignore[reportPrivateUsage]

    def spy(ctx: SyncCtx, cap: Any, *args: Any) -> Any:
        entered.append(cap.name)
        return here(ctx, cap, *args)

    monkeypatch.setattr(reg, "_invoke_here", spy)
    user = await make_user()
    await login_as(client, user)
    made = (
        await client.post("/account/tokens", json={"name": "w", "scopes": ["read", "write"]})
    ).json()
    async with agent_ctx(app.state, user.id, scope=None, actor="mcp") as ctx:
        ctx.auth = AuthInfo(kind="pat", token_id=made["id"], scopes=("read", "write"))
        await reg.invoke(ctx, "test.sync.open", {"text": "hi"}, "mcp")
        await ctx.commit()
    assert ran == ["sync.open.check", "sync.open.handler"]
    assert entered == [], "a database call that only returned"
