"""pytest fixtures shared by every module's tests (loaded with `-p semestra.testing`).

* `client` — httpx client bound to a fresh app and a fresh migrated SQLite file.
* `make_user`, `login_as`, `bearer_for` — M01's helpers (M00 §3.13).
* `mailer` / `google` — fakes for outgoing email and Google ID token verification.
* `clock` — move time forward to test expiry and rate-limit windows.
* `run_jobs` — run every due background job now (no worker runs in tests).
* `collect_events(app, user_id)` — the SSE messages a user would have received.

SQL run on the event loop fails the test: database code runs in a thread (`Ctx.run`, M00 §3.4).
A test sets up or checks rows itself with `direct_session(app)`, the one exception. So does
waiting on the network while a ctx up the call stack holds a database connection
(`network_wait`).

`--shard K/N` runs the K-th of N parts of the collected tests (CI spreads them over N jobs).
"""

import asyncio
import re
import shutil
import sqlite3
import sys
import traceback
import zlib
from collections.abc import AsyncIterator, Awaitable, Callable, Generator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic import command
from alembic.config import Config
from argon2 import PasswordHasher
from fastapi import FastAPI
from fastapi import routing as fastapi_routing
from httpx import ASGITransport, AsyncClient
from sqlalchemy import Engine, Pool, event
from sqlalchemy.orm import Session
from starlette.datastructures import State
from starlette.types import ASGIApp, Receive, Scope, Send

from semestra.core.config import Settings
from semestra.core.context import db_thread
from semestra.core.events import EventBus, drain, events
from semestra.main import create_app
from semestra.modules.auth import crypto, service
from semestra.modules.auth.google import GoogleClaims
from semestra.modules.auth.identity import CSRF_COOKIE, SESSION_COOKIE
from semestra.modules.auth.mailer import MemoryMailer
from semestra.modules.auth.models import AuthUser
from semestra.modules.schedule.calendar import CALENDAR_CHANGED, UNCHANGED

# An undeclared event fails the test that publishes it (outside tests it is only logged).
events.strict = True

API_DIR = Path(__file__).resolve().parents[2]
TEST_ORIGIN = "https://test"


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 1, 15, 12, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs: float) -> None:
        self.now += timedelta(**kwargs)


class FakeGoogle:
    """Maps ID token strings to claims; unknown tokens are rejected like a bad signature."""

    def __init__(self) -> None:
        self.tokens: dict[str, GoogleClaims] = {}

    def add(
        self,
        token: str,
        *,
        subject: str,
        email: str,
        name: str | None = "G User",
        issued_at: datetime | None = None,
    ) -> str:
        self.tokens[token] = GoogleClaims(
            subject, email.lower(), name, "https://img/g.png", issued_at
        )
        return token

    async def verify(self, id_token: str) -> GoogleClaims:
        from semestra.core.errors import AppError

        if id_token not in self.tokens:
            raise AppError("auth.google_invalid_token", 401)
        return self.tokens[id_token]


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--shard",
        default="1/1",
        help="K/N: run only the K-th of N parts of the tests (CI runs the parts in parallel jobs)",
    )


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Keeps the tests of this `--shard`. A test's part comes from a hash of its id, so every
    xdist worker and every job agrees on it without sharing anything; with thousands of tests the
    parts come out about the same size, and a parametrized matrix is spread over all of them."""
    k, _, n = str(config.getoption("shard")).partition("/")
    shard, shards = int(k), int(n)
    if not 1 <= shard <= shards:
        raise pytest.UsageError(f"--shard {k}/{n}: K must be between 1 and N")
    if shards == 1:
        return
    mine = [zlib.crc32(i.nodeid.encode()) % shards == shard - 1 for i in items]
    config.hook.pytest_deselected(items=[i for i, m in zip(items, mine, strict=True) if not m])
    items[:] = [i for i, m in zip(items, mine, strict=True) if m]


# Production argon2 settings cost ~0.1 s per hash; tests hash and verify hundreds of passwords.
_FAST_HASHER = PasswordHasher(time_cost=1, memory_cost=1024, parallelism=1)


@pytest.fixture(autouse=True)
def fast_password_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(crypto, "_hasher", _FAST_HASHER)
    monkeypatch.setattr(crypto, "_DUMMY_HASH", _FAST_HASHER.hash("semestra-timing-equalizer"))


@pytest.fixture(scope="session", autouse=True)
def reuse_route_handlers() -> Generator[None]:
    """FastAPI builds every included route's dependant, fields and handler again for each new
    app (~3 ms a route, most of a test's time). Tests build one app per test from the same
    routers, so build each once per worker. The handler keeps the first app as its
    `dependency_overrides` provider: tests here don't override dependencies."""
    context_cls = getattr(fastapi_routing, "_EffectiveRouteContext", None)
    if context_cls is None:  # FastAPI changed its internals: just run slower
        yield
        return
    build = context_cls.from_api_route
    built: dict[tuple[int, int, str], tuple[object, object, object]] = {}

    def from_api_route(*, original_route: Any, include_context: Any) -> Any:
        key = (id(original_route), id(include_context.included_router), include_context.prefix)
        if (hit := built.get(key)) is None:
            context = build(original_route=original_route, include_context=include_context)
            # Keeping the route and router alive keeps their ids from being reused.
            hit = built[key] = (original_route, include_context.included_router, context)
        return hit[2]

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(context_cls, "from_api_route", from_api_route)
        yield


_on_the_loop: list[str] = []
# Set while a test's own `direct_session` block runs (it awaits nothing inside, so no code under
# test runs meanwhile).
_direct: ContextVar[bool] = ContextVar("semestra_test_direct_session", default=False)


def _refuse_sql_on_the_event_loop(*args: Any) -> None:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return  # a database thread (or a test's own synchronous code)
    if _direct.get():
        return
    statement = str(args[2])[:200]
    _on_the_loop.append(statement)
    raise AssertionError(f"SQL on the event loop (enter it with ctx.run): {statement}")


@pytest.fixture(scope="session", autouse=True)
def no_sql_on_the_event_loop() -> Generator[None]:
    """Every engine refuses SQL on the event loop thread, where it would block every request."""
    event.listen(Engine, "before_cursor_execute", _refuse_sql_on_the_event_loop)
    yield
    event.remove(Engine, "before_cursor_execute", _refuse_sql_on_the_event_loop)


@pytest.fixture(autouse=True)
def sql_stayed_off_the_event_loop() -> Generator[None]:
    """Fails the test even when the code under test caught the error (a worker logs and goes
    on)."""
    _on_the_loop.clear()
    yield
    assert not _on_the_loop, f"SQL ran on the event loop: {_on_the_loop}"


# Transactions that wrote a table the calendar reads (a counted one, `core/changes.py`) and
# committed without `calendar.changed`, where no later `schedule.calendar.unchanged` named the
# table: reminders would not be planned again and open calendars not refreshed (M04 §4). Each
# with what wrote what.
_unannounced: list[str] = []
# Per database connection: {table: (where it was last written, how many `unchanged` calls the
# session had made by then)}, and one copy per open savepoint.
_WRITES = "semestra_test_calendar_writes"
# Per database connection: the session whose transaction uses it.
_SESSION = "semestra_test_session"
_SAVEPOINTS = "semestra_test_calendar_savepoints"
_PUBLISHED = "semestra_test_published"
_WRITE_TABLE = re.compile(
    r'^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(\w+)', re.IGNORECASE
)
_counted: set[str] = set()


def _writer() -> str:
    """Where a write came from: the innermost frame of the app's own code."""
    for frame in reversed(traceback.extract_stack()):
        name = frame.filename.replace("\\", "/")
        if "/semestra/" in name and "/tests/" not in name and not name.endswith("testing.py"):
            return f"{name.split('/semestra/')[-1]}:{frame.lineno} {frame.name}"
    return ""


def _note_calendar_write(conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
    found = _WRITE_TABLE.match(statement)
    if found is None or found.group(1) not in _counted:
        return
    writer = _writer()
    if not writer:  # the test's own set-up
        return
    session = conn.info.get(_SESSION)
    vouched = len(session.info.get(UNCHANGED, ())) if session is not None else 0
    # The latest write is the one a later `unchanged` has to name.
    conn.info.setdefault(_WRITES, {})[found.group(1)] = (writer, vouched)


def _session_began(session: Session, _transaction: Any, connection: Any) -> None:
    connection.info[_SESSION] = session


def _forget_calendar_writes(conn: Any, *_: Any) -> None:
    conn.info.pop(_WRITES, None)
    conn.info.pop(_SAVEPOINTS, None)


def _savepoint(conn: Any, *_: Any) -> None:
    conn.info.setdefault(_SAVEPOINTS, []).append(dict(conn.info.get(_WRITES, {})))


def _rollback_savepoint(conn: Any, *_: Any) -> None:
    saved = conn.info.get(_SAVEPOINTS)
    if saved:
        conn.info[_WRITES] = saved.pop()


def _release_savepoint(conn: Any, *_: Any) -> None:
    saved = conn.info.get(_SAVEPOINTS)
    if saved:
        saved.pop()


def _checkin(_dbapi: Any, record: Any) -> None:
    """Back in the pool: the pool's own reset rolled back what was not committed."""
    record.info.pop(_WRITES, None)
    record.info.pop(_SAVEPOINTS, None)
    record.info.pop(_SESSION, None)


def _check_calendar_announced(session: Session) -> None:
    if session.in_nested_transaction():
        return  # a savepoint ends (`begin_nested`): its transaction goes on
    transaction = session.get_transaction()
    published = session.info.pop(_PUBLISHED, set())
    unchanged: list[frozenset[str]] = session.info.pop(UNCHANGED, [])
    if transaction is None:
        return
    written: dict[str, tuple[str, int]] = {}
    for conn, *_ in transaction._connections.values():  # pyright: ignore[reportPrivateUsage]
        # Taken here, not at the connection's commit: a savepoint begun outside a transaction
        # is SQLite's whole transaction, ended by its release (no commit event).
        written |= conn.info.pop(_WRITES, {})
        conn.info.pop(_SAVEPOINTS, None)
    if CALENDAR_CHANGED in published:
        return  # for the Program: it covers every write of the transaction
    missed = {
        table: writer
        for table, (writer, vouched) in written.items()
        if not any(table in names for names in unchanged[vouched:])
    }
    if missed:
        _unannounced.append("; ".join(f"{t} ({w})" for t, w in sorted(missed.items())))


def _transaction_ended(session: Session, transaction: Any) -> None:
    if transaction.parent is None:
        session.info.pop(_PUBLISHED, None)
        session.info.pop(UNCHANGED, None)


_LISTENERS: list[tuple[Any, str, Callable[..., None]]] = [
    (Engine, "after_cursor_execute", _note_calendar_write),
    (Engine, "commit", _forget_calendar_writes),
    (Engine, "rollback", _forget_calendar_writes),
    (Engine, "savepoint", _savepoint),
    (Engine, "rollback_savepoint", _rollback_savepoint),
    (Engine, "release_savepoint", _release_savepoint),
    (Pool, "checkin", _checkin),
    (Session, "after_begin", _session_began),
    (Session, "before_commit", _check_calendar_announced),
    (Session, "after_transaction_end", _transaction_ended),
]


@pytest.fixture(scope="session", autouse=True)
def calendar_writes_announced(migrated_template: Path) -> Generator[None]:
    """Every transaction that writes a table the calendar reads publishes `calendar.changed`,
    or names each such table it wrote in a later `schedule.calendar.unchanged`."""
    with sqlite3.connect(migrated_template) as conn:
        _counted.update(
            row[0]
            for row in conn.execute(
                "SELECT tbl_name FROM sqlite_master WHERE type = 'trigger'"
                " AND name LIKE '%_count_insert'"
            )
        )
    publish = EventBus.publish

    def recorded(self: EventBus, ctx: Any, event_type: str, *args: Any, **kw: Any) -> None:
        ctx.db.info.setdefault(_PUBLISHED, set()).add(event_type)
        publish(self, ctx, event_type, *args, **kw)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(EventBus, "publish", recorded)
        for target, name, fn in _LISTENERS:
            event.listen(target, name, fn)
        yield
        for target, name, fn in _LISTENERS:
            event.remove(target, name, fn)


@pytest.fixture(autouse=True)
def calendar_changes_announced() -> Generator[None]:
    _unannounced.clear()
    yield
    assert not _unannounced, (
        "calendar tables written without calendar.changed (publish it, or call"
        " schedule.calendar.unchanged(ctx, <table>) after writes that changed no occurrence):"
        f" {_unannounced}"
    )


_held_across_network: list[str] = []


def _holds_connection(value: object) -> bool:
    session = value if isinstance(value, Session) else getattr(value, "db", None)
    if not isinstance(session, Session):
        return False
    transaction = session.get_transaction()
    # A transaction can begin without a connection (an `add` before any statement); only one
    # that ran a statement holds a pooled connection, and the write lock once it wrote.
    return transaction is not None and bool(transaction._connections)  # pyright: ignore[reportPrivateUsage]


def network_wait(what: str) -> None:
    """Fails the test when the code that calls this, on the event loop, has a ctx (or session)
    up its call stack that holds a database connection: it is about to wait on the network
    with a connection checked out, and with the write lock if it wrote. Read → network →
    write instead (M00 §3.4). Every outgoing httpx request checks this; test doubles that
    stand in for the network (a fake provider, a fake model) call it too.

    Only the frames of the waiting coroutine chain count: other tasks may hold connections
    meanwhile, between their own statements."""
    frame = sys._getframe(1)  # pyright: ignore[reportPrivateUsage]
    while frame is not None:
        for name, value in frame.f_locals.items():
            if _holds_connection(value):
                code = frame.f_code
                _held_across_network.append(
                    f"{what}: {code.co_qualname} ({code.co_filename}:{frame.f_lineno}) "
                    f"holds a connection in `{name}`"
                )
                return
        frame = frame.f_back


@pytest.fixture(scope="session", autouse=True)
def no_connection_across_requests() -> Generator[None]:
    """Every outgoing httpx request (providers, models, push services, OAuth) is a network
    wait: `network_wait` checks it."""
    send = httpx.AsyncClient.send

    async def checked_send(self: httpx.AsyncClient, request: httpx.Request, **kwargs: Any) -> Any:
        network_wait(f"{request.method} {request.url}")
        return await send(self, request, **kwargs)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(httpx.AsyncClient, "send", checked_send)
        yield


@pytest.fixture(autouse=True)
def no_connection_held_across_network() -> Generator[None]:
    """`network_wait` only records, so the code under test runs on unchanged; what it recorded
    fails the test here."""
    _held_across_network.clear()
    yield
    held, _held_across_network[:] = list(_held_across_network), []
    assert not held, "Waited on the network holding a database connection:\n" + "\n".join(held)


@contextmanager
def direct_session(app: FastAPI | State) -> Generator[Session]:
    """A session of its own for a test to set up or check rows directly, on the event loop
    (blocking it, which a test may do): `with direct_session(app) as db: db.get(...)`, awaiting
    nothing inside. The test commits what it writes. Code under test never runs SQL on the
    loop."""
    state: State = app.state if isinstance(app, FastAPI) else app
    session: Session = state.session_factory()
    token = _direct.set(True)
    try:
        with session:
            yield session
    finally:
        _direct.reset(token)


@pytest.fixture(scope="session")
def migrated_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """One database with every migration applied; each test gets a copy (M00 §3.13)."""
    path = tmp_path_factory.mktemp("template") / "template.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "head")
    return path


@pytest.fixture
def settings(tmp_path: Path, migrated_template: Path) -> Settings:
    db_path = tmp_path / "test.db"
    shutil.copyfile(migrated_template, db_path)
    return Settings(
        env="test",
        data_dir=tmp_path,
        database_url=f"sqlite:///{db_path}",
        cors_origins=["http://localhost:5173"],
        public_api_origin=TEST_ORIGIN,
        public_web_origin="https://web.test",
        google_client_id="test-client-id",
        storage_local_root=tmp_path / "storage",
        jobs_autostart=False,  # tests run the queue with `run_jobs()`
        ai_warm_up=False,
        # A developer .env may turn this on for manual checks; tests opt in per case.
        lms_canvas_sign_in=False,
    )


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def mailer() -> MemoryMailer:
    return MemoryMailer()


@pytest.fixture
def google() -> FakeGoogle:
    return FakeGoogle()


class _DrainEvents:
    """Event subscribers run in the background (`core.events`); tests read their effects right
    after a request, so each request here returns only once they are done."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        await self.app(scope, receive, send)
        if scope["type"] == "http":
            await drain(scope["app"].state)


@pytest.fixture
def app(settings: Settings, clock: Clock, mailer: MemoryMailer, google: FakeGoogle) -> FastAPI:
    app = create_app(settings)
    app.add_middleware(_DrainEvents)
    app.state.now = clock
    app.state.auth_runtime.mailer = mailer
    app.state.auth_runtime.google = google
    return app


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app), base_url=TEST_ORIGIN) as c,
    ):
        yield c


@pytest.fixture
def run_jobs(app: FastAPI) -> Callable[[], Awaitable[None]]:
    async def _run() -> None:
        # Jobs publish events whose subscribers may enqueue more jobs.
        while True:
            await app.state.jobs.run_until_idle()
            if not getattr(app.state, "event_tasks", None):
                return
            await drain(app.state)

    return _run


@contextmanager
def collect_events(app: FastAPI, user_id: str) -> Generator[list[dict[str, Any]]]:
    """Messages pushed to `user_id` while the block runs; the list is filled when it exits."""
    messages: list[dict[str, Any]] = []
    with app.state.realtime.listen(user_id) as queue:
        try:
            yield messages
        finally:
            while not queue.empty():
                messages.append(queue.get_nowait()[1])


@dataclass
class UserHandle:
    id: str
    email: str
    password: str | None


MakeUser = Callable[..., Awaitable[UserHandle]]


@pytest.fixture
def make_user(app: FastAPI, clock: Clock, client: AsyncClient) -> MakeUser:
    """`await make_user(email="a@b.c", password="correct horse")` inserts a user directly."""
    del client  # ensures the app lifespan (and its session factory) is running

    async def _make(
        email: str = "student@example.com",
        password: str | None = None,
        display_name: str = "Test Student",
        locale: str | None = "en",
    ) -> UserHandle:
        user = AuthUser(
            email=email.lower(),
            email_verified_at=clock.now,
            display_name=display_name,
            password_hash=await crypto.hash_password(password) if password else None,
            locale=locale,
            created_at=clock.now,
            updated_at=clock.now,
        )

        def insert() -> None:
            with app.state.session_factory() as db:
                db.add(user)
                db.commit()

        await db_thread(app.state, insert)
        return UserHandle(user.id, email.lower(), password)

    return _make


@pytest.fixture
def login_as(app: FastAPI, clock: Clock) -> Callable[[AsyncClient, UserHandle], Awaitable[str]]:
    """Signs `client` in as the user with a browser session; returns the session id.

    Also sends the CSRF header by default, like the real frontend.
    """

    async def _login(client: AsyncClient, user: UserHandle) -> str:
        signed_in = await db_thread(
            app.state,
            _sign_in,
            app,
            clock,
            user,
            "web",
            service.RequestMeta(ip="127.0.0.1", user_agent="pytest"),
        )
        client.cookies.set(SESSION_COOKIE, signed_in.token)
        csrf = crypto.csrf_token_for(app.state.settings, signed_in.token)
        client.cookies.set(CSRF_COOKIE, csrf)
        client.headers["x-semestra-csrf"] = csrf
        return signed_in.session.id

    return _login


class _MinimalCtx:
    """Just enough of `Ctx` for `service.create_session`."""

    def __init__(self, db: object, app: FastAPI, clock: Clock) -> None:
        self.db = db
        self.settings = app.state.settings
        self.now = clock.now


def _sign_in(
    app: FastAPI, clock: Clock, user: UserHandle, kind: service.Client, meta: service.RequestMeta
) -> service.SignedIn:
    db: Session
    with app.state.session_factory() as db:
        row = db.get(AuthUser, user.id)
        assert row is not None
        signed_in = service.create_session(
            _MinimalCtx(db, app, clock),  # pyright: ignore[reportArgumentType]
            row,
            kind,
            meta,
        )
        db.commit()
        return signed_in


@pytest.fixture
def bearer_for(app: FastAPI, clock: Clock) -> Callable[[UserHandle], Awaitable[dict[str, str]]]:
    """Authorization header with a fresh JWT access token (native session)."""

    async def _bearer(user: UserHandle) -> dict[str, str]:
        signed_in = await db_thread(
            app.state,
            _sign_in,
            app,
            clock,
            user,
            "native",
            service.RequestMeta(ip=None, user_agent="pytest-native"),
        )
        token = crypto.issue_access_token(
            app.state.settings, user.id, signed_in.session.id, clock.now
        )
        return {"Authorization": f"Bearer {token}"}

    return _bearer


def last_code(mailer: MemoryMailer, to: str) -> str:
    """The 6-digit code in the newest email sent to `to`."""
    import re

    for msg in reversed(mailer.outbox):
        if msg.to == to.strip().lower():
            match = re.search(r"\b(\d{6})\b", msg.content.text)
            assert match, msg.content.text
            return match.group(1)
    raise AssertionError(f"no email sent to {to}")
