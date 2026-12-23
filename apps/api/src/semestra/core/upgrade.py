"""Bringing a database to this version's schema when nobody is there to run `alembic` (the
desktop app, M19 §5): never touch data a newer version wrote, and copy the database first so a
migration that fails leaves everything as it was."""

import contextlib
import sqlite3
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from semestra.core.backup import snapshot

# `apps/api`: where the migrations are, in the repository and in a release.
API_ROOT = Path(__file__).resolve().parents[3]
KEEP_COPIES = 3


class DataTooNew(Exception):
    """The database was written by a newer version: this one would misread or damage it."""


def alembic_config(database_url: str | None = None) -> Config:
    attributes = {} if database_url is None else {"database_url": database_url}
    # Not from `alembic.ini`: it cannot be read in a folder with a `%` in its name.
    config = Config(attributes=attributes)
    config.set_main_option("path_separator", "os")
    config.set_main_option("script_location", str(API_ROOT / "migrations").replace("%", "%%"))
    return config


def _revisions(db: Path) -> set[str]:
    if not db.is_file():
        return set()
    with closing(sqlite3.connect(db)) as conn:
        try:
            return {row[0] for row in conn.execute("SELECT version_num FROM alembic_version")}
        except sqlite3.OperationalError:  # no such table: nothing was ever migrated
            return set()


def upgrade(
    db: Path, copies: Path, *, on_step: Callable[[str], None] = lambda _: None
) -> Path | None:
    """Upgrades `db` to the newest schema. Existing data is first copied into `copies` (the last
    `KEEP_COPIES` are kept) and put back if a migration fails; the failure is raised either way.
    `on_step` hears `preparing` for a new database, `backing_up` and `upgrading` for an old one
    as they start, nothing when `db` is up to date. Returns the copy, if it made one."""
    config = alembic_config(f"sqlite:///{db.as_posix()}")
    script = ScriptDirectory.from_config(config)
    current = _revisions(db)
    if current == set(script.get_heads()):
        return None
    if current - {s.revision for s in script.walk_revisions()}:
        raise DataTooNew
    if not current:
        on_step("preparing")
        db.parent.mkdir(parents=True, exist_ok=True)
        try:
            command.upgrade(config, "head")
        except BaseException:
            # Half a new database holds nothing yet and could not be continued from.
            for suffix in ("", "-wal", "-shm", "-journal"):
                db.with_name(db.name + suffix).unlink(missing_ok=True)
            raise
        return None
    on_step("backing_up")
    copies.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    copy = copies / f"semestra-{stamp}-{min(current)}.sqlite"
    snapshot(db, copy)
    on_step("upgrading")
    try:
        command.upgrade(config, "head")
    except BaseException:
        restore(copy, db)
        raise
    for old in sorted(copies.glob("semestra-*.sqlite"))[:-KEEP_COPIES]:
        with contextlib.suppress(OSError):
            old.unlink()
    return copy


def restore(copy: Path, db: Path) -> None:
    """Puts the copy's content back through SQLite, page by page into the same file: replacing
    the file could pair it with a write-ahead log of the failed upgrade."""
    with closing(sqlite3.connect(copy)) as source, closing(sqlite3.connect(db)) as target:
        source.backup(target)
