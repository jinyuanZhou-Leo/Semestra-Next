"""Migration 0082: tasks left in a term their course no longer runs in move to its terms."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_migration_moves_tasks_into_their_course_terms(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0081")
    db = sqlite3.connect(path)  # foreign keys are off: no user, Program or course rows needed
    for term_id, start, end in (
        ("fall", "2025-09-04", "2025-12-20"),
        ("winter", "2026-01-06", "2026-04-30"),
    ):
        db.execute(
            "INSERT INTO academics_terms (id, program_id, name, start_date, end_date, breaks,"
            " count_break_weeks, user_id, created_at, updated_at)"
            " VALUES (?, 'p', ?, ?, ?, '[]', 0, 'u', '2026-01-01', '2026-01-01')",
            (term_id, term_id, start, end),
        )
    for course_id, term_id in (("winter-course", "winter"), ("year", "fall"), ("year", "winter")):
        db.execute(
            "INSERT INTO academics_course_terms (course_id, term_id, user_id) VALUES (?, ?, 'u')",
            (course_id, term_id),
        )
    tasks = [
        ("stale", "winter-course", "fall", None),  # the course moved to the winter
        ("none", "winter-course", None, None),
        ("by-date", "year", None, "2025-10-01"),
        ("kept", "year", "winter", "2025-10-01"),  # in one of its course's terms: kept
        ("plain", None, "fall", None),
    ]
    for task_id, course_id, term_id, due in tasks:
        db.execute(
            "INSERT INTO tasks_items (id, program_id, course_id, term_id, due_date, title, notes,"
            " priority, flagged, position, user_id, created_at, updated_at)"
            " VALUES (?, 'p', ?, ?, ?, 't', '', 'none', 0, 1, 'u', '2026-01-01', '2026-01-01')",
            (task_id, course_id, term_id, due),
        )
    db.commit()
    db.close()
    command.upgrade(cfg, "head")
    db = sqlite3.connect(path)
    got = dict(db.execute("SELECT id, term_id FROM tasks_items").fetchall())
    db.close()
    assert got == {
        "stale": "winter",
        "none": "winter",
        "by-date": "fall",
        "kept": "winter",
        "plain": "fall",
    }
