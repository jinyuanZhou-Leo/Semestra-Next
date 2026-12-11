"""Migration 0114: a week start that followed the language becomes the account's own, as the
language gave it (M11 §2)."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.modules.lms.tests.test_materials_setting_level import _insert  # pyright: ignore[reportPrivateUsage]
from semestra.testing import API_DIR


def test_migration_stores_the_week_start_the_language_gave(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0112")
    db = sqlite3.connect(path)  # foreign keys are off: no user rows needed
    for user, locale, week_start in (
        ("u1", "zh-CN", 0),
        ("u2", "en", 0),
        ("u3", None, 0),  # the language followed the browser: feeds and reminders used Sunday
        ("u4", "zh-CN", 7),
    ):
        _insert(
            db,
            "settings_preferences",
            {
                "user_id": user,
                "locale": locale,
                "theme": "system",
                "accent": "blue",
                "time_format": "auto",
                "week_start": week_start,
                "reduce_motion": "system",
                "updated_at": "2026-12-01 00:00:00",
            },
        )
    db.commit()
    db.close()
    command.upgrade(cfg, "0114")
    db = sqlite3.connect(path)
    rows = db.execute("SELECT user_id, week_start FROM settings_preferences ORDER BY user_id")
    assert rows.fetchall() == [("u1", 1), ("u2", 7), ("u3", 7), ("u4", 7)]
    db.close()
