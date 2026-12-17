"""Domain events (M00 §3.8).

`events.publish(ctx, "academics.course.deleted", {"course_ids": [...]})` queues the event on
the ctx; it is dispatched only after the transaction commits (`run_after_commit`), in a
background task so the response does not wait for it (`drain` waits, e.g. at shutdown). Dispatch
runs every subscriber in its own system ctx and transaction, so one failing subscriber cannot
affect the others or the publisher, then pushes the event to the user's live connections (SSE,
see `core.realtime`): a tab that refetches on the message sees what the subscribers changed.

A few events must run *inside* the publisher's transaction instead, e.g. `academics.course.deleting`
lets other modules delete their rows together with the course. Those are subscribed with
`in_transaction=True` and published with `publish_in_transaction`: the subscribers run at once
with the publisher's ctx, and an exception aborts the whole operation.

An event that only says "this changed" (`calendar.changed {program_id}`) is declared with
`coalesce`: a transaction that publishes it many times (a batch of forty to-dos) dispatches it
once per distinct data, so subscribers do their work once.

Work that waits on the outside world after a commit (a push service) runs with `spawn`, so it
holds up neither the response nor the dispatch of other events, and `drain` still waits for it.

Part of a transaction that may fail on its own (one item of a batch) runs in `savepoint`: rolled
back, it takes the events and after-commit work it queued with it, so nothing is told of what was
not written.

Every event type is declared once by the module that publishes it (`events.declare(...)` in the
module's `__init__.py`): publishing or subscribing to an undeclared one is a bug (an error in tests,
a logged error otherwise). The after-commit ones are pushed to the user's browser, but for those
declared with `browser=False`, which only the server's subscribers act on (`core.job.finished`):
they would only take room in the stream. `semestra events` lists the pushed ones
(`packages/api-client/events.json`) and the web app's tests check that each one refreshes
something (M00 §4.7).
"""

import asyncio
from collections import defaultdict
from collections.abc import Awaitable, Callable, Coroutine, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Protocol

import structlog
from starlette.datastructures import State

from semestra.core.context import Ctx, SyncCtx, is_async, refuse_awaitable, run_as_system

log = structlog.get_logger()


@dataclass(frozen=True)
class Event:
    type: str
    data: dict[str, Any]
    # The user the event concerns; only then is it pushed over SSE.
    user_id: str | None
    # The id of the request that caused it (`Ctx.origin_request`), sent along over SSE: the tab
    # that sent that request knows it, and skips refetching what it fetched again after the answer.
    origin: str | None = None

    def changed(self, *fields: str) -> bool:
        """Whether an `*.updated` event changed any of `fields`: its `fields` lists what it
        changed, and an event without that list may have changed anything (M00 §4.7)."""
        listed = self.data.get("fields")
        return not isinstance(listed, list) or any(field in listed for field in fields)


# Synchronous subscribers are entered with `Ctx.run`; asynchronous ones are for work that waits
# on the network (M00 §3.8). `in_transaction` subscribers are synchronous: they run inside the
# publisher's database work.
type Subscriber = Callable[[Ctx, Event], Awaitable[None]] | Callable[[SyncCtx, Event], None]


class SubscriberDecorator(Protocol):
    def __call__[F: Subscriber](self, fn: F, /) -> F: ...


class EventBus:
    def __init__(self) -> None:
        self._subscribers: defaultdict[str, list[Subscriber]] = defaultdict(list)
        self._in_transaction: defaultdict[str, list[Callable[[SyncCtx, Event], None]]] = (
            defaultdict(list)
        )
        self._coalesced: set[str] = set()
        self._declared: set[str] = set()
        self._declared_in_transaction: set[str] = set()
        self._server_only: set[str] = set()
        # Set by the test harness: an undeclared event raises instead of being logged.
        self.strict = False

    def declare(
        self, *event_types: str, in_transaction: bool = False, browser: bool = True
    ) -> None:
        """Declares event types a module publishes: after commit (`publish`, also pushed to the
        user's browser unless `browser=False`: no page reads it, only subscribers here do), or
        with `in_transaction=True` inside the publisher's transaction (`publish_in_transaction`,
        never pushed). A type may be both."""
        if in_transaction:
            self._declared_in_transaction.update(event_types)
            return
        self._declared.update(event_types)
        if not browser:
            self._server_only.update(event_types)

    def declared(self) -> list[str]:
        """The after-commit event types pushed to the browser."""
        return sorted(self._declared - self._server_only)

    def verify(self) -> None:
        """Every subscription names a declared event type (checked once all modules registered)."""
        for kinds, declared in (
            (self._subscribers, self._declared),
            (self._in_transaction, self._declared_in_transaction),
        ):
            missing = sorted(set(kinds) - declared)
            if missing:
                raise RuntimeError(f"subscribed to undeclared events: {', '.join(missing)}")

    def _check(self, event_type: str, declared: set[str]) -> None:
        if event_type in declared:
            return
        if self.strict:
            raise RuntimeError(f"undeclared event {event_type!r}: add it to events.declare")
        log.error("event_undeclared", event_type=event_type)

    def coalesce(self, event_type: str) -> None:
        """Declares an idempotent event: within one transaction, publishing it again with the
        same data adds nothing."""
        self._coalesced.add(event_type)

    def subscribe(self, event_type: str, *, in_transaction: bool = False) -> SubscriberDecorator:
        def decorate[F: Subscriber](fn: F) -> F:
            if not in_transaction:
                self._subscribers[event_type].append(fn)
            elif is_async(fn):
                raise TypeError(f"{fn!r}: an in_transaction subscriber is a plain def")
            else:
                self._in_transaction[event_type].append(fn)  # pyright: ignore[reportArgumentType]
            return fn

        return decorate

    def publish_in_transaction(
        self, ctx: SyncCtx, event_type: str, data: dict[str, Any], *, user_id: str | None = None
    ) -> None:
        """Run the `in_transaction` subscribers now, in the caller's transaction. Not pushed
        over SSE; errors propagate so the caller's operation is rolled back. Asynchronous
        callers use `await ctx.run(events.publish_in_transaction, ...)`."""
        self._check(event_type, self._declared_in_transaction)
        target = user_id if user_id is not None else (ctx.user.id if ctx.user else None)
        event = Event(event_type, data, target)
        for subscriber in self._in_transaction.get(event_type, []):
            refuse_awaitable(subscriber, subscriber(ctx, event))

    def publish(
        self,
        ctx: Ctx | SyncCtx,
        event_type: str,
        data: dict[str, Any],
        *,
        user_id: str | None = None,
    ) -> None:
        """Queue an event for after commit. `user_id` defaults to the ctx user."""
        self._check(event_type, self._declared)
        if self.strict and ctx.reading:
            raise RuntimeError(
                f"{event_type!r} published while serving a GET: a read must not change anything "
                "(the browser sends reads without `X-Request-ID`, so its echo would refetch)"
            )
        target = user_id if user_id is not None else (ctx.user.id if ctx.user else None)
        event = Event(event_type, data, target, ctx.origin_request)
        # One dispatcher per transaction, so its events reach subscribers and SSE in order.
        for callback in ctx.after_commit:
            if isinstance(callback, _Dispatcher):
                if event_type in self._coalesced and event in callback.events:
                    return
                callback.events.append(event)
                return
        ctx.after_commit.append(_Dispatcher(self, ctx.state, [event]))

    @contextmanager
    def savepoint(self, ctx: SyncCtx) -> Generator[None]:
        """A savepoint of `ctx`'s transaction (`begin_nested`) that also undoes, when its block
        raises, the events and after-commit callbacks queued inside it; the exception goes on.
        `in_transaction` subscribers run inside it and are rolled back with it. The caller's
        transaction must have begun with a write (pysqlite starts it only then, and a first
        savepoint would be the transaction itself): refused otherwise."""
        dbapi = ctx.db.connection().connection.dbapi_connection
        if not getattr(dbapi, "in_transaction", True):
            raise RuntimeError("savepoint before the transaction's first write")
        undo = _queued(ctx)
        try:
            with ctx.db.begin_nested():
                yield
        except BaseException:
            undo()
            raise

    async def dispatch(self, state: State, event: Event) -> None:
        """Deliver an already committed event. Never raises (but an undeclared one, in tests)."""
        self._check(event.type, self._declared)
        for subscriber in self._subscribers.get(event.type, []):
            try:
                await run_as_system(state, event.user_id, subscriber, event)
            except Exception:
                log.exception("event_subscriber_failed", event_type=event.type)
        realtime = getattr(state, "realtime", None)
        if (
            realtime is not None
            and event.user_id is not None
            and event.type not in self._server_only
        ):
            message: dict[str, Any] = {"type": event.type, "data": event.data}
            if event.origin is not None:
                message["origin"] = event.origin
            realtime.send(event.user_id, message)


def _queued(ctx: SyncCtx) -> Callable[[], None]:
    """Forgets, when called, the events and after-commit callbacks queued on `ctx` since."""
    pending = len(ctx.after_commit)
    queued = [(cb, len(cb.events)) for cb in ctx.after_commit if isinstance(cb, _Dispatcher)]

    def undo() -> None:
        del ctx.after_commit[pending:]
        for dispatcher, count in queued:
            del dispatcher.events[count:]

    return undo


@dataclass
class _Dispatcher:
    """The after-commit callback that dispatches a transaction's events in a background task."""

    bus: EventBus
    state: State
    events: list[Event]

    async def __call__(self) -> None:
        spawn(self.state, self._run())

    async def _run(self) -> None:
        for event in self.events:
            await self.bus.dispatch(self.state, event)


def spawn(state: State, work: Coroutine[Any, Any, None]) -> None:
    """Runs `work` in the background, tracked so that `drain` waits for it."""
    task = asyncio.create_task(work)
    pending = _pending(state)
    pending.add(task)
    task.add_done_callback(pending.discard)


def _pending(state: State) -> set[asyncio.Task[None]]:
    pending: set[asyncio.Task[None]] | None = getattr(state, "event_tasks", None)
    if pending is None:
        pending = set[asyncio.Task[None]]()
        state.event_tasks = pending
    return pending


async def drain(state: State) -> None:
    """Wait for every dispatch started so far, including the ones those start."""
    pending = _pending(state)
    # Only the unfinished ones: a finished task leaves the set in a callback that has not run
    # yet, and gathering finished tasks returns without yielding, so this would spin forever.
    while running := [t for t in pending if not t.done()]:
        await asyncio.gather(*running, return_exceptions=True)


events = EventBus()
