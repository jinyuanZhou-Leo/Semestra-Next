"""Upgrading to "archived means the user archived it" (migration 0121): the conversations a quiet
routine run archived by itself are unarchived; every other archive stays, unpinned."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_quiet_runs_conversations_are_unarchived_and_the_users_archives_kept(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0120")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    # quiet: archived by its quiet run; done: a run's, never archived; chat: the user archived
    # it; open: the user's, not archived; gone: a run's whose record is gone (archived then).
    # Pinned: the quiet one (unarchived, so stays pinned), "gone" (archived: unpinned) and
    # "open" (not archived: stays pinned).
    for session, archived, pinned in (
        ("quiet", "2026-12-01", 1),
        ("done", None, 0),
        ("chat", "2026-12-02", 0),
        ("open", None, 1),
        ("gone", "2026-12-03", 1),
    ):
        db.execute(
            "INSERT INTO agent_sessions (id, user_id, title, pinned, state, created_at, "
            "updated_at, archived_at) VALUES (?, 'u', 'x', ?, '{}', '2026-12-01', "
            "'2026-12-01', ?)",
            (session, pinned, archived),
        )
    for run, session, status in (
        ("r1", "quiet", "quiet"),
        ("r2", "done", "done"),
        ("r3", None, "missed"),
    ):
        db.execute(
            "INSERT INTO agent_routine_runs (id, routine_id, scheduled_for, manual, status, "
            "session_id, created_at, user_id) VALUES (?, 'routine', ?, 0, ?, ?, "
            "'2026-12-01', 'u')",
            (run, f"2026-12-0{run[1]}", status, session),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "head")
    db = sqlite3.connect(path)
    rows = db.execute("SELECT id, archived_at, pinned FROM agent_sessions ORDER BY id").fetchall()
    assert rows == [
        ("chat", "2026-12-02", 0),
        ("done", None, 0),
        ("gone", "2026-12-03", 0),
        ("open", None, 1),
        ("quiet", None, 1),
    ]
