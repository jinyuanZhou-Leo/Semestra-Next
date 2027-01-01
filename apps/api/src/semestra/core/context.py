"""Request context (M00 §3.4).

`Ctx` is what every service function and capability receives. The identity behind it is resolved
by the authenticator that the auth module (M01) installs on `app.state.authenticator`; core only
knows the protocol so that it never imports a feature module at runtime.
"""

import asyncio
import inspect
import math
import re
import uuid
import weakref
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from concurrent.futures import Future
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field, fields
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Any, Concatenate, Literal, Protocol, cast

import anyio
import anyio.to_thread
import structlog
from fastapi import Depends, Request, Response
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session, sessionmaker
from starlette.datastructures import State

from semestra.core.auth_schemes import AccessToken, PersonalAccessToken, SessionCookie
from semestra.core.config import Settings
from semestra.core.db import WriteLockHeld, working_for
from semestra.core.errors import AppError

if TYPE_CHECKING:
    from semestra.modules.auth.models import AuthUser

SUPPORTED_LOCALES = ("en", "zh-CN")
DEFAULT_LOCALE = "en"
Actor = Literal["user", "agent", "mcp", "system"]


@dataclass(frozen=True)
class ScopeRef:
    program_id: str
    term_id: str | None = None

    @classmethod
    def parse(cls, header: str | None) -> ScopeRef | None:
        """`program:<id>;term:<id>` → ScopeRef. Malformed input is ignored."""
        if not header:
            return None
        parts: dict[str, str] = {}
        for chunk in header.split(";"):
            key, sep, value = chunk.strip().partition(":")
            if sep and value:
                parts[key.strip()] = value.strip()
        if "program" not in parts:
            return None
        return cls(parts["program"], parts.get("term"))


@dataclass(frozen=True)
class AuthInfo:
    """How the request was authenticated. `pat` requests are restricted (see capability.py)."""

    # `app`: the desktop app's own window, through its private channel (`core/app_channel.py`).
    kind: Literal["cookie", "jwt", "pat", "app"]
    session_id: str | None = None
    token_id: str | None = None
    scopes: tuple[str, ...] = ()
    # When the session last proved who is using it (sign-in or re-authentication).
    verified_at: datetime | None = None


@dataclass
class Identity:
    user: AuthUser
    auth: AuthInfo
    # Set when the authenticator extended the session and the cookie must be re-issued.
    cookie_token: str | None = None


@dataclass
class _BaseCtx:
    """What `Ctx` and `SyncCtx` share (see `Ctx.run`)."""

    # Used only in a database thread: by `SyncCtx` code, or through `Ctx.run`/`Ctx.commit`.
    db: Session
    user: AuthUser | None
    locale: str
    now: datetime
    scope: ScopeRef | None
    actor: Actor
    request_id: str
    auth: AuthInfo | None = field(default=None)
    # Where the running capability was called from ("http", "agent", "mcp"); set by
    # `Registry.invoke`. It only decides the shape of the output (a token over HTTP gets the full
    # output); permission rules use `delegated`, which a token has on every route.
    surface: str = "http"
    # The request's id when a browser tab can tell the change it caused (a capability called over
    # HTTP, or a custom route that sets it once the response follows its commit): every event of
    # the request carries it (as `origin`), and the tab that sent it skips refetching what it
    # fetched again after the answer (`app/realtime.ts`). The agent, MCP and subscribers set
    # none, so their events always refetch (M00 §4.7).
    origin_request: str | None = None
    # The request is a GET capability. Reads send no `X-Request-ID` (so they need no CORS
    # preflight), which only works because they publish no events: no tab has to tell their echo
    # from other changes. Under test, `events.publish` raises on such a ctx.
    reading: bool = False
    # Values worked out once per request (e.g. the installed plugins); whoever changes the
    # underlying data drops its key.
    cache: dict[object, Any] = field(default_factory=lambda: {})
    # Side effects (emails, ...) to run once the transaction has been committed.
    after_commit: list[Callable[[], Awaitable[None]]] = field(default_factory=lambda: [])
    # `app.state`: settings, session factory and module runtimes (mailer, ...) hang off it.
    state: State = field(default_factory=State)

    @property
    def settings(self) -> Settings:
        return self.state.settings

    @property
    def delegated(self) -> bool:
        """Acting for the user rather than as the user: Sem, or an MCP client with a personal
        access token (on `/mcp` and on capability REST routes alike). Rules that keep a delegate
        from going past what the user allowed key on this, never on `surface`."""
        return self.actor in ("agent", "mcp")

    @property
    def user_id(self) -> str:
        if self.user is None:
            raise AppError("common.unauthenticated", 401)
        return self.user.id


class _UserOwned(Protocol):
    @property
    def user_id(self) -> object: ...


@dataclass
class SyncCtx(_BaseCtx):
    """The ctx that synchronous code gets (`def f(ctx: SyncCtx, ...)`), in a database thread:
    the same request, user, session and transaction as the `Ctx` it came from.

    Business code that only reads and writes the database is written against this (M00 §3.4);
    code that waits on the network keeps a `Ctx` and enters synchronous code with `Ctx.run`.
    Lists and dicts on it (`after_commit`, `cache`) are the very objects of that `Ctx`.
    """

    # The `Ctx` this one was entered from (`Ctx.run`), which sees what this one switches.
    origin: Ctx | None = field(default=None, repr=False, compare=False)

    def __setattr__(self, name: str, value: Any) -> None:
        # One request, one identity: what synchronous code switches (`actor`, `surface`) is
        # switched for the code it calls back on the event loop too.
        object.__setattr__(self, name, value)
        origin = self.__dict__.get("origin")
        if origin is not None and name in _SHARED:
            setattr(origin, name, value)

    def get_owned[T: _UserOwned](self, model: type[T], id_: str) -> T | None:
        """The row of `model` with this id when it is the user's own, else `None` (a row of
        someone else is no different from a missing one). The caller raises its own
        not-found error."""
        row = self.db.get(model, id_)
        return row if row is not None and row.user_id == self.user_id else None


_SHARED = frozenset(f.name for f in fields(_BaseCtx)) - {"db"}


@dataclass
class Ctx(_BaseCtx):
    """The ctx of code on the event loop (routes, job handlers, code that waits on the
    network). It never touches `db` itself: database work runs in a thread with `run`."""

    async def call(self, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
        """`fn(ctx, *args, **kwargs)` for a function that may be written either way: an
        `async def` taking a `Ctx` is awaited, a `def` taking a `SyncCtx` is entered with `run`.
        Registries whose entries may wait on the network (capabilities, event subscribers,
        periodic tasks, job hooks) call their entries with this."""
        if is_async(fn):
            return await fn(self, *args, **kwargs)
        return await self.run(fn, *args, **kwargs)

    async def run[**P, R](
        self, fn: Callable[Concatenate[SyncCtx, P], R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        """Runs synchronous database code, `fn(sync_ctx, *args, **kwargs)`, in this ctx's
        transaction, in a database thread (`db_thread`), and returns its result: the one way
        code on the event loop enters it. One call per stretch of database work between two
        waits on something else. Refuses an `fn` that hands back an awaitable (an async
        function), which would otherwise come back unawaited and look like a truthy result."""

        def call() -> R:
            result = fn(self.sync_view(), *args, **kwargs)
            refuse_awaitable(fn, result)
            end_read(self.db)
            return result

        return await session_thread(self.state, self.db, call)

    async def commit(self) -> None:
        """Commits this ctx's transaction (in a database thread). Nothing to do when none is
        open, as after a read that `run` already ended (`end_read`)."""
        async with session_turn(self.db):
            if not session_idle(self.db):
                await _in_session_thread(self.state, self.db, self.db.commit)

    async def rollback(self) -> None:
        """Rolls this ctx's transaction back (in a database thread), when one is open."""
        async with session_turn(self.db):
            if not session_idle(self.db):
                await _in_session_thread(self.state, self.db, self.db.rollback)

    async def start_over(self) -> None:
        """Rolls back and forgets what the work so far queued and worked out, so that it can run
        once more from its beginning."""
        await self.rollback()
        self.after_commit.clear()
        self.cache.clear()

    async def close(self) -> None:
        """Ends this ctx's session early (rolling back what was not committed), giving its
        connection back: a response that stays open for minutes (a stream) holds none."""
        await close_session(self.state, self.db)

    def sync_view(self) -> SyncCtx:
        values: dict[str, Any] = {f.name: getattr(self, f.name) for f in fields(_BaseCtx)}
        return SyncCtx(**values, origin=self)


def end_read(db: Session) -> None:
    """Gives `db`'s connection back to the pool when its transaction has only read so far:
    nothing waits to be flushed and the database began no transaction (pysqlite begins one at
    the first write). Such a read holds no lock and no snapshot, so ending it loses nothing,
    while keeping it would hold a pooled connection through whatever the caller waits on next,
    the network included (read → network → write, M00 §3.4). After a write the transaction
    stays open until the caller commits or rolls back. Called in a database thread."""
    if not db.in_transaction() or db.new or db.dirty or db.deleted:
        return
    dbapi = db.connection().connection.dbapi_connection
    if getattr(dbapi, "in_transaction", True):  # another driver: assume it began one
        return
    db.commit()


def session_turn(db: Session) -> asyncio.Lock:
    """Held while a database thread works with `db`: a session is not thread-safe, and code
    that waits on several things at once with one ctx (the parts of an AI extraction, each
    checking the usage limit) would otherwise have two threads in it at once. Its calls take
    turns instead, in the order they came."""
    lock = db.info.get(_TURN)
    if lock is None:
        lock = db.info[_TURN] = asyncio.Lock()
    return cast(asyncio.Lock, lock)


_TURN = "semestra.turn"


def session_idle(db: Session) -> bool:
    """`db` has no transaction open: it holds no connection and nothing waits to be flushed
    (adding an object begins one), so committing, rolling back or closing it is bookkeeping
    with no database work, which needs no trip to a database thread. Most requests only read,
    and `end_read` has ended their transaction by the time they commit and close."""
    return not db.in_transaction()


class DbThreads:
    """The worker threads database code runs in (`app.state.db_threads`, M00 §3.4), in two lanes.

    Most calls share `shared`: at most `DB_THREADS` at once. A session that has written holds
    SQLite's write lock until it commits or rolls back, across awaits, while other writers wait
    for that lock inside threads of the shared lane (`core/db.WriteQueue`). Were its next call to
    queue behind them, it could not release the lock until one of them gave up (`database is
    locked`). So a session in a write transaction (`in_write_transaction`) runs its calls in
    `writers`, which never waits, and so does other database work of the task that holds it
    (`own_session` reads such as a job's cancel check). SQLite admits one writer at a time, so
    that lane holds one such session, besides one that failed to take the lock and is rolling
    back. Which sessions are writing is noted after each of their calls (`session_thread`)."""

    def __init__(self, size: int) -> None:
        self.shared = anyio.CapacityLimiter(size)
        self.writers = anyio.CapacityLimiter(math.inf)
        # Sessions in a write transaction, and the task whose call began it.
        self.writing: weakref.WeakKeyDictionary[Session, asyncio.Task[Any] | None] = (
            weakref.WeakKeyDictionary()
        )

    def limiter(self, db: Session | None = None) -> anyio.CapacityLimiter:
        if db is not None and db in self.writing:
            return self.writers
        task = asyncio.current_task()
        if task is not None and any(holder is task for holder in self.writing.values()):
            return self.writers
        return self.shared

    def note(self, db: Session, writing: bool) -> None:
        if writing:
            self.writing.setdefault(db, asyncio.current_task())
        else:
            self.writing.pop(db, None)


def _for_task[R](fn: Callable[[], R]) -> Callable[[], R]:
    """`fn`, run in a database thread for the calling task (`working_for`): a write it makes
    while that task holds the write lock through another connection is refused at once
    (`WriteQueue`, `WriteLockHeld`) instead of waiting for the task's own lock."""
    task = asyncio.current_task()

    def call() -> R:
        working_for(task)
        try:
            return fn()
        finally:
            working_for(None)

    return call


def in_write_transaction(db: Session) -> bool:
    """`db` began a write at the database: pysqlite began a transaction before its first write,
    so it holds SQLite's write lock (or failed to take it and has yet to roll back). A
    transaction that only read, or only has objects waiting to be flushed, has not. Reads no
    more than the driver's flag, so it is cheap; called in a database thread."""
    transaction = db.get_transaction()
    if transaction is None:
        return False
    for connection in transaction.connections:
        if connection.closed or connection.invalidated:
            continue
        dbapi = connection.connection.dbapi_connection
        # Another driver: assume it began one.
        if dbapi is not None and getattr(dbapi, "in_transaction", True):
            return True
    return False


async def _until_ended[R](fn: Callable[[], R], limiter: anyio.CapacityLimiter) -> R:
    """`fn()` in a worker thread, returning only once the thread is done with it, however the
    caller is cancelled. AnyIO alone waits only when one of its own scopes is cancelled:
    `asyncio.Task.cancel()` (Stop in a chat, a timeout, the server shutting down) ends its wait at
    once while the thread runs on, and the caller then closes the session under the running
    statement, which reads freed memory and crashes the process. A call whose thread has not
    begun when it is cancelled never runs."""
    work = Future[None]()

    def call() -> R | None:
        if not work.set_running_or_notify_cancel():
            return None  # cancelled first: nobody takes the result
        try:
            return fn()
        finally:
            work.set_result(None)

    try:
        return cast(R, await anyio.to_thread.run_sync(call, limiter=limiter))
    except asyncio.CancelledError:
        if not work.cancel():  # it began
            ended = asyncio.wrap_future(work)
            with anyio.CancelScope(shield=True):
                while not ended.done():  # cancelled again meanwhile: keep waiting
                    with suppress(asyncio.CancelledError):
                        await asyncio.wait([ended])
        raise


async def db_thread[*A, R](state: State, fn: Callable[[*A], R], /, *args: *A) -> R:
    """Runs `fn(*args)` in a worker thread, where database code runs (M00 §3.4): never on the
    event loop. At most `DB_THREADS` at once (`DbThreads`), but never behind writers waiting for
    a lock that the calling task holds; the pool never makes a thread wait for a connection
    (`core/db.py`). Not abandoned when cancelled (`_until_ended`): a transaction is never left
    half done. Code with a ctx uses `Ctx.run`, code with a bare session `session_thread`; this
    is for work that opens its own. Refuses a session (as an argument or the owner of a bound
    `fn`): only `session_thread` can tell whether it has written, so a session here would wait
    behind writers waiting for its own lock under load (`DbThreads`)."""
    if isinstance(getattr(fn, "__self__", None), Session) or any(
        isinstance(arg, Session) for arg in args
    ):
        raise TypeError("db_thread got a session: use session_thread (or Ctx.run) for it")
    threads: DbThreads = state.db_threads
    call = _for_task(lambda: fn(*args))
    return await _until_ended(call, threads.limiter())


async def session_thread[*A, R](
    state: State, db: Session, fn: Callable[[*A], R], /, *args: *A
) -> R:
    """`db_thread` for work with `db`, taking its turn (`session_turn`): what is done with a
    session outside `Ctx.run`, such as signing in before a ctx exists, so that no two threads
    are ever in one session. A session that has written runs in the writers' lane
    (`DbThreads`): every call on a session goes through here or `Ctx`'s methods, never a bare
    `db_thread`, which could not tell."""
    async with session_turn(db):
        return await _in_session_thread(state, db, fn, *args)


async def _in_session_thread[*A, R](
    state: State, db: Session, fn: Callable[[*A], R], /, *args: *A
) -> R:
    """`session_thread` for a caller that holds `db`'s turn already."""
    threads: DbThreads = state.db_threads
    writing = db in threads.writing

    def call() -> R:
        nonlocal writing
        try:
            return fn(*args)
        finally:
            writing = in_write_transaction(db)

    try:
        return await _until_ended(_for_task(call), threads.limiter(db))
    finally:
        # Unchanged when the call was cancelled before its thread began.
        threads.note(db, writing)


async def own_session[*A, R](state: State, fn: Callable[[Session, *A], R], /, *args: *A) -> R:
    """`fn(db, *args)` with a session of its own, in a database thread: short work outside any
    caller's transaction (a job's progress, a rate limit). `fn` commits what it writes; the
    session is closed after it."""

    def run() -> R:
        with state.session_factory() as db:
            return fn(db, *args)

    return await db_thread(state, run)


async def where_locked[R](state: State, db: Session | None, fn: Callable[[Session], R]) -> R:
    """Bookkeeping written beside `db`'s work (a job's progress, its lease): `fn(db)` in `db`'s
    own transaction while that holds the write lock, else `fn` with a session of its own
    (`own_session`), committed. A session of its own could not write while `db` holds the
    lock (it would wait for it, `WriteLockHeld` when the same task asks). No `db` (no work
    beside it yet): a session of its own.

    Only writing in `db`'s transaction waits for `db`'s turn (`session_turn`). A call on `db`
    that does not write (a long read or computation, or one queued for a thread) holds the
    turn but not the lock, and waiting for the turn would hold the bookkeeping (a job's lease)
    for the whole call; so the session of its own is chosen without it. `db` is noted as
    writing when the call that began to write ends (`DbThreads.note`), so such a call may take
    the lock while the session of its own writes: that write then waits for the lock (or is
    refused at once when the same task asks, `WriteLockHeld`), and if `db` is writing by the
    time it gives up, `fn` is written in `db`'s transaction instead. That is decided again in
    `db`'s turn, where `db` cannot begin or end a write in between. Nothing waits in a circle:
    the session of its own holds no lock once it gave up, and `db`'s calls after its first
    write run in the writers' lane."""

    def own(session: Session) -> R:
        result = fn(session)
        session.commit()
        return result

    if db is None:
        return await own_session(state, own)
    writing = state.db_threads.writing
    while True:
        if db not in writing:
            try:
                return await own_session(state, own)
            except OperationalError, WriteLockHeld:  # the lock, held by `db` or someone else
                if db not in writing:
                    raise
        async with session_turn(db):
            if db in writing:
                return await _in_session_thread(state, db, fn, db)
        # `db` committed or rolled back meanwhile: a session of its own after all.


async def close_session(state: State, session: Session) -> None:
    """Closes a session of its own (giving its connection back, rolling back what was not
    committed), in a database thread, even when the caller is being cancelled, however often:
    a session left open would keep its connection, and the write lock if it wrote. An idle
    session (`session_idle`) holds no connection: closing it is done in place."""
    cancelled = None
    closed = False
    with anyio.CancelScope(shield=True):
        while not closed:
            try:
                async with session_turn(session):
                    if session_idle(session):
                        session.close()
                    else:
                        await _in_session_thread(state, session, session.close)
                closed = True
            except asyncio.CancelledError as exc:
                cancelled = exc
    if cancelled is not None:
        raise cancelled


async def run_after_commit(ctx: Ctx) -> None:
    """Runs deferred side effects; one failing must not stop the others or the response."""
    callbacks, ctx.after_commit = ctx.after_commit, []
    for callback in callbacks:
        try:
            await callback()
        except Exception:
            structlog.get_logger().exception("after_commit_failed")


type AnyCtx = Ctx | SyncCtx
"""Code written synchronously that both kinds of caller reach without a transaction (pure reads
of the ctx, `after_commit` work), so it needs no `ctx.run`."""


def is_async(fn: Callable[..., Any]) -> bool:
    """Written `async def` (also an object whose `__call__` is)."""
    return inspect.iscoroutinefunction(fn) or inspect.iscoroutinefunction(
        getattr(fn, "__call__", None)  # noqa: B004
    )


def refuse_awaitable(fn: Callable[..., Any], result: object) -> None:
    """A callable that looked synchronous returned a coroutine (a lambda around an async
    function): fail loudly instead of dropping the work."""
    if inspect.isawaitable(result):
        if inspect.iscoroutine(result):
            result.close()
        raise TypeError(f"{fn!r} returned an awaitable; declare it with async def")


class Authenticator(Protocol):
    """Runs in a database thread with the request's session and commits what it noted."""

    def __call__(
        self, request: Request, response: Response, db: Session, now: datetime
    ) -> Identity | None: ...


def pick_locale(accept_language: str | None, preferred: str | None = None) -> str:
    """User preference first, then the best Accept-Language match, then English."""
    if preferred in SUPPORTED_LOCALES:
        return preferred  # pyright: ignore[reportReturnType]
    for part in (accept_language or "").split(","):
        tag = part.split(";")[0].strip().lower()
        if not tag:
            continue
        if tag.startswith("zh"):
            return "zh-CN"
        if re.fullmatch(r"en(-\w+)?", tag):
            return "en"
    return DEFAULT_LOCALE


def client_ip(request: Request, trusted_hops: int = 0) -> str | None:
    if trusted_hops > 0:
        forwarded = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",")]
        forwarded = [p for p in forwarded if p]
        if len(forwarded) >= trusted_hops:
            return forwarded[-trusted_hops]
    return request.client.host if request.client else None


async def get_session(request: Request) -> AsyncIterator[Session]:
    factory: sessionmaker[Session] = request.app.state.session_factory
    session = factory()
    try:
        yield session
    finally:
        await close_session(request.app.state, session)


def _anonymous_ctx(request: Request, db: Session) -> Ctx:
    request_id: str = getattr(request.state, "request_id", None) or str(uuid.uuid7())
    return Ctx(
        db=db,
        user=None,
        locale=pick_locale(request.headers.get("accept-language")),
        now=request.app.state.now(),
        scope=ScopeRef.parse(request.headers.get("x-semestra-scope")),
        actor="user",
        request_id=request_id,
        state=request.app.state,
    )


def _sign_in(
    ctx: _BaseCtx,
    request: Request,
    response: Response,
    *,
    required: bool,
    allow_pat: bool,
) -> None:
    """Authenticates the request and sets who it is on `ctx` (in a database thread: `ctx.db`
    is the request's session). Without an installed authenticator nobody is signed in."""
    authenticator: Authenticator | None = getattr(request.app.state, "authenticator", None)
    identity = authenticator(request, response, ctx.db, ctx.now) if authenticator else None
    if identity is None and required:
        raise AppError("common.unauthenticated", 401)
    if identity is not None and identity.auth.kind == "pat" and not allow_pat:
        raise AppError("auth.token_scope", 403)
    if identity is None:
        return
    ctx.user = identity.user
    ctx.auth = identity.auth
    ctx.actor = "mcp" if identity.auth.kind == "pat" else "user"
    ctx.locale = pick_locale(request.headers.get("accept-language"), identity.user.locale)


async def _build_ctx(
    request: Request,
    response: Response,
    db: Session,
    *,
    required: bool,
    allow_pat: bool,
    authenticate: bool = True,
) -> Ctx:
    ctx = _anonymous_ctx(request, db)
    if authenticate:
        await ctx.run(
            lambda c: _sign_in(c, request, response, required=required, allow_pat=allow_pat)
        )
    return ctx


async def get_ctx(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    _cookie: SessionCookie,
    _token: AccessToken,
) -> Ctx:
    """Login required. Personal access tokens are rejected: they may only call capabilities."""
    return await _build_ctx(request, response, db, required=True, allow_pat=False)


async def get_optional_ctx(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    _cookie: SessionCookie,
    _token: AccessToken,
) -> Ctx:
    return await _build_ctx(request, response, db, required=False, allow_pat=False)


async def get_anonymous_ctx(
    request: Request, response: Response, db: Annotated[Session, Depends(get_session)]
) -> Ctx:
    """No authentication attempted (login endpoints: a stale cookie must not interfere)."""
    return await _build_ctx(
        request, response, db, required=False, allow_pat=False, authenticate=False
    )


@dataclass(frozen=True)
class CapabilityRequest:
    """A capability route's request before it is authenticated: `ctx` has no user yet, and
    `sign_in(sync_ctx)` (synchronous, in a database thread) authenticates it. Capability routes
    sign in at the start of their first database call rather than in a call of their own, which
    saves a thread round trip per request (`Registry.invoke_http`); nothing of the capability
    runs before it."""

    ctx: Ctx
    sign_in: Callable[[SyncCtx], None]


def _capability_request(request: Request, response: Response, db: Session) -> CapabilityRequest:
    def sign_in(ctx: SyncCtx) -> None:
        # Personal access tokens are accepted here only: `Registry.invoke` then allows them
        # just for capabilities exposed to MCP.
        _sign_in(ctx, request, response, required=False, allow_pat=True)

    return CapabilityRequest(_anonymous_ctx(request, db), sign_in)


async def get_capability_request(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    _cookie: SessionCookie,
    _token: AccessToken,
    _pat: PersonalAccessToken,
) -> CapabilityRequest:
    """Used by generated capability routes exposed to MCP: they accept personal access
    tokens."""
    return _capability_request(request, response, db)


async def get_http_capability_request(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_session)],
    _cookie: SessionCookie,
    _token: AccessToken,
) -> CapabilityRequest:
    """`get_capability_request` for capabilities not exposed to MCP. Same behaviour; the schema
    just does not offer personal access tokens, which `Registry.invoke` would refuse."""
    return _capability_request(request, response, db)


@asynccontextmanager
async def system_ctx(state: State, user_id: str | None = None) -> AsyncGenerator[Ctx]:
    """A `Ctx` with its own session for work outside a request (jobs, event subscribers,
    periodic tasks). The caller commits; `user` is loaded when `user_id` is given."""
    factory: sessionmaker[Session] = state.session_factory
    db = factory()
    try:
        user = None
        if user_id is not None:
            user = await session_thread(state, db, _load_user, db, user_id)
        yield Ctx(
            db=db,
            user=user,
            locale=pick_locale(None, user.locale if user else None),
            now=state.now(),
            scope=None,
            actor="system",
            request_id=str(uuid.uuid7()),
            state=state,
        )
    finally:
        await close_session(state, db)


def _load_user(db: Session, user_id: str) -> AuthUser | None:
    from semestra.modules.auth.models import AuthUser

    user = db.get(AuthUser, user_id)
    end_read(db)
    return user


def system_sync_ctx(state: State, db: Session, user_id: str | None = None) -> SyncCtx:
    """`system_ctx` for synchronous code that has a session of its own (bookkeeping written
    outside any request): a system ctx on `db`, in the caller's database thread."""
    user = None
    if user_id is not None:
        from semestra.modules.auth.models import AuthUser

        user = db.get(AuthUser, user_id)
    return SyncCtx(
        db=db,
        user=user,
        locale=pick_locale(None, user.locale if user else None),
        now=state.now(),
        scope=None,
        actor="system",
        request_id=str(uuid.uuid7()),
        state=state,
    )


async def run_as_system[*A](
    state: State,
    user_id: str | None,
    fn: Callable[[Ctx, *A], Awaitable[None]] | Callable[[SyncCtx, *A], None],
    *args: *A,
) -> None:
    """Runs `fn(ctx, *args)` in a system ctx, commits, then runs its after-commit callbacks.
    `fn` may be synchronous: then it and the commit run in one database thread."""
    async with system_ctx(state, user_id) as ctx:
        if is_async(fn):
            await cast(Callable[[Ctx, *A], Awaitable[None]], fn)(ctx, *args)
            await ctx.commit()
        else:
            await ctx.run(_and_commit, fn, *args)
    await run_after_commit(ctx)


def _and_commit(ctx: SyncCtx, fn: Callable[..., Any], *args: Any) -> None:
    result = fn(ctx, *args)
    refuse_awaitable(fn, result)
    ctx.db.commit()
