import asyncio
import threading
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from pydantic import BaseModel
from sqlalchemy import event, select, text, update

from semestra.core import context, jobs
from semestra.core.context import (
    SyncCtx,
    own_session,
    run_after_commit,
    session_turn,
    system_ctx,
)
from semestra.core.errors import AppError
from semestra.core.events import Event, drain, events
from semestra.core.jobs import CoreJob, JobCtx, JobRunner, enqueue, job_handler, run_periodic
from semestra.testing import Clock, MakeUser, collect_events, direct_session

calls: dict[str, int] = {}


class Payload(BaseModel):
    name: str = "x"


class Result(BaseModel):
    ok: bool = True


@job_handler("test.flaky")
async def flaky(ctx: JobCtx, payload: Payload) -> Result:
    calls[payload.name] = calls.get(payload.name, 0) + 1
    if calls[payload.name] == 1:
        raise RuntimeError("transient")
    return Result()


@job_handler("test.always_fails", max_attempts=2)
async def always_fails(ctx: JobCtx, payload: Payload) -> Result:
    raise RuntimeError("boom")


@job_handler("test.bad_input")
async def bad_input(ctx: JobCtx, payload: Payload) -> Result:
    raise AppError("test.bad_input", 422, field="name")


@job_handler("test.cancels_itself")
async def cancels_itself(ctx: JobCtx, payload: Payload) -> Result:
    ctx.db.add(CoreJob(user_id=ctx.user_id, kind="side-effect", payload={}, run_after=ctx.now,
                       created_at=ctx.now))  # fmt: skip
    with direct_session(ctx.state) as db:
        db.execute(update(CoreJob).where(CoreJob.id == ctx.job_id).values(cancel_requested=True))
        db.commit()
    await ctx.check_cancelled()
    return Result()


@job_handler("test.ok")
async def ok(ctx: JobCtx, payload: Payload) -> Result:
    assert ctx.user is not None
    assert ctx.actor == "system"
    return Result()


@job_handler("test.staged", stages=[("parsing", 1), ("ocr", 2), ("indexing", 1)])
async def staged(ctx: JobCtx, payload: Payload) -> Result:
    await ctx.stage("parsing", current=1, total=2)  # 1/2 of 1/4
    await ctx.stage("parsing", fraction=1)
    await ctx.skip_stage("ocr")  # remaining weight: parsing 1 + indexing 1
    await ctx.stage("indexing", current=0, total=4)
    await ctx.stage("indexing", current=3, total=4)
    with pytest.raises(ValueError, match="unknown stage"):
        await ctx.stage("nope")
    return Result()


@job_handler("test.slow")
async def slow(ctx: JobCtx, payload: Payload) -> Result:
    running_clock[0].advance(minutes=5)
    return Result()


running_clock: list[Clock] = []
seen_waiting: list[Any] = []


@job_handler("test.bulk", lane="bulk")
async def bulk(ctx: JobCtx, payload: Payload) -> Result:
    return Result()


@job_handler("test.background", lane="background")
async def background(ctx: JobCtx, payload: Payload) -> Result:
    return Result()


@job_handler("test.one_at_a_time", at_once=1)
async def one_at_a_time(ctx: JobCtx, payload: Payload) -> Result:
    return Result()


@job_handler("test.blocker")
@job_handler("test.followers", priority=-1)
async def paused(ctx: JobCtx, payload: Payload) -> Result:
    ctx.state.started.put_nowait(payload.name)
    await ctx.state.release[payload.name].wait()
    return Result()


@job_handler("test.low", priority=-1)
async def low(ctx: JobCtx, payload: Payload) -> Result:
    return Result()


@job_handler("test.waits")
async def waits(ctx: JobCtx, payload: Payload) -> Result:
    async with jobs.waiting("ai.provider_busy"):
        row = await own_session(ctx.state, lambda db: db.get(CoreJob, ctx.job_id))
        assert row is not None
        seen_waiting.append(jobs.JobOut.of(row).waiting)
    return Result()


failures: list[tuple[str, str, str | None]] = []
broken_once: set[str] = set()


def record_failure(ctx: Any, payload: Payload, job: CoreJob) -> None:
    if payload.name in broken_once:
        broken_once.discard(payload.name)
        raise RuntimeError("database is locked")
    failures.append((payload.name, job.status, job.error_code))


@job_handler("test.with_on_failure", max_attempts=1, on_failure=record_failure)
async def with_on_failure(ctx: JobCtx, payload: Payload) -> Result:
    if payload.name.startswith("fails"):
        raise AppError("test.bad_input", 422)
    return Result()


crashed_once: set[str] = set()


@job_handler("test.retried_with_on_failure", max_attempts=2, on_failure=record_failure)
async def retried_with_on_failure(ctx: JobCtx, payload: Payload) -> Result:
    if payload.name not in crashed_once:
        crashed_once.add(payload.name)
        raise RuntimeError("crash")
    return Result()


ran_again: list[str] = []


@job_handler("test.asked_again", max_attempts=1, subject=lambda p: p.name)
async def asked_again(ctx: JobCtx, payload: Payload) -> Result:
    """Asked for again while it runs (`<what>:<then>`: ask for `then` this many times), then
    ends as `what` says."""
    ran_again.append(payload.name)
    what, _, then = payload.name.partition(":")
    for name in then.split(",") if then else []:
        async with system_ctx(ctx.state, ctx.user_id) as other:
            await other.run(
                enqueue, "test.asked_again", Payload(name=name), dedupe_key="k", again=True
            )
            await other.commit()
    if what == "fails":
        raise AppError("test.bad_input", 422)
    if what == "cancelled":
        with direct_session(ctx.state) as db:
            db.execute(
                update(CoreJob).where(CoreJob.id == ctx.job_id).values(cancel_requested=True)
            )
            db.commit()
        await ctx.check_cancelled()
    return Result()


def _side_effect(ctx: SyncCtx) -> None:
    ctx.db.add(CoreJob(user_id=ctx.user_id, kind="side-effect", payload={}, run_after=ctx.now,
                       created_at=ctx.now))  # fmt: skip
    ctx.db.flush()


@job_handler("test.writes_then_reports", stages=[("work", 1)])
async def writes_then_reports(ctx: JobCtx, payload: Payload) -> Result:
    await ctx.run(_side_effect)  # holds the write lock until the job ends
    await ctx.stage("work", fraction=0.5)
    return Result()


# The heartbeat test's beat: the handler waits for it while holding the write lock.
beat: dict[str, Any] = {}


@job_handler("test.writes_then_beats")
async def writes_then_beats(ctx: JobCtx, payload: Payload) -> Result:
    await ctx.run(_side_effect)
    beat["clock"].advance(seconds=30)
    beat["wrote"].set()
    await beat["beaten"].wait()

    def lease(sync: SyncCtx) -> Any:
        return sync.db.scalar(select(CoreJob.lease_expires_at).where(CoreJob.id == ctx.job_id))

    beat["lease"] = await ctx.run(lease)
    return Result()


@job_handler("test.beats_behind_a_long_call")
async def beats_behind_a_long_call(ctx: JobCtx, payload: Payload) -> Result:
    await ctx.run(_side_effect)  # holds the write lock: the beat writes in this transaction
    beat["session"] = (ctx.db, asyncio.current_task())
    # As while a long `ctx.run` is under way: the beat waits for the session's turn.
    async with session_turn(ctx.db):
        beat["wrote"].set()
        await beat["waiting"].wait()
        beat["clock"].advance(seconds=30)
    await beat["beaten"].wait()

    def lease(sync: SyncCtx) -> Any:
        return sync.db.scalar(select(CoreJob.lease_expires_at).where(CoreJob.id == ctx.job_id))

    beat["lease"] = await ctx.run(lease)
    return Result()


@job_handler("test.reads_while_beating")
async def reads_while_beating(ctx: JobCtx, payload: Payload) -> Result:
    # As while a long `ctx.run` that does not write is under way: its thread holds the
    # session's turn, not the write lock.
    async with session_turn(ctx.db):
        beat["clock"].advance(seconds=30)
        beat["reading"].set()
        async with asyncio.timeout(10):  # far beyond a beat; the old code never got there
            await beat["beaten"].wait()

        def lease(db: Any) -> Any:
            return db.scalar(select(CoreJob.lease_expires_at).where(CoreJob.id == ctx.job_id))

        # Read through a session of its own: the beat committed, it is not waiting in ours.
        beat["lease"] = await own_session(ctx.state, lease)
    return Result()


async def start(app: FastAPI, user_id: str, kind: str, **kwargs: Any) -> str:
    async with system_ctx(app.state, user_id) as ctx:
        job = await ctx.run(enqueue, kind, Payload(name=kwargs.pop("name", kind)), **kwargs)
        await ctx.commit()
    await run_after_commit(ctx)
    return job.id


async def get(app: FastAPI, job_id: str) -> CoreJob:
    with direct_session(app) as db:
        job = db.get(CoreJob, job_id)
        assert job is not None
        return job


async def test_exceptions_retry_with_backoff(app: FastAPI, make_user: MakeUser, clock: Clock):
    user = await make_user()
    job_id = await start(app, user.id, "test.flaky", name="retry")
    await app.state.jobs.run_until_idle()

    job = await get(app, job_id)
    assert (job.status, job.attempts, job.error_code) == ("pending", 1, "common.internal")
    assert job.run_after == clock.now + timedelta(seconds=10)
    await app.state.jobs.run_until_idle()  # not due yet
    assert (await get(app, job_id)).attempts == 1

    clock.advance(seconds=10)
    await app.state.jobs.run_until_idle()
    job = await get(app, job_id)
    assert (job.status, job.attempts, job.error_code) == ("succeeded", 2, None)


async def test_gives_up_after_max_attempts(app: FastAPI, make_user: MakeUser, clock: Clock):
    user = await make_user()
    job_id = await start(app, user.id, "test.always_fails")
    await app.state.jobs.run_until_idle()
    clock.advance(minutes=1)
    await app.state.jobs.run_until_idle()
    job = await get(app, job_id)
    assert (job.status, job.attempts, job.error_code) == ("failed", 2, "common.internal")
    assert job.finished_at == clock.now


async def test_app_errors_fail_without_retry(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    job_id = await start(app, user.id, "test.bad_input")
    await app.state.jobs.run_until_idle()
    job = await get(app, job_id)
    assert (job.status, job.attempts) == ("failed", 1)
    assert (job.error_code, job.error_params) == ("test.bad_input", {"field": "name"})


async def test_cancel_while_running_rolls_back_handler_writes(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    job_id = await start(app, user.id, "test.cancels_itself")
    await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "cancelled"
    with direct_session(app) as db:
        assert db.scalar(select(CoreJob).where(CoreJob.kind == "side-effect")) is None


async def test_lapsed_lease_is_retried_by_another_worker(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    user = await make_user()
    job_id = await start(app, user.id, "test.ok")
    crashed = JobRunner(app.state)
    assert await crashed._claim() is not None  # pyright: ignore[reportPrivateUsage]

    await app.state.jobs.run_until_idle()  # still leased
    assert (await get(app, job_id)).status == "running"
    clock.advance(seconds=61)
    await app.state.jobs.run_until_idle()
    job = await get(app, job_id)
    assert (job.status, job.attempts, job.lease_owner) == ("succeeded", 2, None)


async def test_lapsed_lease_without_attempts_left_fails(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    user = await make_user()
    job_id = await start(app, user.id, "test.always_fails")  # max_attempts=2
    for _ in range(2):
        assert await JobRunner(app.state)._claim() is not None  # pyright: ignore[reportPrivateUsage]
        clock.advance(seconds=61)
    await app.state.jobs.run_until_idle()
    job = await get(app, job_id)
    assert (job.status, job.error_code, job.attempts) == ("failed", "core.job_lease_expired", 2)


async def test_dedupe_key_returns_unfinished_job(app: FastAPI, make_user: MakeUser):
    user, other = await make_user(), await make_user(email="other@example.com")
    first = await start(app, user.id, "test.ok", dedupe_key="k")
    assert await start(app, user.id, "test.ok", dedupe_key="k") == first
    assert await start(app, other.id, "test.ok", dedupe_key="k") != first
    await app.state.jobs.run_until_idle()
    assert await start(app, user.id, "test.ok", dedupe_key="k") != first


async def test_concurrent_enqueues_with_one_dedupe_key_share_the_job(
    app: FastAPI, make_user: MakeUser
):
    user = await make_user()
    async with system_ctx(app.state, user.id) as a, system_ctx(app.state, user.id) as b:
        first = await a.run(enqueue, "test.ok", Payload(), dedupe_key="k")  # holds the write lock
        second = asyncio.create_task(b.run(enqueue, "test.ok", Payload(), dedupe_key="k"))
        await asyncio.sleep(0.05)  # b found nothing committed and waits for the lock
        await a.commit()
        assert (await second).id == first.id


async def test_cleanup_removes_old_finished_jobs(app: FastAPI, make_user: MakeUser, clock: Clock):
    user = await make_user()
    old = await start(app, user.id, "test.ok")
    await app.state.jobs.run_until_idle()
    clock.advance(days=8)
    pending = await start(app, user.id, "test.ok")
    await run_periodic(app.state, "core.cleanup")
    with direct_session(app) as db:
        assert db.get(CoreJob, old) is None
        assert db.get(CoreJob, pending) is not None


async def test_list_is_paginated_newest_first(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: Any
):
    user = await make_user()
    await login_as(client, user)
    ids = [await start(app, user.id, "test.ok") for _ in range(3)]
    page = (await client.get("/jobs", params={"limit": 2})).json()
    assert [j["id"] for j in page["items"]] == ids[:0:-1]
    rest = (await client.get("/jobs", params={"limit": 2, "cursor": page["next_cursor"]})).json()
    assert ([j["id"] for j in rest["items"]], rest["next_cursor"]) == ([ids[0]], None)
    filtered = (await client.get("/jobs", params={"status": "succeeded"})).json()
    assert filtered["items"] == []
    # The newest page plus every job still in progress (all three are pending).
    active = (await client.get("/jobs", params={"limit": 1, "with_active": True})).json()
    assert [j["id"] for j in active["items"]] == ids[::-1]


async def test_worker_runs_jobs_in_the_background(
    app: FastAPI, client: AsyncClient, make_user: MakeUser
):
    user = await make_user()
    runner: JobRunner = app.state.jobs
    runner.start()
    try:
        assert (await client.get("/readyz")).json()["worker"] == "ok"
        job_id = await start(app, user.id, "test.ok")
        for _ in range(100):
            if (await get(app, job_id)).status == "succeeded":
                break
            await asyncio.sleep(0.02)
        assert (await get(app, job_id)).status == "succeeded"
    finally:
        await runner.stop()


async def test_stopping_while_a_job_ends_stops_its_worker(
    app: FastAPI, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch
):
    """The heartbeat can be in the middle of writing the lease when its job ends; the worker
    waits for it, and a stop that comes during that wait still stops the worker."""
    writing, written = asyncio.Event(), asyncio.Event()

    async def heartbeat(self: JobRunner, job_id: str) -> None:
        try:
            await asyncio.Event().wait()
        finally:
            writing.set()
            await written.wait()

    monkeypatch.setattr(JobRunner, "_heartbeat", heartbeat)
    user = await make_user()
    runner: JobRunner = app.state.jobs
    runner.start()
    await start(app, user.id, "test.ok")
    await asyncio.wait_for(writing.wait(), 5)
    stopping = asyncio.create_task(runner.stop())
    await asyncio.sleep(0)
    written.set()
    await asyncio.wait_for(stopping, 5)


@dataclass
class _Sleeper:
    wake: asyncio.Event
    until: datetime | None  # None: the safety net's sleep, which only ends when woken
    done: asyncio.Event = field(default_factory=asyncio.Event)


class FakeSleep:
    """Stands in for idle workers' sleep with time that moves only when nothing else can: when
    every worker of `runner` sleeps and none has been woken, the frozen clock moves to the
    earliest end of a sleep shorter than `IDLE_SECONDS`, which ends (with every other sleep
    until then). A woken worker returns at once without moving it. So the clock never moves
    while a job runs, whichever worker happens to look at the queue meanwhile; moving it on
    each short sleep did, by a running job's lease when a worker slept until it ends."""

    def __init__(self, clock: Clock, runner: JobRunner) -> None:
        self.clock = clock
        self.runner = runner
        self.slept: list[float] = []
        self.asleep: list[_Sleeper] = []

    @property
    def sleeping(self) -> int:
        """Workers asleep until they are woken (nothing is due)."""
        return sum(1 for s in self.asleep if s.until is None and not s.wake.is_set())

    async def wait_for_sleepers(self, count: int) -> None:
        async def settled() -> bool:
            return self.sleeping == count

        await until(settled)

    async def __call__(self, wake: asyncio.Event, seconds: float) -> None:
        self.slept.append(seconds)
        if wake.is_set():
            return
        until = self.clock.now + timedelta(seconds=seconds) if seconds < jobs.IDLE_SECONDS else None
        sleeper = _Sleeper(wake, until)
        self.asleep.append(sleeper)
        self._move_on()
        woken = asyncio.ensure_future(wake.wait())
        ended = asyncio.ensure_future(sleeper.done.wait())
        try:
            await asyncio.wait({woken, ended}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            woken.cancel()
            ended.cancel()
            self.asleep.remove(sleeper)

    def _move_on(self) -> None:
        # Every worker `start` makes, whether or not it has run yet.
        workers = self.runner.concurrency + self.runner.background
        still = [s for s in self.asleep if not s.wake.is_set() and not s.done.is_set()]
        if len(still) < workers:
            return
        ends = [s.until for s in still if s.until is not None]
        if not ends:
            return
        moment = min(ends)
        if moment > self.clock.now:
            self.clock.advance(seconds=(moment - self.clock.now).total_seconds())
        for sleeper in still:
            if sleeper.until is not None and sleeper.until <= moment:
                sleeper.done.set()


async def until(check: Any) -> None:
    for _ in range(200):
        if await check():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("not reached")


@pytest.fixture
async def idle_workers(
    app: FastAPI, client: AsyncClient, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[FakeSleep]:
    del client  # starts the app
    runner = app.state.jobs = JobRunner(app.state, concurrency=3, background=1)
    sleep = FakeSleep(clock, runner)
    monkeypatch.setattr(jobs, "_sleep", sleep)
    runner.start()
    try:
        await sleep.wait_for_sleepers(4)
        yield sleep
    finally:
        await runner.stop()


async def queue_batch(app: FastAPI, user_id: str, kind: str, count: int) -> None:
    async with system_ctx(app.state, user_id) as ctx:
        await ctx.run(jobs.enqueue_many, kind, [(Payload(name=str(i)), None) for i in range(count)])
        await ctx.commit()
    await run_after_commit(ctx)


async def test_one_at_a_time_batch_does_not_race_for_each_claim(
    app: FastAPI, make_user: MakeUser, idle_workers: FakeSleep
):
    user = await make_user()
    count = 12
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    event.listen(app.state.engine, "before_cursor_execute", record)
    try:
        await queue_batch(app, user.id, "test.one_at_a_time", count)
        # The commit wakes just one worker, before the loop gives it a chance to run.
        assert idle_workers.sleeping == 3
        await idle_workers.wait_for_sleepers(4)
    finally:
        event.remove(app.state.engine, "before_cursor_execute", record)
    with direct_session(app) as db:
        assert db.scalars(select(CoreJob.status)).all() == ["succeeded"] * count
    picks = [s for s in statements if s.startswith("SELECT core_jobs.id ") and "ORDER BY" in s]
    takes = [s for s in statements if s.startswith("UPDATE core_jobs SET") and "claimed_at=" in s]
    assert len(takes) == count  # no failed UPDATE competing for an already taken job
    assert len(picks) == count


@pytest.mark.parametrize("blocked", [False, True])
async def test_a_batch_fills_all_workers_as_soon_as_it_can_run(
    app: FastAPI, make_user: MakeUser, idle_workers: FakeSleep, blocked: bool
):
    user = await make_user()
    started = app.state.started = asyncio.Queue[str]()
    names = {"0", "1", "2"}
    release = app.state.release = {name: asyncio.Event() for name in names | {"first"}}
    async with asyncio.timeout(5):
        if blocked:
            await start(app, user.id, "test.blocker", name="first")
            assert await started.get() == "first"
            await idle_workers.wait_for_sleepers(3)
        await queue_batch(app, user.id, "test.followers", len(names))
        if blocked:
            assert idle_workers.sleeping == 2  # the busy worker did not take the wake
            await idle_workers.wait_for_sleepers(3)
            assert started.empty()  # all three still behind the higher priority job
            release["first"].set()
        # No follower can finish before all three have started.
        assert {await started.get() for _ in names} == names
        for name in names:
            release[name].set()
        await idle_workers.wait_for_sleepers(4)


async def test_enqueue_while_the_last_worker_checks_when_to_sleep(
    app: FastAPI, make_user: MakeUser, idle_workers: FakeSleep
):
    user = await make_user()
    loop = asyncio.get_running_loop()
    read, resume = asyncio.Event(), threading.Event()

    def pause_after_read(*args: Any) -> None:
        if "min(core_jobs.run_after)" in args[2] and not resume.is_set():
            loop.call_soon_threadsafe(read.set)
            resume.wait(5)

    engine = app.state.engine
    event.listen(engine, "after_cursor_execute", pause_after_read)
    try:
        idle_workers.runner.wake(jobs.BACKGROUND)  # only one worker in this pool
        await asyncio.wait_for(read.wait(), 5)
        # Its last read before sleep found nothing. No other worker can take this wake.
        job_id = await start(app, user.id, "test.background")
        resume.set()
        await idle_workers.wait_for_sleepers(4)
        assert (await get(app, job_id)).status == "succeeded"
    finally:
        resume.set()
        event.remove(engine, "after_cursor_execute", pause_after_read)


async def test_idle_workers_sleep_until_the_next_job_is_due(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    runner = JobRunner(app.state, concurrency=3)
    sleep = FakeSleep(clock, runner)
    monkeypatch.setattr(jobs, "_sleep", sleep)
    user = await make_user()
    began = clock.now
    job_id = await start(app, user.id, "test.flaky", name="sleeps")  # retried 10 s later
    runner.start()
    try:

        async def succeeded() -> bool:
            return (await get(app, job_id)).status == "succeeded"

        await until(succeeded)

        async def settled() -> bool:
            return sleep.sleeping == 4  # every worker, until woken

        await until(settled)
    finally:
        await runner.stop()
    assert 10.0 in sleep.slept  # the backoff
    assert clock.now == began + timedelta(seconds=10)


async def test_idle_workers_wake_when_a_lease_ends(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    runner = JobRunner(app.state)
    sleep = FakeSleep(clock, runner)
    monkeypatch.setattr(jobs, "_sleep", sleep)
    user = await make_user()
    job_id = await start(app, user.id, "test.ok")
    assert await JobRunner(app.state)._claim() is not None  # pyright: ignore[reportPrivateUsage]
    clock.advance(seconds=20)  # the worker that took it died; its lease ends in 40 s
    runner.start()
    try:

        async def retried() -> bool:
            return (await get(app, job_id)).status == "succeeded"

        await until(retried)
    finally:
        await runner.stop()
    assert 40.0 in sleep.slept
    assert (await get(app, job_id)).attempts == 2


def test_stage_declarations_are_validated():
    with pytest.raises(ValueError, match="unique and weights positive"):
        job_handler("test.dup", stages=[("a", 1), ("a", 2)])
    with pytest.raises(ValueError, match="unique and weights positive"):
        job_handler("test.zero", stages=[("a", 0)])


async def test_stages_are_weighted_and_skipped_without_going_back(
    app: FastAPI, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(jobs, "PROGRESS_THROTTLE_SECONDS", 0)
    user = await make_user()
    with collect_events(app, user.id) as messages:
        job_id = await start(app, user.id, "test.staged")
        await app.state.jobs.run_until_idle()
    running = [m["data"] for m in messages if m["data"].get("step")]
    assert [(u["step"], u["progress"], u["step_current"], u["step_total"]) for u in running] == [
        ("parsing", 12, 1, 2),
        ("parsing", 25, None, None),
        ("indexing", 50, 0, 4),  # ocr skipped: parsing is now half the job
        ("indexing", 87, 3, 4),
        ("indexing", 100, 3, 4),  # succeeded
    ]
    assert (await get(app, job_id)).status == "succeeded"


async def test_progress_within_a_stage_is_throttled(
    app: FastAPI, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch
):
    now = [0.0]
    monkeypatch.setattr(jobs, "_monotonic", lambda: now[0])
    sent: list[dict[str, Any]] = []

    async def hook(values: dict[str, Any]) -> None:
        sent.append(values)

    async with system_ctx(app.state) as base:
        ctx = JobCtx(
            **{f: getattr(base, f) for f in base.__dataclass_fields__},
            stages=(("a", 1), ("b", 1)),
            progress_hook=hook,
        )
    await ctx.stage("a", current=1, total=10)
    await ctx.stage("a", current=2, total=10)  # dropped: same stage within 250 ms
    now[0] = 0.3
    await ctx.stage("a", current=3, total=10)
    await ctx.stage("b")  # stage changes are always sent
    assert [(v["step"], v["step_current"]) for v in sent] == [("a", 1), ("a", 3), ("b", None)]


async def test_an_idle_worker_only_reads(app: FastAPI, client: AsyncClient):
    del client  # starts the app
    statements: list[str] = []

    def record(*args: Any) -> None:
        statements.append(args[2])

    engine = app.state.engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        assert await app.state.jobs.run_one() is False
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert statements
    assert all(s.lstrip().upper().startswith("SELECT") for s in statements)


@pytest.mark.parametrize("linked_sqlite", ["this", "before 3.46"])
async def test_sqlite_statistics_are_refreshed(
    app: FastAPI, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch, linked_sqlite: str
):
    # Older SQLite (Ubuntu 24.04's system 3.45) never analyzes a table without statistics
    # through `PRAGMA optimize`, so the planner would never get any.
    if linked_sqlite == "before 3.46":
        monkeypatch.setattr(jobs, "OPTIMIZE_ANALYZES_ALL_TABLES", False)
    user = await make_user()
    for n in range(300):
        await start(app, user.id, "test.ok", name=f"stats {n}")
    await run_periodic(app.state, "core.sqlite_optimize")
    with direct_session(app) as db:
        analyzed = (db.execute(text("SELECT DISTINCT tbl FROM sqlite_stat1"))).scalars()
        assert "core_jobs" in set(analyzed)


async def test_finished_at_is_when_the_job_ends(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    # The status bar shows a success for a few seconds from `finished_at`, live from the event.
    running_clock[:] = [clock]
    user = await make_user()
    dispatched: list[Event] = []
    dispatch = events.dispatch

    async def recording(state: Any, event: Event) -> None:
        dispatched.append(event)
        await dispatch(state, event)

    monkeypatch.setattr(events, "dispatch", recording)
    with collect_events(app, user.id) as messages:
        job_id = await start(app, user.id, "test.slow")
        await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).finished_at == clock.now
    progress = [m for m in messages if m["type"] == "core.job.progress"]
    assert progress[-1]["data"]["status"] == "succeeded"
    assert progress[-1]["data"]["finished_at"] == clock.now.isoformat()
    # Followed by the outcome, once, for subscribers such as notifications (M18).
    [finished] = [e for e in dispatched if e.type == "core.job.finished"]
    assert (finished.data["job_id"], finished.data["status"]) == (job_id, "succeeded")


async def test_a_commit_queueing_hundreds_of_jobs_reaches_the_browser_whole(
    app: FastAPI, make_user: MakeUser
):
    # A sync queues a job per file in one commit (301 for a large course): each one's event is
    # put on the open stream before it takes the first, and none is lost to a `core.resync`.
    user = await make_user()
    with collect_events(app, user.id) as messages:
        async with system_ctx(app.state, user.id) as ctx:
            await ctx.run(
                jobs.enqueue_many, "test.ok", [(Payload(name=str(n)), None) for n in range(400)]
            )
            await ctx.commit()
        await run_after_commit(ctx)
        await drain(app.state)
    assert [m["data"]["status"] for m in messages] == ["pending"] * 400


async def test_bulk_jobs_leave_a_worker_for_the_others(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    rebuild = await start(app, user.id, "test.bulk")
    upload = await start(app, user.id, "test.ok")
    runner = JobRunner(app.state, concurrency=2, bulk=1)
    runner._bulk_running = 1  # another worker is already rebuilding
    assert await runner.run_one() is True
    assert (await get(app, upload)).status == "succeeded"
    assert (await get(app, rebuild)).status == "pending"  # older, but waits for the bulk slot
    runner._bulk_running = 0
    assert await runner.run_one() is True
    assert (await get(app, rebuild)).status == "succeeded"


async def test_background_jobs_have_workers_of_their_own(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    sync = await start(app, user.id, "test.background")
    upload = await start(app, user.id, "test.ok")
    runner = JobRunner(app.state, concurrency=1)
    # The one worker takes the user's job, not the older sync; the sync's worker takes it.
    assert await runner.run_one(jobs.FOREGROUND) is True
    assert (await get(app, upload)).status == "succeeded"
    assert (await get(app, sync)).status == "pending"
    assert await runner.run_one(jobs.FOREGROUND) is False
    assert await runner.run_one(jobs.BACKGROUND) is True
    assert (await get(app, sync)).status == "succeeded"


async def test_a_job_shows_what_it_waits_for(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    seen_waiting.clear()
    with collect_events(app, user.id) as messages:
        job_id = await start(app, user.id, "test.waits")
        await app.state.jobs.run_until_idle()
    assert [w.reason for w in seen_waiting] == ["ai.provider_busy"]
    waits = [m["data"]["waiting"] for m in messages if m["data"].get("status") == "running"]
    assert waits[-2:] == [{"reason": "ai.provider_busy", "until": None}, None]
    assert jobs.JobOut.of(await get(app, job_id)).waiting is None


async def test_on_failure_runs_however_the_job_ends(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, clock: Clock
):
    failures.clear()
    user = await make_user()
    # The handler fails.
    await start(app, user.id, "test.with_on_failure", name="fails")
    await app.state.jobs.run_until_idle()
    # Cancelled before a worker took it.
    queued = await start(app, user.id, "test.with_on_failure", name="cancelled")
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(jobs.job_cancel, jobs.JobRef(job_id=queued))
        await ctx.commit()
    # Its worker died.
    await start(app, user.id, "test.with_on_failure", name="died")
    assert await JobRunner(app.state)._claim() is not None  # pyright: ignore[reportPrivateUsage]
    clock.advance(seconds=61)
    await app.state.jobs.run_until_idle()
    # Succeeds: no call.
    await start(app, user.id, "test.with_on_failure", name="ok")
    await app.state.jobs.run_until_idle()
    # Its `on_failure` fails: the job's end is not saved either, so the sweep ends it later.
    broken_once.add("fails again")
    again = await start(app, user.id, "test.with_on_failure", name="fails again")
    with pytest.raises(RuntimeError):
        await app.state.jobs.run_until_idle()
    assert (await get(app, again)).status == "running"
    clock.advance(seconds=61)
    await app.state.jobs.run_until_idle()
    # Crashes once and succeeds when retried: no call.
    retried = await start(app, user.id, "test.retried_with_on_failure", name="crashes once")
    await app.state.jobs.run_until_idle()
    assert (await get(app, retried)).status == "pending"
    clock.advance(minutes=1)
    await app.state.jobs.run_until_idle()
    assert (await get(app, retried)).status == "succeeded"

    assert failures == [
        ("fails", "failed", "test.bad_input"),
        ("cancelled", "cancelled", None),
        ("died", "failed", "core.job_lease_expired"),
        ("fails again", "failed", "core.job_lease_expired"),
    ]


async def test_a_job_asked_for_again_while_it_runs_runs_once_more(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    user = await make_user()
    ran_again.clear()

    async def run(name: str) -> list[str]:
        ran_again.clear()
        await start(app, user.id, "test.asked_again", name=name, dedupe_key="k", again=True)
        await app.state.jobs.run_until_idle()
        return list(ran_again)

    # Once more after it ends, succeeded or failed, with the last request's payload.
    assert await run("ok:b,c") == ["ok:b,c", "c"]
    # Each run names its subject, the one run again too.
    with direct_session(app) as db:
        rows = (db.scalars(select(CoreJob).where(CoreJob.kind == "test.asked_again"))).all()
    assert sorted((r.subject_id, r.payload["name"]) for r in rows) == [
        ("c", "c"),
        ("ok:b,c", "ok:b,c"),
    ]
    assert await run("fails:d") == ["fails:d", "d"]
    # Not after the user stopped it.
    assert await run("cancelled:e") == ["cancelled:e"]
    # Asked again before it started: the queued one stands for it.
    ran_again.clear()
    for _ in range(2):
        await start(app, user.id, "test.asked_again", name="ok", dedupe_key="k", again=True)
    await app.state.jobs.run_until_idle()
    assert ran_again == ["ok"]

    # Ended by the sweep after its worker died: the one asked for follows all the same.
    ran_again.clear()
    job_id = await start(app, user.id, "test.asked_again", name="ok", dedupe_key="k", again=True)
    assert await JobRunner(app.state)._claim() is not None  # pyright: ignore[reportPrivateUsage]
    await start(app, user.id, "test.asked_again", name="f", dedupe_key="k", again=True)
    clock.advance(seconds=61)
    await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "failed"
    assert ran_again == ["f"]


async def test_withdrawing_leaves_a_job_that_has_started(app: FastAPI, make_user: MakeUser):
    user = await make_user()
    started = await start(app, user.id, "test.asked_again", name="ok", dedupe_key="a")
    queued = await start(app, user.id, "test.asked_again", name="ok", dedupe_key="b")
    claimed = await JobRunner(app.state)._claim()  # pyright: ignore[reportPrivateUsage]
    assert claimed is not None
    assert claimed.id == started
    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(jobs.withdraw, [started, queued])
        await ctx.commit()
    assert (await get(app, started)).status == "running"
    assert (await get(app, queued)).status == "cancelled"


async def claimed_names(app: FastAPI, clock: Clock, count: int, **kwargs: Any) -> list[str]:
    names: list[str] = []
    for _ in range(count):
        job = await JobRunner(app.state)._claim(**kwargs)  # pyright: ignore[reportPrivateUsage]
        assert job is not None
        names.append(job.payload["name"])
        clock.advance(seconds=1)
    return names


async def test_users_take_turns(app: FastAPI, make_user: MakeUser, clock: Clock):
    first, second = await make_user(), await make_user(email="b@example.com")
    for name in ("a1", "a2", "a3"):
        await start(app, first.id, "test.ok", name=name)
    clock.advance(seconds=1)
    await start(app, second.id, "test.ok", name="b1")
    # One user's many jobs do not hold back another's, queued after them.
    assert await claimed_names(app, clock, 4) == ["a1", "b1", "a2", "a3"]


async def test_every_user_with_due_jobs_takes_turns(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    users = [await make_user(email=f"{name}@example.com") for name in "abc"]
    for user, name in zip(users, "abc", strict=True):
        for index in range(2):
            await start(app, user.id, "test.ok", name=f"{name}{index}")
    assert await claimed_names(app, clock, 6) == ["a0", "b0", "c0", "a1", "b1", "c1"]


async def test_turns_count_only_in_the_lanes_claimed_and_never_before_priority(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    first, second = await make_user(), await make_user(email="b@example.com")
    await start(app, first.id, "test.bulk", name="bulk")
    assert await claimed_names(app, clock, 1) == ["bulk"]
    # A turn in the bulk lane is not one in the default lane.
    await start(app, first.id, "test.ok", name="a1")
    await start(app, first.id, "test.ok", name="a2")
    clock.advance(seconds=1)
    await start(app, second.id, "test.ok", name="b1")
    assert await claimed_names(app, clock, 1, lanes=frozenset({"default"})) == ["a1"]
    # A user never served still waits for a higher priority.
    third = await make_user(email="c@example.com")
    await start(app, third.id, "test.low", name="c-low")
    assert await claimed_names(app, clock, 3) == ["b1", "a2", "c-low"]


async def test_a_lower_priority_waits_while_a_higher_one_of_the_same_user_runs(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    first, second = await make_user(), await make_user(email="b@example.com")
    await start(app, first.id, "test.ok", name="a1")
    assert await claimed_names(app, clock, 1) == ["a1"]  # still running
    await start(app, first.id, "test.low", name="a-low")
    await start(app, second.id, "test.low", name="b-low")
    # Another worker leaves the first user's job of a lower priority until a1 ends.
    assert await claimed_names(app, clock, 1) == ["b-low"]
    assert await JobRunner(app.state)._claim() is None  # pyright: ignore[reportPrivateUsage]


async def test_a_kind_runs_no_more_than_its_at_once(
    app: FastAPI, make_user: MakeUser, clock: Clock
):
    first, second = await make_user(), await make_user(email="b@example.com")
    await start(app, first.id, "test.one_at_a_time", name="a1")
    await start(app, second.id, "test.one_at_a_time", name="b1")
    await start(app, second.id, "test.ok", name="b-ok")
    assert await claimed_names(app, clock, 1) == ["a1"]  # still running
    # Other workers take other kinds, not a second of this one.
    assert await claimed_names(app, clock, 1) == ["b-ok"]
    assert await JobRunner(app.state)._claim() is None  # pyright: ignore[reportPrivateUsage]


async def test_a_retry_is_a_turn(app: FastAPI, make_user: MakeUser, clock: Clock):
    first, second = await make_user(), await make_user(email="b@example.com")
    flaky_id = await start(app, first.id, "test.flaky", name="a-flaky")
    clock.advance(seconds=1)
    await start(app, second.id, "test.ok", name="b1")
    await start(app, second.id, "test.ok", name="b2")
    assert await app.state.jobs.run_one() is True  # a-flaky fails once and waits to retry
    assert (await get(app, flaky_id)).status == "pending"
    clock.advance(seconds=1)
    assert await claimed_names(app, clock, 1) == ["b1"]
    clock.advance(seconds=15)  # past its 10 s backoff, within b1's lease
    await start(app, first.id, "test.ok", name="a2")
    # Its retry is the first user's turn: the second user's job goes next.
    assert await claimed_names(app, clock, 3) == ["a-flaky", "b2", "a2"]


async def test_a_stage_reported_after_the_job_wrote_goes_through(
    app: FastAPI, make_user: MakeUser, monkeypatch: pytest.MonkeyPatch
):
    """A job that wrote holds the write lock until it ends; its progress is written in that
    same transaction. Written in a transaction of its own, it waited 5 s for the job's own
    lock and failed the job with "database is locked"."""
    monkeypatch.setattr(jobs, "PROGRESS_THROTTLE_SECONDS", 0)
    user = await make_user()
    with collect_events(app, user.id) as messages:
        job_id = await start(app, user.id, "test.writes_then_reports")
        await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "succeeded"
    steps = [(m["data"]["step"], m["data"]["progress"]) for m in messages if m["data"].get("step")]
    assert steps == [("work", 50), ("work", 100)]
    with direct_session(app) as db:
        assert db.scalar(select(CoreJob).where(CoreJob.kind == "side-effect")) is not None


async def test_the_heartbeat_renews_a_lease_while_its_job_holds_the_write_lock(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    """The lease is written in the job's transaction while that holds the write lock. In a
    transaction of its own the beat waited for the job's lock and was dropped, so a job that
    held the lock long enough lost its lease to another worker."""
    beat.update(clock=clock, wrote=asyncio.Event(), beaten=asyncio.Event())
    beats = 0

    async def until_next_beat() -> None:
        nonlocal beats
        beats += 1
        if beats == 1:
            await beat["wrote"].wait()
        else:  # the first beat was written
            beat["beaten"].set()
            await asyncio.Event().wait()

    monkeypatch.setattr(jobs, "_until_next_beat", until_next_beat)
    user = await make_user()
    job_id = await start(app, user.id, "test.writes_then_beats")
    await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "succeeded"
    assert beat["lease"] == clock.now + timedelta(seconds=jobs.LEASE_SECONDS)


async def test_the_heartbeat_renews_a_lease_while_its_job_reads_for_long(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    """A job in a long `ctx.run` that does not write holds its session's turn, not the write
    lock: the beat commits the lease on its own meanwhile. Waiting for the turn, it waited for
    the whole call, and a call longer than the lease let another worker take the job and
    throw away its work."""
    beat.update(clock=clock, reading=asyncio.Event(), beaten=asyncio.Event())
    beats = 0

    async def until_next_beat() -> None:
        nonlocal beats
        beats += 1
        if beats == 1:
            await beat["reading"].wait()
        else:  # the first beat was written
            beat["beaten"].set()
            await asyncio.Event().wait()

    monkeypatch.setattr(jobs, "_until_next_beat", until_next_beat)
    user = await make_user()
    job_id = await start(app, user.id, "test.reads_while_beating")
    await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "succeeded"
    assert beat["lease"] == clock.now + timedelta(seconds=jobs.LEASE_SECONDS)


async def test_the_lease_a_beat_writes_runs_from_when_it_is_written(
    app: FastAPI, make_user: MakeUser, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    """A beat that waits for the session's turn (the job wrote, and a call of it is under way)
    takes the lease from when it writes it. Taken before the wait, a long call left a lease
    that ran out sooner than it said, or one already past."""
    beat.update(clock=clock, wrote=asyncio.Event(), waiting=asyncio.Event(),
                beaten=asyncio.Event(), session=(None, None))  # fmt: skip
    beats = 0

    async def until_next_beat() -> None:
        nonlocal beats
        beats += 1
        if beats == 1:
            await beat["wrote"].wait()
        else:  # the first beat was written
            beat["beaten"].set()
            await asyncio.Event().wait()

    turn = context.session_turn

    def session_turn_(db: Any) -> asyncio.Lock:
        session, handler = beat["session"]
        if db is session and asyncio.current_task() is not handler:
            beat["waiting"].set()  # the beat, about to wait for the handler's turn
        return turn(db)

    monkeypatch.setattr(jobs, "_until_next_beat", until_next_beat)
    monkeypatch.setattr(context, "session_turn", session_turn_)
    user = await make_user()
    job_id = await start(app, user.id, "test.beats_behind_a_long_call")
    await app.state.jobs.run_until_idle()
    assert (await get(app, job_id)).status == "succeeded"
    assert beat["lease"] == clock.now + timedelta(seconds=jobs.LEASE_SECONDS)
