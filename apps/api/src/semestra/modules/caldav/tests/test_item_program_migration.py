"""Migration 0127: what a device calls a to-do belongs to the to-do's Program."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_items_get_their_tasks_program_and_go_back(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0125")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    for task, program in (("t1", "p1"), ("t2", "p2")):
        db.execute(
            "INSERT INTO tasks_items (id, program_id, title, notes, priority, flagged, position, "
            "user_id, created_at, updated_at) VALUES (?, ?, 'T', '', 'none', 0, 0, 'u', "
            "'2026-01-01', '2026-01-01')",
            (task, program),
        )
    db.execute(
        "INSERT INTO caldav_items (task_id, uid, name, ical, user_id) "
        "VALUES ('t1', 'X', 'X.ics', '', 'u'), ('gone', 'Y', 'Y.ics', '', 'u')"
    )
    db.commit()
    db.close()

    command.upgrade(cfg, "0127")
    db = sqlite3.connect(path)
    db.execute(
        "INSERT INTO caldav_items (task_id, program_id, uid, name, ical, user_id) "
        "VALUES ('t2', 'p2', 'X', 'X.ics', '', 'u')"
    )
    db.commit()
    rows = db.execute("SELECT task_id, program_id FROM caldav_items ORDER BY task_id").fetchall()
    assert rows == [("t1", "p1"), ("t2", "p2")]
    db.close()

    command.downgrade(cfg, "0125")
    db = sqlite3.connect(path)
    assert db.execute("SELECT task_id FROM caldav_items").fetchall() == [("t2",)]
