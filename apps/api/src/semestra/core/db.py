import re
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import structlog
from sqlalchemy import DateTime, Engine, ForeignKey, String, create_engine, event
from sqlalchemy.engine import Dialect, make_url
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from sqlalchemy.sql.elements import TextClause
from sqlalchemy.types import TypeDecorator

from semestra.core.config import Settings, get_settings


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
    cursor.execute("PRAGMA busy_timeout=5000")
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
    through another connection. That write would wait for the lock its own task holds until
    `busy_timeout` and fail with "database is locked"; it fails at once instead (M00 §3.4).
    Write in the transaction that holds the lock, or commit it first."""


# Set in a database thread while it works for a task that holds the write lock elsewhere
# (`refuse_writes`); `refuse_self_wait` reads it before each statement.
_holding = threading.local()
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


def refuse_self_wait(
    _conn: Any, _cursor: Any, statement: str, _parameters: Any, context: Any, _many: bool
) -> None:
    """An engine's `before_cursor_execute` listener (`core/db.make_engine`): refuses a write
    made for a task that holds the write lock through another session (`WriteLockHeld`)."""
    if getattr(_holding, "task", False) and is_write(statement, context):
        raise WriteLockHeld(
            "this task holds the write lock through another session: write in that "
            f"transaction or commit it first ({statement.strip()[:80]})"
        )


def refuse_writes(on: bool) -> None:
    """In a database thread: whether the task it works for holds the write lock through
    another session, so that a write here is refused (`refuse_self_wait`). Set around each
    call by `core/context` from `DbThreads`."""
    _holding.task = on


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
    engine = create_engine(
        url,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_use_lifo=True,
        connect_args={"check_same_thread": False},
    )
    event.listen(engine, "connect", _set_sqlite_pragmas)
    event.listen(engine, "before_cursor_execute", refuse_self_wait)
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
