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
    db = sqlite3.connect(path)  # foreign keys are off: only the rows the migration reads
    # (user, the account's language, the preference's language, its week start)
    for user, account, locale, week_start in (
        ("u1", "en", "zh-CN", 0),
        ("u2", "zh-CN", "en", 0),
        # The preference followed the browser: 2.16.1 read the account's language (the one it
        # signed up in) for feeds and reminders, and a Chinese browser gave the page Monday too.
        ("u3", "zh-CN", None, 0),
        # Chose "follow the browser" in settings: no language anywhere in the database, so Sunday
        # on purpose (the browser's language is unknown); they can change it in settings.
        ("u4", None, None, 0),
        ("u5", "zh-CN", "zh-CN", 7),
        ("u6", "en", None, 1),
    ):
        _insert(db, "auth_users", {"id": user, "email": f"{user}@x", "locale": account})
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
    assert rows.fetchall() == [("u1", 1), ("u2", 7), ("u3", 1), ("u4", 7), ("u5", 7), ("u6", 1)]
    db.close()
