"""An upgrade may stop at any point (power cut, disk full, container killed). Whatever is on the
disk then, the next start must be able to go on from."""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.exc import OperationalError

from semestra.core.upgrade import alembic_config


def _version(conn: sqlite3.Connection) -> str | None:
    if conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'alembic_version'").fetchone():
        row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
        return row[0] if row else None
    return None


def test_a_migration_and_its_version_reach_the_disk_together(tmp_path: Path):
    """Around every statement of every migration, another connection sees what a crash would leave:
    a version's database must never change without the version changing too."""
    path = tmp_path / "test.db"
    with closing(sqlite3.connect(path, isolation_level=None)) as disk:
        disk.execute("PRAGMA journal_mode=WAL")  # as the server leaves it; reads never wait
        commits: dict[str | None, set[int]] = {}

        def look(*_: object) -> None:
            # `data_version` changes with each commit made by another connection.
            commit = disk.execute("PRAGMA data_version").fetchone()[0]
            commits.setdefault(_version(disk), set()).add(commit)

        # Before as well: the commit of the version before is not the first statement's.
        moments = ("before_cursor_execute", "after_cursor_execute")
        for moment in moments:
            event.listen(Engine, moment, look)
        try:
            command.upgrade(alembic_config(f"sqlite:///{path}"), "head")
        finally:
            for moment in moments:
                event.remove(Engine, moment, look)

    assert len(commits) > 100  # it did watch the migrations
    assert {version for version, seen in commits.items() if len(seen) > 1} == set()


@pytest.fixture
def stuck(tmp_path: Path) -> Path:
    """What an upgrade to 0123 that stopped halfway left before migrations were transactions."""
    path = tmp_path / "test.db"
    command.upgrade(alembic_config(f"sqlite:///{path}"), "0122")
    with closing(sqlite3.connect(path)) as conn:
        conn.execute("CREATE TABLE _alembic_tmp_auth_users (id VARCHAR NOT NULL)")
        conn.commit()
    return path


def test_an_upgrade_that_got_stuck_goes_on(stuck: Path):
    command.upgrade(alembic_config(f"sqlite:///{stuck}"), "head")

    with closing(sqlite3.connect(stuck)) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}
        assert "auth_users" in tables
        assert not {name for name in tables if name.startswith("_alembic_tmp_")}


def test_a_leftover_with_rows_is_not_deleted(stuck: Path):
    """Not one of ours, so it may be somebody's only copy."""
    with closing(sqlite3.connect(stuck)) as conn:
        conn.execute("INSERT INTO _alembic_tmp_auth_users VALUES ('u1')")
        conn.commit()

    with pytest.raises(OperationalError, match="already exists"):
        command.upgrade(alembic_config(f"sqlite:///{stuck}"), "head")

    with closing(sqlite3.connect(stuck)) as conn:
        assert conn.execute("SELECT id FROM _alembic_tmp_auth_users").fetchall() == [("u1",)]
        assert _version(conn) == "0122"
