"""Synchronous and asynchronous code in one transaction while modules move to the sync engine
(`Ctx.run`, `core.bridge`)."""

import pytest
from fastapi import FastAPI
from pydantic import BaseModel, Field
from sqlalchemy import select, update

from semestra.core import bridge
from semestra.core.capability import Registry, capability
from semestra.core.context import Ctx, SyncCtx, run_after_commit, system_ctx
from semestra.core.events import Event, drain, events
from semestra.modules.auth.models import AuthUser
from semestra.testing import MakeUser

seen: list[tuple[str, str, object]] = []


@events.subscribe("test.bridge.done")
def _sync_subscriber(ctx: SyncCtx, event: Event) -> None:
    name = ctx.db.scalar(select(AuthUser.display_name).where(AuthUser.id == ctx.user_id))
    seen.append(("after commit", str(name), event.data["n"]))


@events.subscribe("test.bridge.deleting", in_transaction=True)
def _sync_veto(ctx: SyncCtx, event: Event) -> None:
    if event.data.get("refuse"):
        raise RuntimeError("refused")


@events.subscribe("test.bridge.deleting", in_transaction=True)
async def _async_in_transaction(ctx: Ctx, event: Event) -> None:
    await ctx.db.execute(
        update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name="renamed")
    )


def _name(ctx: SyncCtx) -> str:
    return ctx.db.scalars(select(AuthUser.display_name).where(AuthUser.id == ctx.user_id)).one()


async def _async_rename(ctx: Ctx, to: str) -> str:
    await ctx.db.execute(update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name=to))
    return await ctx.run(_name)  # back into synchronous code, from inside it


def _sync_then_async(ctx: SyncCtx) -> tuple[str, str]:
    ctx.db.execute(update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name="one"))
    nested = bridge.call_async(ctx, _async_rename, "two")
    return nested, _name(ctx)


async def test_both_ways_share_one_transaction(app: FastAPI, make_user: MakeUser):
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        assert await ctx.run(_sync_then_async) == ("two", "two")
        await ctx.db.rollback()
        assert await ctx.run(_name) == "Ada"  # all of it rolled back together


async def test_sync_subscribers_run_in_and_after_the_transaction(app: FastAPI, make_user: MakeUser):
    seen.clear()
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(RuntimeError, match="refused"):
            await ctx.run(events.publish_in_transaction, "test.bridge.deleting", {"refuse": True})
        await ctx.db.rollback()
        await ctx.run(events.publish_in_transaction, "test.bridge.deleting", {})
        events.publish(ctx, "test.bridge.done", {"n": 1})
        await ctx.db.commit()
    await run_after_commit(ctx)
    await drain(app.state)
    assert seen == [("after commit", "renamed", 1)]


def _write_then_fail(ctx: SyncCtx) -> None:
    ctx.db.execute(update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name="one"))
    try:
        with events.savepoint(ctx):
            ctx.db.execute(
                update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name="two")
            )
            events.publish(ctx, "test.bridge.done", {"n": 2})
            raise RuntimeError
    except RuntimeError:
        pass
    events.publish(ctx, "test.bridge.done", {"n": 3})


async def test_a_failed_savepoint_takes_back_its_writes_and_events(
    app: FastAPI, make_user: MakeUser
):
    seen.clear()
    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(_write_then_fail)
        await ctx.db.commit()
    await run_after_commit(ctx)
    await drain(app.state)
    assert seen == [("after commit", "one", 3)]


class _In(BaseModel):
    to: str = Field(description="New name.")


class _Out(BaseModel):
    name: str


async def test_capabilities_may_be_synchronous(app: FastAPI, make_user: MakeUser):
    reg = Registry()

    def refuse_empty(ctx: SyncCtx, inp: _In) -> None:
        if not inp.to:
            raise ValueError("empty")

    @capability(
        name="test.bridge.rename",
        summary="s",
        description="d",
        effect="write",
        check=refuse_empty,
        target=reg,
    )
    def rename(ctx: SyncCtx, inp: _In) -> _Out:  # pyright: ignore[reportUnusedFunction]
        ctx.db.execute(
            update(AuthUser).where(AuthUser.id == ctx.user_id).values(display_name=inp.to)
        )
        return _Out(name=_name(ctx))

    user = await make_user(display_name="Ada")
    async with system_ctx(app.state, user.id) as ctx:
        assert await reg.invoke(ctx, "test.bridge.rename", {"to": "Grace"}) == _Out(name="Grace")
        with pytest.raises(ValueError, match="empty"):
            await reg.invoke(ctx, "test.bridge.rename", {"to": ""})


async def test_a_lambda_around_async_code_is_refused(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="async def"):
            await ctx.call(lambda c: _async_rename(c, "x"))  # pyright: ignore[reportUnknownLambdaType]


def _call_sync_through_bridge(ctx: SyncCtx) -> str:
    return bridge.call_async(ctx, _name)


async def test_a_direct_call_through_the_bridge_needs_an_async_target(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="call it directly"):
            await ctx.run(_call_sync_through_bridge)


async def test_ctx_run_refuses_an_async_function(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(TypeError, match="async def"):
            await ctx.run(_actor)  # pyright: ignore[reportArgumentType]


async def _actor(ctx: Ctx) -> str:
    return ctx.actor


def _act_as_app(ctx: SyncCtx) -> tuple[str, str]:
    outer = ctx.actor
    ctx.actor = "system"
    try:
        inside = bridge.call_async(ctx, _actor)
    finally:
        ctx.actor = outer
    return inside, bridge.call_async(ctx, _actor)


async def test_an_identity_switched_in_sync_code_holds_for_what_it_calls(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        ctx.actor = "agent"
        assert await ctx.run(_act_as_app) == ("system", "agent")
        assert ctx.actor == "agent"
