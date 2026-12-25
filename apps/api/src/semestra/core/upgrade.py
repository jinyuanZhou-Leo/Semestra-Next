"""Bringing a database to this version's schema when nobody is there to run `alembic` (the
desktop app, M19 §5): never touch data a newer version wrote, and copy the database first so an
upgrade that fails, or never gets to its end, leaves everything as it was."""

import contextlib
import json
import os
import sqlite3
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

from semestra.core.backup import snapshot

# Alembic is imported where it is needed: most starts of the app find the data up to date.
if TYPE_CHECKING:
    from alembic.config import Config

# `apps/api`: where the migrations are, in the repository and in a release.
API_ROOT = Path(__file__).resolve().parents[3]
KEEP_COPIES = 3


class DataTooNew(Exception):
    """The database was written by a newer version: this one would misread or damage it."""


def newest_revision() -> str:
    """The migration this version ends at, by the number its file begins with. Asking Alembic
    means loading every migration, on every start of the app."""
    files = (API_ROOT / "migrations" / "versions").glob("[0-9]*_*.py")
    return max(file.name.partition("_")[0] for file in files)


def alembic_config(database_url: str | None = None) -> Config:
    from alembic.config import Config

    attributes = {} if database_url is None else {"database_url": database_url}
    # Not from `alembic.ini`: it cannot be read in a folder with a `%` in its name.
    config = Config(attributes=attributes)
    config.set_main_option("path_separator", "os")
    config.set_main_option("script_location", str(API_ROOT / "migrations").replace("%", "%%"))
    return config


def _revisions(db: Path) -> set[str]:
    """The migrations `db` is at. Raises when it cannot be read (locked, say): that says nothing
    about what is in it."""
    with closing(sqlite3.connect(db)) as conn:
        named = "SELECT 1 FROM sqlite_master WHERE name = 'alembic_version'"
        if conn.execute(named).fetchone() is None:
            return set()
        return {row[0] for row in conn.execute("SELECT version_num FROM alembic_version")}


# --- the note of an upgrade that is not over ------------------------------------------------
#
# From before the first migration until the new version answers, a file beside the database says
# how to undo the upgrade. The process may end at any point in between (killed, a crash in C
# code, a power cut), so undoing is the first thing the next start does, whichever version it is.


def _note(db: Path) -> Path:
    return db.with_name("upgrading.json")


def _write_note(db: Path, copy: Path | None) -> None:
    """`copy`: what to put back; None for a database that did not exist before."""
    note = _note(db)
    partial = note.with_name(note.name + ".partial")
    with partial.open("w", encoding="utf-8") as file:
        # Relative: the folder may be moved before it is needed.
        json.dump({"copy": os.path.relpath(copy, db.parent) if copy else None}, file)
        file.flush()
        os.fsync(file.fileno())
    partial.replace(note)


def confirm(db: Path) -> None:
    """The upgraded version works: there is no way back from here."""
    note = _note(db)
    if not note.exists():
        return
    # Emptied first, and on the disk before anything is written to the database: a note that came
    # back after a power cut would undo what the user did since.
    with note.open("w") as file:
        os.fsync(file.fileno())
    with contextlib.suppress(OSError):  # empty it says nothing
        note.unlink()


def undo(db: Path) -> bool:
    """Undoes an upgrade that was never confirmed, if there is one; true when it put data back."""
    note = _note(db)
    try:
        text = note.read_text(encoding="utf-8")
    except FileNotFoundError:
        return False
    copy = json.loads(text)["copy"] if text else None
    if copy:
        _restore(db.parent / copy, db)
    elif text:
        # A new database nobody has used; half of one could not be continued from.
        for suffix in ("-wal", "-shm", "-journal", ""):
            db.with_name(db.name + suffix).unlink(missing_ok=True)
    note.unlink()
    return bool(copy)


def _restore(copy: Path, db: Path) -> None:
    """Puts the copy's content back through SQLite, page by page into the same file: replacing
    the file could pair it with a write-ahead log of the failed upgrade."""
    if not copy.is_file():  # opening it would make an empty one, and put that back
        raise FileNotFoundError(copy)
    with closing(sqlite3.connect(copy)) as source, closing(sqlite3.connect(db)) as target:
        source.backup(target)


def upgrade(db: Path, copies: Path, *, on_step: Callable[[str], None] = lambda _: None) -> None:
    """Upgrades `db` to the newest schema. Existing data is first copied into `copies` (the last
    `KEEP_COPIES` are kept). Whoever calls this says how it ended: `confirm` once the new version
    works, `undo` when it does not; without either, the next start undoes it.

    `on_step` hears `preparing` for a new database, `backing_up` and `upgrading` for an old one
    as they start, nothing when `db` is up to date."""
    undo(db)
    current = _revisions(db) if db.exists() else None
    if current == {newest_revision()}:
        return

    from alembic import command
    from alembic.script import ScriptDirectory

    config = alembic_config(f"sqlite:///{db.as_posix()}")
    if current is None:
        on_step("preparing")
        db.parent.mkdir(parents=True, exist_ok=True)
        _write_note(db, None)
        command.upgrade(config, "head")
        return
    known = {s.revision for s in ScriptDirectory.from_config(config).walk_revisions()}
    if current - known:
        raise DataTooNew
    on_step("backing_up")
    copies.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    copy = copies / f"semestra-{stamp}-{min(current, default='none')}.sqlite"
    snapshot(db, copy)
    for old in sorted(copies.glob("semestra-*.sqlite"))[:-KEEP_COPIES]:
        with contextlib.suppress(OSError):
            old.unlink()
    _write_note(db, copy)
    on_step("upgrading")
    command.upgrade(config, "head")
