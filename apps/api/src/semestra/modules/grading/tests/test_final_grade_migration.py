"""Every course keeps a gradebook (migration 0097): a hand-entered grade of a course whose
gradebook was off becomes its final grade."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_a_hand_entered_grade_becomes_the_final_grade(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0096")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    for cid, basis, manual, enabled, override in (
        ("off", "percentage", 88.0, 0, None),
        ("on", "percentage", 70.0, 1, None),  # the gradebook won: its old entry is dropped
        ("pf", "pass_fail", 90.0, 0, None),
        ("kept", "percentage", None, 1, 93.0),
    ):
        db.execute(
            "INSERT INTO grading_course_results (course_id, basis, manual_percentage, "
            "final_override_percentage, forecast_model, gradebook_enabled, user_id, created_at, "
            "updated_at) VALUES (?, ?, ?, ?, 'auto', ?, 'u', '2026-01-01', '2026-01-01')",
            (cid, basis, manual, override, enabled),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "0097")
    db = sqlite3.connect(path)
    finals = dict(
        db.execute("SELECT course_id, final_override_percentage FROM grading_course_results")
    )
    assert finals == {"off": 88.0, "on": None, "pf": None, "kept": 93.0}
    columns = {r[1] for r in db.execute("PRAGMA table_info(grading_course_results)")}
    assert not columns & {"manual_percentage", "gradebook_enabled"}
    db.close()

    command.downgrade(cfg, "0096")
