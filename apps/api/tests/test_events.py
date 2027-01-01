import asyncio
import json

import pytest
from fastapi import FastAPI
from httpx import AsyncClient

from semestra.core import realtime
from semestra.core.context import Ctx, run_after_commit, system_ctx
from semestra.core.events import Event, EventBus, drain, events
from semestra.core.realtime import Broadcaster, stream
from semestra.testing import MakeUser, collect_events

seen: list[tuple[str, str | None, dict[str, object]]] = []


events.declare("test.thing.happened")
events.declare("test.thing.noted", browser=False)


@events.subscribe("test.thing.noted")
async def _note(ctx: Ctx, event: Event) -> None:
    seen.append((ctx.actor, ctx.user.email if ctx.user else None, event.data))


@events.subscribe("test.thing.happened")
async def _broken(ctx: Ctx, event: Event) -> None:
    raise RuntimeError("subscriber bug")


@events.subscribe("test.thing.happened")
async def _record(ctx: Ctx, event: Event) -> None:
    seen.append((ctx.actor, ctx.user.email if ctx.user else None, event.data))


async def test_events_are_dispatched_after_commit_to_subscribers_and_sse(
    app: FastAPI, make_user: MakeUser
):
    seen.clear()
    user, other = await make_user(), await make_user(email="other@example.com")
    with collect_events(app, user.id) as mine, collect_events(app, other.id) as theirs:
        async with system_ctx(app.state, user.id) as ctx:
            events.publish(ctx, "test.thing.happened", {"n": 1})
            assert seen == []  # nothing before commit
            await ctx.commit()
        await run_after_commit(ctx)
        assert seen == []  # the publisher does not wait for the subscribers
        await drain(app.state)

    assert seen == [("system", user.email, {"n": 1})]  # the failing subscriber did not stop it
    assert mine == [{"type": "test.thing.happened", "data": {"n": 1}}]
    assert theirs == []


async def test_an_event_no_page_reads_is_not_pushed_to_the_browser(
    app: FastAPI, make_user: MakeUser
):
    seen.clear()
    user = await make_user()
    with collect_events(app, user.id) as pushed:
        async with system_ctx(app.state, user.id) as ctx:
            events.publish(ctx, "test.thing.noted", {"n": 1})
            events.publish(ctx, "test.thing.happened", {"n": 2})
            await ctx.commit()
        await run_after_commit(ctx)
        await drain(app.state)
    assert seen == [("system", user.email, {"n": 1}), ("system", user.email, {"n": 2})]
    assert [m["type"] for m in pushed] == ["test.thing.happened"]
    # Nor listed for the web app (`events.json`), whose tests want each pushed one handled.
    assert "test.thing.happened" in events.declared()
    assert "test.thing.noted" not in events.declared()


async def test_slow_listener_gets_a_resync_instead_of_a_backlog():
    broadcaster = Broadcaster(queue_size=2)
    with broadcaster.listen("u") as queue:
        for n in range(3):
            broadcaster.send("u", {"type": "x", "data": {"n": n}})
        assert queue.get_nowait()[1]["type"] == realtime.RESYNC_TYPE
        assert queue.empty()


async def test_a_reconnecting_listener_gets_what_it_missed():
    broadcaster = Broadcaster(replay_size=3)
    with broadcaster.listen("u") as queue:
        broadcaster.send("u", {"type": "a", "data": {}})
        last_id, _ = queue.get_nowait()
    for kind in ("b", "c"):
        broadcaster.send("u", {"type": kind, "data": {}})
    broadcaster.send("other", {"type": "theirs", "data": {}})
    with broadcaster.listen("u", last_id) as queue:
        assert [queue.get_nowait()[1]["type"] for _ in range(2)] == ["b", "c"]
        assert queue.empty()
    # A new connection replays nothing; an id from before the buffer or a restart resyncs.
    with broadcaster.listen("u") as queue:
        assert queue.empty()
    for kind in ("d", "e", "f"):
        broadcaster.send("u", {"type": kind, "data": {}})
    for stale in (last_id, "restarted-1", "garbage"):
        with broadcaster.listen("u", stale) as queue:
            assert queue.get_nowait()[1]["type"] == realtime.RESYNC_TYPE
            assert queue.empty()


async def test_stream_yields_messages_and_ends_after_max_time():
    broadcaster = Broadcaster()
    received: list[dict[str, str]] = []

    async def consume() -> None:
        async for item in stream(broadcaster, "u", max_seconds=0.2):
            received.append(item)

    task = asyncio.create_task(consume())
    await asyncio.sleep(0.05)
    broadcaster.send("u", {"type": "x", "data": {}})
    await asyncio.wait_for(task, 1)
    assert received[0] == {"id": broadcaster.current_id("u").replace("-1", "-0")}
    assert [json.loads(r["data"]) for r in received[1:]] == [{"type": "x", "data": {}}]
    assert received[1]["id"].endswith("-1")


async def test_a_stream_that_received_nothing_still_resumes_where_it_left_off():
    broadcaster = Broadcaster()
    first = stream(broadcaster, "u", max_seconds=60)
    opening = await anext(first)
    assert "data" not in opening  # sets the EventSource's last id, fires no message
    await first.aclose()
    broadcaster.send("u", {"type": "x", "data": {}})  # while reconnecting
    with broadcaster.listen("u", opening["id"]) as queue:
        assert queue.get_nowait()[1]["type"] == "x"
        assert queue.empty()


async def test_a_replay_keeps_only_the_latest_progress_of_each_job():
    broadcaster = Broadcaster(replay_size=3)
    start = broadcaster.current_id("u")
    for job, n in (("a", 1), ("b", 1), ("a", 2), ("a", 3)):
        broadcaster.send("u", {"type": "core.job.progress", "data": {"job_id": job, "n": n}})
    broadcaster.send("u", {"type": "x", "data": {}})
    with broadcaster.listen("u", start) as queue:
        got = [queue.get_nowait()[1] for _ in range(queue.qsize())]
    assert got == [
        {"type": "core.job.progress", "data": {"job_id": "b", "n": 1}},
        {"type": "core.job.progress", "data": {"job_id": "a", "n": 3}},
        {"type": "x", "data": {}},
    ]


async def test_a_user_without_connections_is_forgotten_after_a_while():
    now = 0.0
    broadcaster = Broadcaster(keep_idle_seconds=60, clock=lambda: now)
    with broadcaster.listen("u"):
        broadcaster.send("u", {"type": "x", "data": {}})
        last_id = broadcaster.current_id("u")
        now = 120.0
        broadcaster.send("other", {"type": "y", "data": {}})  # still connected: kept
    with broadcaster.listen("u", last_id) as queue:
        assert queue.empty()  # nothing missed, nothing resynced
    now = 240.0
    broadcaster.send("other", {"type": "y", "data": {}})
    assert set(broadcaster._logs) == {"other"}  # pyright: ignore[reportPrivateUsage]
    # An id from the dropped log can't say what was missed: refetch everything.
    with broadcaster.listen("u", last_id) as queue:
        assert queue.get_nowait()[1]["type"] == realtime.RESYNC_TYPE


async def test_events_of_a_capability_request_carry_its_id(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: object
):
    """The tab that sent the request knows its id (`X-Request-ID`, or the one the response
    names), and tells its own change from anyone else's."""
    user = await make_user()
    await login_as(client, user)  # pyright: ignore[reportCallIssue]
    url, body = "/me/settings/calendar", {"values": {"default_view": "month"}}
    with collect_events(app, user.id) as mine:
        r = await client.patch(url, json=body, headers={"X-Request-ID": "req-1"})
        assert r.status_code == 200, r.text
        r = await client.patch(url, json=body)
        await drain(app.state)
    assert [m.get("origin") for m in mine] == ["req-1", r.headers["x-request-id"]]


async def test_every_event_of_a_request_carries_its_origin(app: FastAPI, make_user: MakeUser):
    """Whatever its name (a schedule write's `calendar.changed` too); work with no origin (the
    agent, a subscriber, a custom route that sets none) gives none."""
    user = await make_user()
    with collect_events(app, user.id) as mine:
        async with system_ctx(app.state, user.id) as ctx:
            ctx.origin_request = "req-1"
            events.publish(ctx, "schedule.event.updated", {})
            events.publish(ctx, "calendar.changed", {})
            await ctx.commit()
        await run_after_commit(ctx)
        async with system_ctx(app.state, user.id) as ctx:
            events.publish(ctx, "calendar.changed", {"n": 2})
            await ctx.commit()
        await run_after_commit(ctx)
        await drain(app.state)
    # Two transactions dispatch side by side: compare without their order.
    assert sorted((m["type"], m.get("origin") or "") for m in mine) == [
        ("calendar.changed", ""),
        ("calendar.changed", "req-1"),
        ("schedule.event.updated", "req-1"),
    ]


async def test_an_undeclared_event_is_refused(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        with pytest.raises(RuntimeError, match=r"undeclared event 'nobody\.declared\.this'"):
            events.publish(ctx, "nobody.declared.this", {})
        with pytest.raises(RuntimeError, match=r"undeclared event 'calendar\.changed'"):
            # Declared after commit only: not as an in-transaction event.
            await ctx.run(events.publish_in_transaction, "calendar.changed", {})


def test_a_subscription_to_an_undeclared_event_is_refused():
    bus = EventBus()
    bus.declare("a.b.created")

    @bus.subscribe("a.b.created")
    async def fine(ctx: object, event: object) -> None: ...

    bus.verify()

    @bus.subscribe("a.b.craeted")
    async def typo(ctx: object, event: object) -> None: ...

    with pytest.raises(RuntimeError, match=r"a\.b\.craeted"):
        bus.verify()


async def test_events_stream_requires_login(client: AsyncClient):
    r = await client.get("/events/stream")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "common.unauthenticated"


async def test_events_stream_opens_for_signed_in_user(
    client: AsyncClient, make_user: MakeUser, login_as: object, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(realtime, "STREAM_MAX_SECONDS", 0.05)
    await login_as(client, await make_user())  # pyright: ignore[reportCallIssue]
    r = await client.get("/events/stream")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")


async def test_a_read_that_publishes_an_event_is_refused_under_test(
    client: AsyncClient,
    make_user: MakeUser,
    login_as: object,
    monkeypatch: pytest.MonkeyPatch,
):
    """Reads go out without `X-Request-ID` (no CORS preflight), so a tab could not tell the echo
    of a GET's event from someone else's change: a GET capability must not publish."""
    from semestra.modules.settings import service

    user = await make_user()
    await login_as(client, user)  # pyright: ignore[reportCallIssue]
    real = service.get_preferences

    def publishing(ctx: object, *args: object, **kwargs: object) -> object:
        events.publish(ctx, "calendar.changed", {})  # pyright: ignore[reportArgumentType]
        return real(ctx, *args, **kwargs)  # pyright: ignore[reportArgumentType]

    monkeypatch.setattr(service, "get_preferences", publishing)
    with pytest.raises(RuntimeError, match=r"published while serving a GET"):
        await client.get("/me/preferences")


@pytest.mark.parametrize("number", ["²", "9" * 5000])
def test_a_last_event_id_that_is_no_number_asks_for_a_resync(number: str):
    broadcaster = Broadcaster()
    key = broadcaster.current_id("u").rpartition("-")[0]
    with broadcaster.listen("u", f"{key}-{number}") as queue:
        assert queue.get_nowait()[1]["type"] == realtime.RESYNC_TYPE
