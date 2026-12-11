"""Synchronous database code under asynchronous callers: `Ctx.run` enters it in a database
thread, in the caller's transaction (M00 §3.4)."""

import asyncio
import time

import pytest
from fastapi import FastAPI
from pydantic import BaseModel, Field
from sqlalchemy import select, update

from semestra import testing
from semestra.core.capability import Registry, capability
from semestra.core.context import (
    Ctx,
    SyncCtx,
    db_thread,
    run_after_commit,
    system_ctx,
)
from semestra.core.events import Event, drain, events
from semestra.core.jobs import job_handler
from semestra.modules.auth.models import AuthUser
from semestra.testing import MakeUser

seen: list[tuple[str, str, object]] = []


class _In(BaseModel):
    to: str = Field(description="New name.")


class _Out(BaseModel):
    name: str


events.declare("test.sync_code.done")
events.declare("test.sync_code.deleting", in_transaction=True)


@events.subscribe("test.sync_code.done")
def _sync_subscriber(ctx: SyncCtx, event: Event) -> None:
    name = ctx.db.scalar(select(AuthUser.display_name).where(AuthUser.id == ctx.user_id))
    seen.append(("after commit", str(name), event.data["n"]))


@events.subscribe("test.sync_code.deleting", in_transaction=True)
def _sync_veto(ctx: SyncCtx, event: Event) -> None:
    if event.data.get("refuse"):
        raise RuntimeError("refused")


@events.subscribe("test.sync_code.deleting", in_transaction=True)
def _rename_in_transaction(ctx: SyncCtx, event: Event) -> None:
    ctx.db.execute(
        update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name="renamed")
    )


def _name(ctx: SyncCtx) -> str:
    return ctx.db.scalars(select(AuthUser.display_name).where(AuthUser.id == ctx.user_id)).one()


def _rename(ctx: SyncCtx, to: str) -> None:
    ctx.db.execute(update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name=to))


async def test_several_runs_share_one_transaction(app: FastAPI, make_user: MakeUser):
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_rename, "one")
        await ctx.run(_rename, "two")
        assert await ctx.run(_name) == "two"
        await ctx.rollback()
        assert await ctx.run(_name) == "Ada"  # all of it rolled back together


async def test_runs_started_together_on_one_ctx_take_turns(app: FastAPI, make_user: MakeUser):
    """A session is not thread-safe: code that waits on several things at once with one ctx (the
    parts of an AI extraction) has its database work run one call at a time."""
    user = await make_user(display_name="Ada")
    inside: list[int] = []

    def busy(ctx: SyncCtx) -> int:
        inside.append(1)
        try:
            time.sleep(0.05)
            return len(inside)
        finally:
            inside.pop()

    async with system_ctx(app.state, user.id) as ctx:
        assert await asyncio.gather(*(ctx.run(busy) for _ in range(3))) == [1, 1, 1]


async def test_sync_subscribers_run_in_and_after_the_transaction(app: FastAPI, make_user: MakeUser):
    seen.clear()
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(RuntimeError, match="refused"):
            await ctx.run(
                events.publish_in_transaction, "test.sync_code.deleting", {"refuse": True}
            )
        await ctx.rollback()
        await ctx.run(events.publish_in_transaction, "test.sync_code.deleting", {})
        events.publish(ctx, "test.sync_code.done", {"n": 1})
        await ctx.commit()
    await run_after_commit(ctx)
    await drain(app.state)
    assert seen == [("after commit", "renamed", 1)]


def test_an_in_transaction_subscriber_is_a_plain_def():
    async def later(ctx: Ctx, event: Event) -> None: ...

    with pytest.raises(TypeError, match="plain def"):
        events.subscribe("test.sync_code.never", in_transaction=True)(later)  # pyright: ignore[reportArgumentType]
    assert "test.sync_code.never" not in events._in_transaction  # pyright: ignore[reportPrivateUsage]


def test_an_on_failure_hook_is_a_plain_def():
    async def hook(ctx: SyncCtx, payload: _In, job: object) -> None: ...

    async def handler(ctx: object, payload: _In) -> _Out:
        return _Out(name=payload.to)

    with pytest.raises(TypeError, match="plain def"):
        job_handler("test.sync_code.never", on_failure=hook)(handler)  # pyright: ignore[reportArgumentType]


def _write_then_fail(ctx: SyncCtx) -> None:
    _rename(ctx, "one")
    try:
        with events.savepoint(ctx):
            _rename(ctx, "two")
            events.publish(ctx, "test.sync_code.done", {"n": 2})
            raise RuntimeError
    except RuntimeError:
        pass
    events.publish(ctx, "test.sync_code.done", {"n": 3})


async def test_a_failed_savepoint_takes_back_its_writes_and_events(
    app: FastAPI, make_user: MakeUser
):
    seen.clear()
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_write_then_fail)
        await ctx.commit()
    await run_after_commit(ctx)
    await drain(app.state)
    assert seen == [("after commit", "one", 3)]


def _savepoint_first(ctx: SyncCtx) -> None:
    with events.savepoint(ctx):
        _rename(ctx, "two")


async def test_a_savepoint_needs_a_write_before_it(app: FastAPI, make_user: MakeUser):
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(RuntimeError, match="first write"):
            await ctx.run(_savepoint_first)


async def test_capabilities_may_be_synchronous(app: FastAPI, make_user: MakeUser):
    reg = Registry()

    def refuse_empty(ctx: SyncCtx, inp: _In) -> None:
        if not inp.to:
            raise ValueError("empty")

    @capability(
        name="test.sync_code.rename",
        summary="s",
        description="d",
        effect="write",
        check=refuse_empty,
        target=reg,
    )
    def rename(ctx: SyncCtx, inp: _In) -> _Out:  # pyright: ignore[reportUnusedFunction]
        _rename(ctx, inp.to)
        return _Out(name=_name(ctx))

    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        assert await reg.invoke(ctx, "test.sync_code.rename", {"to": "Grace"}) == _Out(name="Grace")
        with pytest.raises(ValueError, match="empty"):
            await reg.invoke(ctx, "test.sync_code.rename", {"to": ""})


async def _actor(ctx: Ctx) -> str:
    return ctx.actor


async def test_a_lambda_around_async_code_is_refused(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="async def"):
            await ctx.call(lambda c: _actor(c))  # pyright: ignore[reportUnknownLambdaType]


async def test_db_thread_refuses_a_session(app: FastAPI, make_user: MakeUser):
    """A session goes through `session_thread`, which knows when it has written."""
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="session_thread"):
            await db_thread(app.state, ctx.db.commit)
        with pytest.raises(TypeError, match="session_thread"):
            await db_thread(app.state, lambda d: d.commit(), ctx.db)  # pyright: ignore[reportUnknownLambdaType]


async def test_ctx_run_refuses_an_async_function(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="async def"):
            await ctx.run(_actor)  # pyright: ignore[reportArgumentType]


def _act_as_app(ctx: SyncCtx) -> None:
    ctx.actor = "system"


async def test_an_identity_switched_in_sync_code_holds_for_its_caller(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        ctx.actor = "agent"
        await ctx.run(_act_as_app)
        assert ctx.actor == "system"
        assert await ctx.call(_actor) == "system"


async def test_sql_on_the_event_loop_fails_the_test(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(AssertionError, match="SQL on the event loop"):
            _name(ctx.sync_view())
    assert testing._on_the_loop  # pyright: ignore[reportPrivateUsage]
    testing._on_the_loop.clear()  # pyright: ignore[reportPrivateUsage]  # what this test expects


async def test_a_run_that_only_read_gives_its_connection_back(app: FastAPI, make_user: MakeUser):
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        assert await ctx.run(_name) == "Ada"
        assert not ctx.db.in_transaction()  # nothing held while the caller waits next
        await ctx.run(_rename, "Grace")
        assert await ctx.run(_name) == "Grace"
        assert ctx.db.in_transaction()  # a write keeps its transaction until the caller ends it
        await ctx.rollback()
        assert await ctx.run(_name) == "Ada"


async def test_waiting_on_the_network_holding_a_connection_fails_the_test(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_rename, "Grace")
        testing.network_wait("a provider")
        await ctx.commit()
        testing.network_wait("a provider")  # committed: nothing held
    held = testing._held_across_network  # pyright: ignore[reportPrivateUsage]
    assert len(held) == 1
    assert "a provider" in held[0]
    held.clear()  # what this test expects
