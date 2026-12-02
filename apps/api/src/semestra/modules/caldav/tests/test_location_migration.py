"""Upgrading to to-dos with a location (migration 0091): a location set on a device before
0089, kept only in the device's text, becomes the to-do's own."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_a_location_set_on_a_device_becomes_the_todos(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0090")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed

    def kept(uid: str, *lines: str) -> str:
        return "\r\n".join(
            ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apple Inc.//iOS 26.1//EN",
             "BEGIN:VTODO", f"UID:{uid}", "SUMMARY:Exam", *lines, "X-APPLE-SORT-ORDER:3",
             "END:VTODO", "END:VCALENDAR", ""]
        )  # fmt: skip

    # device: set on the device; mine: set in Semestra since; none: no location anywhere.
    for task, location, text in (
        ("device", None, kept("U1", "LOCATION:EX  100")),
        ("mine", "BA1160", kept("U2", "LOCATION:EX 100")),
        ("none", None, kept("U3")),
    ):
        db.execute(
            "INSERT INTO tasks_items (id, program_id, title, notes, priority, flagged, position, "
            "location, user_id, created_at, updated_at) VALUES (?, 'p', 'Exam', '', 'none', 0, "
            "0, ?, 'u', '2026-01-01', '2026-01-01')",
            (task, location),
        )
        db.execute(
            "INSERT INTO caldav_items (task_id, uid, name, ical, user_id) VALUES (?, ?, ?, ?, 'u')",
            (task, task, f"{task}.ics", text),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "0091")
    db = sqlite3.connect(path)
    locations = dict(db.execute("SELECT id, location FROM tasks_items"))
    assert locations == {"device": "EX 100", "mine": "BA1160", "none": None}
    for (text,) in db.execute("SELECT ical FROM caldav_items"):
        assert "LOCATION" not in text
        assert "X-APPLE-SORT-ORDER:3" in text
