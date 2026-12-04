"""Three priority levels (migration 0099): `urgent`, which only the API could set, becomes
`high` on to-dos and in the default priority, in the database and in older backups."""

import json
import sqlite3
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config

from semestra.modules.tasks import portability
from semestra.testing import API_DIR


def test_urgent_becomes_high(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0098")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    for tid, priority in (("u", "urgent"), ("h", "high"), ("l", "low")):
        db.execute(
            "INSERT INTO tasks_items (id, program_id, title, notes, priority, flagged, position, "
            "user_id, created_at, updated_at) VALUES "
            "(?, 'p', 'T', '', ?, 0, 0, 'u', '2026-01-01', '2026-01-01')",
            (tid, priority),
        )
    for sid, namespace, data in (
        ("s1", "tasks", {"default_priority": "urgent", "smart_parsing": False}),
        ("s2", "tasks", {"default_priority": "low"}),
        ("s3", "calendar", {"default_priority": "urgent"}),  # not a to-do setting
    ):
        db.execute(
            "INSERT INTO settings_values (id, namespace, scope_type, scope_id, data, user_id, "
            "created_at, updated_at) VALUES (?, ?, 'program', ?, ?, 'u', '2026-01-01', "
            "'2026-01-01')",
            (sid, namespace, sid, json.dumps(data)),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "0099")
    db = sqlite3.connect(path)
    assert dict(db.execute("SELECT id, priority FROM tasks_items")) == {
        "u": "high",
        "h": "high",
        "l": "low",
    }
    values = {k: json.loads(v) for k, v in db.execute("SELECT id, data FROM settings_values")}
    assert values == {
        "s1": {"default_priority": "high", "smart_parsing": False},
        "s2": {"default_priority": "low"},
        "s3": {"default_priority": "urgent"},
    }
    db.close()
    command.downgrade(cfg, "0098")


def test_older_backups_read_urgent_as_high():
    archive: Any = None
    tasks = portability._0099(  # pyright: ignore[reportPrivateUsage]
        {"lists": [], "items": [{"id": "u", "priority": "urgent"}, {"id": "l", "priority": "low"}]},
        archive,
    )
    assert [i["priority"] for i in tasks["items"]] == ["high", "low"]
    settings = portability._settings_0099(  # pyright: ignore[reportPrivateUsage]
        {
            "values": [
                {
                    "namespace": "tasks",
                    "scope_type": "program",
                    "scope_id": "p",
                    "data": {"default_priority": "urgent", "smart_parsing": False},
                },
                {
                    "namespace": "calendar",
                    "scope_type": "program",
                    "scope_id": "p",
                    "data": {"default_priority": "urgent"},
                },
            ]
        },
        archive,
    )
    by_namespace = {r["namespace"]: r["data"] for r in settings["values"]}
    assert by_namespace == {
        "tasks": {"default_priority": "high", "smart_parsing": False},
        "calendar": {"default_priority": "urgent"},
    }
