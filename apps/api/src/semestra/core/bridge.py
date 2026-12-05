"""Calls across the line between asynchronous and synchronous code while modules move from
`async def f(ctx: Ctx)` to `def f(ctx: SyncCtx)` (the sync engine, M00 §3.4).

Temporary: the last step of the move (the sync engine) deletes this file, so nothing here may
become part of how a module is meant to be written. Two helpers, one per direction, for a call
whose target may be written either way (another module's function, a registered callback):

* `await bridge.call(ctx, fn, *args)` from asynchronous code;
* `bridge.call_sync(ctx, fn, *args)` from synchronous code. An asynchronous `fn` then runs on
  the event loop with the `Ctx` the synchronous code was entered from, in the same transaction
  (SQLAlchemy's `await_only`, valid inside `AsyncSession.run_sync`, which `Ctx.run` uses).

Synchronous code calling a function known to be synchronous calls it directly, and
asynchronous code calling one uses `Ctx.run`, which stays.
"""

import inspect
from collections.abc import Callable
from typing import Any

from sqlalchemy.util import await_only

from semestra.core.context import Ctx, SyncCtx


def is_async(fn: Callable[..., Any]) -> bool:
    return inspect.iscoroutinefunction(fn) or inspect.iscoroutinefunction(
        getattr(fn, "__call__", None)  # noqa: B004  (an object whose __call__ is async)
    )


async def call(ctx: Ctx, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
    """`fn(ctx, *args, **kwargs)` from asynchronous code, whichever way `fn` is written."""
    if is_async(fn):
        return await fn(ctx, *args, **kwargs)
    result = await ctx.run(fn, *args, **kwargs)
    _refuse_awaitable(fn, result)
    return result


def call_sync(ctx: SyncCtx, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
    """`fn(ctx, *args, **kwargs)` from synchronous code, whichever way `fn` is written."""
    if not is_async(fn):
        result = fn(ctx, *args, **kwargs)
        _refuse_awaitable(fn, result)
        return result
    return await_only(fn(origin(ctx), *args, **kwargs))


def origin(ctx: SyncCtx) -> Ctx:
    """The `Ctx` synchronous code was entered from."""
    if ctx.origin is None:
        raise RuntimeError("this SyncCtx was not entered with Ctx.run")
    return ctx.origin


def _refuse_awaitable(fn: Callable[..., Any], result: object) -> None:
    # A callable that looked synchronous but returned a coroutine (a lambda around an async
    # function): fail loudly instead of dropping the work.
    if inspect.isawaitable(result):
        if inspect.iscoroutine(result):
            result.close()
        raise TypeError(f"{fn!r} returned an awaitable; declare it with async def")
