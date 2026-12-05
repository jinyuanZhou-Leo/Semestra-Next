"""Synchronous code calling code that is still asynchronous, while modules move from
`async def f(ctx: Ctx)` to `def f(ctx: SyncCtx)` (the sync engine, M00 §3.4).

Temporary: the last step of the move (the sync engine) deletes this file, and
`tests/test_sync_transition.py` lists every file that still uses it, so the list can only
shrink. The lasting ways across are `await ctx.run(fn)` (asynchronous code entering synchronous
code) and `await ctx.call(fn)` (a function that may be written either way).

`call_sync(ctx, fn, *args)` runs `fn` on the event loop with the `Ctx` the synchronous code
was entered from, in the same transaction (SQLAlchemy's `await_only`, valid inside
`AsyncSession.run_sync`, which `Ctx.run` uses).
"""

from collections.abc import Callable
from typing import Any

from sqlalchemy.util import await_only

from semestra.core.context import Ctx, SyncCtx, is_async, refuse_awaitable


def call_sync(ctx: SyncCtx, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
    """`fn(ctx, *args, **kwargs)` from synchronous code, whichever way `fn` is written."""
    if not is_async(fn):
        result = fn(ctx, *args, **kwargs)
        refuse_awaitable(fn, result)
        return result
    return await_only(fn(origin(ctx), *args, **kwargs))


def origin(ctx: SyncCtx) -> Ctx:
    """The `Ctx` synchronous code was entered from."""
    if ctx.origin is None:
        raise RuntimeError("this SyncCtx was not entered with Ctx.run")
    return ctx.origin
