import re
import sqlite3
import threading
import time
import uuid
import weakref
from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import structlog
from sqlalchemy import DateTime, Engine, ForeignKey, String, create_engine, event
from sqlalchemy.engine import Dialect, make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from sqlalchemy.sql.elements import TextClause
from sqlalchemy.types import TypeDecorator

from semestra.core.config import Settings, get_settings

_log = structlog.get_logger()


def new_id() -> str:
    """UUIDv7 as a string primary key."""
    return str(uuid.uuid7())


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Always stores UTC and always returns timezone-aware datetimes (SQLite drops tzinfo)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime is not allowed; use timezone-aware UTC")
        return value.astimezone(UTC)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class Base(DeclarativeBase):
    type_annotation_map = {datetime: UTCDateTime}  # noqa: RUF012


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class OwnedMixin:
    user_id: Mapped[str] = mapped_column(
        String, ForeignKey("auth_users.id", ondelete="CASCADE"), index=True
    )


def load_sqlite_vec(dbapi_connection: Any) -> None:
    """Makes `vec0` virtual tables available (M07 vector index). A platform without
    loadable-extension support just has no semantic search: M07 checks `vec_version()`."""
    try:
        import sqlite_vec  # pyright: ignore[reportMissingTypeStubs]

        dbapi_connection.enable_load_extension(True)
        try:
            dbapi_connection.load_extension(sqlite_vec.loadable_path())
        finally:
            dbapi_connection.enable_load_extension(False)
    except Exception:  # extension missing or loading disabled in this SQLite build
        structlog.get_logger().warning("sqlite_vec_unavailable")


def _set_sqlite_pragmas(dbapi_connection: Any, _record: Any) -> None:
    load_sqlite_vec(dbapi_connection)
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute(f"PRAGMA busy_timeout={int(LOCK_TIMEOUT_SECONDS * 1000)}")
    cursor.execute("PRAGMA synchronous=NORMAL")
    # Sorts and temporary indexes in memory; 32 MB of page cache per connection (default 2 MB).
    cursor.execute("PRAGMA temp_store=MEMORY")
    cursor.execute("PRAGMA cache_size=-32000")
    # After a large write the WAL shrinks back to 64 MB instead of staying at its peak size.
    cursor.execute("PRAGMA journal_size_limit=67108864")
    cursor.close()


def ensure_sqlite_dir(database_url: str) -> None:
    """SQLite will not create missing parent directories; do it before connecting."""
    url = make_url(database_url)
    if url.get_backend_name() == "sqlite" and url.database not in (None, "", ":memory:"):
        Path(url.database).parent.mkdir(parents=True, exist_ok=True)


# Threads that run database code at once (`Ctx.run`), not counting the calls of a session that
# has written, which never wait behind them (`core.context.DbThreads`). A session keeps its
# connection across awaits until it commits, so more sessions than threads can hold one: taking a
# connection must never wait inside a thread (threads waiting for a connection would hold every
# slot the sessions that have one need to finish). So the pool has no limit (`max_overflow=-1`).
DB_THREADS = 15
# Connections kept open between uses, the most recently used first (`pool_use_lifo`): each keeps
# its own page cache (`cache_size`, up to 32 MB) for as long as it stays open, so keeping one per
# thread held up to 480 MB on a large database. The few kept ones stay warm; the extra ones a
# burst opens (well under a millisecond each) are closed when they come back, freeing their cache.
POOL_SIZE = 4
MAX_OVERFLOW = -1


class WriteLockHeld(RuntimeError):
    """A task that holds SQLite's write lock (its session wrote and has not committed) wrote
    through another connection. That write would wait for the lock its own task holds; it fails
    at once instead (M00 §3.4). Write in the transaction that holds the lock, or commit it
    first."""


# How long one transaction may hold SQLite's write lock before the writers waiting behind it give
# up with "database is locked" (`WriteQueue`); also SQLite's own wait (`busy_timeout`), which
# only matters for another process (a backup) or the instant between a commit and the next take.
LOCK_TIMEOUT_SECONDS = 5.0
# How long one writer may wait in `WriteQueue` in all, however many holders went before it: a
# queue that long means the machine cannot keep up, and the request fails (`database is locked`)
# instead of holding its database thread, which reads need too.
QUEUE_WAIT_LIMIT_SECONDS = 6 * LOCK_TIMEOUT_SECONDS

# Set in a database thread for each call to the task it works for (`working_for`): a write is
# refused when that task already holds the write lock through another connection.
_working = threading.local()
# A raw SQL write: one that starts with a write, or a `WITH …` whose statement is one.
_TEXT_WRITE = re.compile(
    r"^\s*(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b"
    r"|^\s*WITH\b.*\b(?:INSERT|UPDATE|DELETE|REPLACE)\b",
    re.IGNORECASE | re.DOTALL,
)


def is_write(statement: str, context: Any) -> bool:
    """`statement` writes: Core and ORM statements say so themselves (`context`); raw SQL
    (`text()`, a driver-level statement) is read from its text, `WITH …` writes included."""
    if context is not None and (
        context.isinsert or context.isupdate or context.isdelete or context.isddl
    ):
        return True
    compiled = getattr(context, "compiled", None)
    if compiled is not None and not isinstance(compiled.statement, TextClause):
        return False
    return _TEXT_WRITE.match(statement) is not None


def working_for(task: object | None) -> None:
    """In a database thread: the task (an `asyncio.Task`) the coming call works for, or None
    after it. Set around each call by `core/context`, so that `WriteQueue` can tell a task
    waiting for its own lock."""
    _working.task = task


class WriteQueue:
    """SQLite's write lock, handed to this process's writers in the order they ask (M00 §3.4).

    SQLite has one writer at a time, and a writer that finds the lock taken does not queue: it
    sleeps and tries again (`busy_timeout`, up to 100 ms between tries), and gives up 5 s after
    it began. A writer that arrives later and tries at the right moment goes first. When the
    lock is busy (a slow machine, many writes) one writer can lose try after try and fail
    although no transaction held the lock for anywhere near 5 s (2026-12-18 load test: every
    failure came while the transaction holding the lock had held it for under 2 s).

    So before a connection's first write (`take`, from the engine's `before_cursor_execute`)
    it waits here, in order of arrival, and the lock is free when its turn comes. A wait never
    fails because one holder was slow unless that holder itself held the lock for
    `LOCK_TIMEOUT_SECONDS` (logged once, naming that transaction's first write), and no writer
    waits longer than `QUEUE_WAIT_LIMIT_SECONDS` in all (logged per writer): past that the
    machine cannot keep up, and the request fails rather than holding a database thread longer.
    The queue is as long as the writers waiting in database threads (`DB_THREADS`) at most. A
    task already holding the lock through another connection is refused at once
    (`WriteLockHeld`): it would wait for itself.

    The turn ends when the connection's transaction does (`release`: commit, rollback, close;
    `_Connection`), or after its write when it began none (a statement that failed before it
    began one, a schema change outside a transaction). Another process (a backup) still meets
    SQLite's own wait."""

    def __init__(
        self, timeout: float = LOCK_TIMEOUT_SECONDS, max_wait: float = QUEUE_WAIT_LIMIT_SECONDS
    ) -> None:
        self.timeout = timeout
        self.max_wait = max_wait
        # The clock holds are measured with; replaced in tests.
        self.clock: Callable[[], float] = time.monotonic
        self._changed = threading.Condition()
        self._holder: weakref.ref[Any] | None = None
        self._holder_task: object | None = None
        self._since = 0.0
        self._first = ""
        # Whether the log already named this holder (once per holding transaction, not per waiter).
        self._reported = False
        self._waiting: deque[object] = deque()

    def holder(self) -> Any:
        """The connection whose transaction holds the lock, if any."""
        return self._holder() if self._holder is not None else None

    @property
    def waiting(self) -> int:
        """How many writers wait for their turn."""
        with self._changed:
            return len(self._waiting)

    def take(self, connection: Any, statement: str) -> None:
        """Waits until `connection` holds the lock (nothing to do when it does already)."""
        if self.holder() is connection:  # only `connection` itself ends its turn
            return
        task = getattr(_working, "task", None)
        with self._changed:
            if task is not None and self.holder() is not None and self._holder_task is task:
                raise WriteLockHeld(
                    "this task holds the write lock through another connection: write in that "
                    f"transaction or commit it first ({statement.strip()[:80]})"
                )
            turn = object()
            self._waiting.append(turn)
            started = self.clock()
            try:
                while True:
                    waited = self.clock() - started
                    if waited >= self.max_wait:
                        _log.warning(
                            "db_write_queue_wait_too_long",
                            waited_seconds=round(waited, 1),
                            ahead=self._waiting.index(turn),
                            write=statement.strip()[:120],
                        )
                        raise sqlite3.OperationalError("database is locked")
                    if self.holder() is None:
                        if self._waiting[0] is turn:
                            break
                        # The writer ahead takes it now; it wakes everyone when it does.
                        self._changed.wait(self.max_wait - waited)
                        continue
                    held = self.clock() - self._since
                    if held >= self.timeout:
                        if not self._reported:
                            self._reported = True
                            _log.warning(
                                "db_write_lock_held_too_long",
                                held_seconds=round(held, 1),
                                first_write=self._first,
                            )
                        raise sqlite3.OperationalError("database is locked")
                    self._changed.wait(min(self.timeout - held, self.max_wait - waited))
            except BaseException:
                self._waiting.remove(turn)
                self._changed.notify_all()
                raise
            self._waiting.popleft()
            self._holder = weakref.ref(connection)
            self._holder_task = task
            self._since = self.clock()
            self._first = statement.strip()[:120]
            self._reported = False
            # Those waiting with no time limit (the lock was free) measure this holder now.
            self._changed.notify_all()

    def release(self, connection: Any) -> None:
        """Ends `connection`'s turn when it holds the lock."""
        with self._changed:
            if self.holder() is connection:
                self._holder = None
                self._holder_task = None
                self._changed.notify_all()

    def wake(self) -> None:
        """Waiters look at the clock again (a test moved it)."""
        with self._changed:
            self._changed.notify_all()


_queues: weakref.WeakKeyDictionary[Engine, WriteQueue] = weakref.WeakKeyDictionary()


def write_queue(engine: Engine) -> WriteQueue:
    """The engine's `WriteQueue` (a SQLite engine made by `make_engine`)."""
    return _queues[engine]


def _connection_class(queue: WriteQueue) -> type[sqlite3.Connection]:
    class _Connection(sqlite3.Connection):
        """A pysqlite connection that gives its turn back (`WriteQueue.release`) when its
        transaction ends, after the database has ended it: commit, rollback (the pool's reset
        too) and close all come through here."""

        def commit(self) -> None:
            try:
                super().commit()
            finally:
                if not self.in_transaction:
                    queue.release(self)

        def rollback(self) -> None:
            try:
                super().rollback()
            finally:
                if not self.in_transaction:
                    queue.release(self)

        def close(self) -> None:
            try:
                super().close()
            finally:
                queue.release(self)

    return _Connection


def _queue_writes(engine: Engine, queue: WriteQueue) -> None:
    def take(
        conn: Any, _cursor: Any, statement: str, _parameters: Any, context: Any, _many: bool
    ) -> None:
        if is_write(statement, context):
            queue.take(conn.connection.dbapi_connection, statement)

    def after(
        conn: Any, _cursor: Any, _statement: str, _parameters: Any, _context: Any, _many: bool
    ) -> None:
        dbapi = conn.connection.dbapi_connection
        # Wrote outside a transaction (or its first write began none): it holds no lock now.
        if queue.holder() is dbapi and not dbapi.in_transaction:
            queue.release(dbapi)

    def failed(context: Any) -> None:
        dbapi = getattr(context.connection, "connection", None)
        dbapi = getattr(dbapi, "dbapi_connection", None)
        if dbapi is not None and queue.holder() is dbapi and not dbapi.in_transaction:
            queue.release(dbapi)

    event.listen(engine, "before_cursor_execute", take)
    event.listen(engine, "after_cursor_execute", after)
    event.listen(engine, "handle_error", failed)


# The same refusal in Postgres (`unique_violation`), whose driver says it with an SQLSTATE.
_UNIQUE_VIOLATION = "23505"


def is_duplicate(exc: BaseException) -> bool:
    """`exc` is the database refusing a row because its unique key (or primary key) is taken.
    The code that wrote it looked first, so someone else wrote theirs in between."""
    if not isinstance(exc, IntegrityError):
        return False
    if getattr(exc.orig, "sqlstate", None) == _UNIQUE_VIOLATION:
        return True
    return getattr(exc.orig, "sqlite_errorcode", None) in (
        sqlite3.SQLITE_CONSTRAINT_UNIQUE,
        sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY,
    )


def make_engine(settings: Settings | None = None) -> Engine:
    """The synchronous engine (M00 §3.4). pysqlite keeps its default transaction handling: a
    transaction begins before the first write, so code that only reads holds no snapshot and
    no lock. Connections move between the worker threads `Ctx.run` uses, one at a time."""
    settings = settings or get_settings()
    ensure_sqlite_dir(settings.database_url)
    url = make_url(settings.database_url)
    if url.get_backend_name() != "sqlite":
        return create_engine(
            url, pool_size=POOL_SIZE, max_overflow=MAX_OVERFLOW, pool_use_lifo=True
        )
    queue = WriteQueue()
    engine = create_engine(
        url,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_use_lifo=True,
        connect_args={"check_same_thread": False, "factory": _connection_class(queue)},
    )
    event.listen(engine, "connect", _set_sqlite_pragmas)
    _queue_writes(engine, queue)
    _queues[engine] = queue
    return engine


def make_sessionmaker(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


def import_all_models() -> None:
    """Import every `models` module under `semestra.modules` (and the core job and change-count
    tables) so `Base.metadata` holds all tables: Alembic autogenerate, `alembic check` and
    metadata tests rely on it. Module templates are skipped."""
    import importlib
    import pkgutil

    import semestra.modules

    importlib.import_module("semestra.core.jobs")
    importlib.import_module("semestra.core.changes")
    for info in pkgutil.walk_packages(semestra.modules.__path__, "semestra.modules."):
        if info.name.endswith(".models") and "._template" not in info.name:
            importlib.import_module(info.name)
