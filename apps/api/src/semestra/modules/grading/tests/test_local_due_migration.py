"""Upgrading to local deadlines (migration 0095): an assessment's deadline and an all-day event's
days are read once in their Program's zone, and an assessment's import record notes that zone."""

import json
import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_deadlines_and_all_day_events_keep_the_days_they_read_as(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0094")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    db.execute(
        "INSERT INTO academics_programs (id, name, timezone, default_course_credits, "
        "subject_colors, sort_order, user_id, created_at, updated_at) VALUES "
        "('p', 'P', 'America/Toronto', 0.5, '{}', 0, 'u', '2026-01-01', '2026-01-01'), "
        "('q', 'Q', 'Asia/Shanghai', 0.5, '{}', 0, 'u', '2026-01-01', '2026-01-01')"
    )
    db.execute(
        "INSERT INTO academics_courses (id, program_id, title, subject_code, credits, "
        "include_in_gpa, instructors, planned_terms, sort_order, user_id, created_at, updated_at) "
        "VALUES ('c', 'p', 'C', 'MAT', 0.5, 1, '[]', 1, 0, 'u', '2026-01-01', '2026-01-01'), "
        "('cq', 'q', 'C', 'MAT', 0.5, 1, '[]', 1, 0, 'u', '2026-01-01', '2026-01-01')"
    )
    # Nov 20 by the end of the day (23:59 Toronto), and Nov 20 at 10:00 Toronto.
    # In Shanghai since, the same Nov 20 by the end of the day reads as Nov 21; its to-do kept
    # Nov 20, the day shown there, and the deadline takes it.
    for aid, course, due, has_time in (
        ("day", "c", "2026-11-21 04:59:00.000000", 0),
        ("timed", "c", "2026-11-20 15:00:00.000000", 1),
        ("none", "c", None, 0),
        ("east", "cq", "2026-11-21 04:59:00.000000", 0),
        ("east_alone", "cq", "2026-11-21 04:59:00.000000", 0),
    ):
        db.execute(
            "INSERT INTO grading_assessments (id, course_id, title, due_at, due_has_time, weight, "
            "dropped, position, user_id, created_at, updated_at) VALUES "
            "(?, ?, 'A', ?, ?, 0, 0, 0, 'u', '2026-01-01', '2026-01-01')",
            (aid, course, due, has_time),
        )
    db.execute(
        "INSERT INTO tasks_items (id, program_id, course_id, title, notes, priority, flagged, "
        "position, assessment_id, due_date, user_id, created_at, updated_at) VALUES "
        "('t', 'q', 'cq', 'A', '', 'none', 0, 0, 'east', '2026-11-20', 'u', '2026-01-01', "
        "'2026-01-01')"
    )
    # Reading week, Feb 16 to 20: from midnight Toronto to the midnight after the 20th. Each
    # all-day event keeps the days it showed: as many as it lasts, from the day it starts in the
    # Program's zone of now, whether it was made in that zone or another.
    for eid, program, start, end, all_day in (
        ("week", "p", "2026-02-16 05:00:00.000000", "2026-02-21 05:00:00.000000", 1),
        ("exam", "p", "2026-02-10 14:00:00.000000", "2026-02-10 16:00:00.000000", 0),
        # An older import's: to noon of its last day (Feb 16 to 20, Toronto).
        ("read", "p", "2026-02-16 05:00:00.000000", "2026-02-20 17:00:00.000000", 1),
        # Made in Toronto, the Program in Shanghai since: showed Feb 16 to 20.
        ("east", "q", "2026-02-16 05:00:00.000000", "2026-02-21 05:00:00.000000", 1),
        # Made in Shanghai (Feb 16 to 20), the Program in Toronto since: showed Feb 15 to 19.
        ("west", "p", "2026-02-15 16:00:00.000000", "2026-02-20 16:00:00.000000", 1),
    ):
        db.execute(
            "INSERT INTO schedule_events (id, program_id, title, start_at, end_at, all_day, "
            "user_id, created_at, updated_at) "
            "VALUES (?, ?, 'E', ?, ?, ?, 'u', '2026-01-01', '2026-01-01')",
            (eid, program, start, end, all_day),
        )
    db.execute(
        "INSERT INTO lms_course_links (id, course_id, program_id, connection_id, "
        "external_course_id, sync_enabled, user_id, created_at, updated_at, area_reads, "
        "sync_problems) "
        "VALUES ('l', 'c', 'p', 'x', '1', 1, 'u', '2026-01-01', '2026-01-01', '{}', '{}')"
    )
    due = {"due_at": "2026-11-21T04:59:59Z", "title": "A"}
    for rid, kind, snap in (
        ("a", "assessment", due),
        ("t", "task", {**due, "zone": "Asia/Shanghai"}),
        ("bound", "assessment", {"due_at": None, "title": "A"}),
    ):
        db.execute(
            "INSERT INTO lms_imported_refs (id, link_id, external_id, target_kind, snapshot, "
            "user_id, conflicts) VALUES (?, 'l', ?, ?, ?, 'u', '{}')",
            (rid, rid, kind, json.dumps(snap)),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "0095")
    db = sqlite3.connect(path)
    dues = {
        r[0]: (r[1], r[2])
        for r in db.execute("SELECT id, due_date, due_time FROM grading_assessments")
    }
    assert dues["day"] == ("2026-11-20", None)
    assert dues["timed"][0] == "2026-11-20"
    assert dues["timed"][1].startswith("10:00:00")
    assert dues["none"] == (None, None)
    assert (dues["east"], dues["east_alone"]) == (("2026-11-20", None), ("2026-11-21", None))
    spans = {
        r[0]: r[1:]
        for r in db.execute(
            "SELECT id, start_at, end_at, start_date, end_date FROM schedule_events"
        )
    }
    assert spans["week"] == (None, None, "2026-02-16", "2026-02-20")
    assert spans["read"][2:] == ("2026-02-16", "2026-02-20")
    assert spans["east"][2:] == ("2026-02-16", "2026-02-20")
    assert spans["west"][2:] == ("2026-02-15", "2026-02-19")
    assert spans["exam"][2:] == (None, None)
    assert spans["exam"][0] is not None
    snaps = {
        r[0]: json.loads(r[1]) for r in db.execute("SELECT id, snapshot FROM lms_imported_refs")
    }
    assert snaps["a"]["zone"] == "America/Toronto"
    assert snaps["t"]["zone"] == "Asia/Shanghai"  # a to-do's own stays
    assert "zone" not in snaps["bound"]  # nothing taken from the platform yet
    db.close()

    command.downgrade(cfg, "0094")
    db = sqlite3.connect(path)
    back = dict(db.execute("SELECT id, due_at FROM grading_assessments"))
    assert back["day"].startswith("2026-11-21 04:59")
    assert dict(db.execute("SELECT id, start_at FROM schedule_events"))["week"].startswith(
        "2026-02-16 05:00"
    )


def test_older_backups_read_all_day_events_as_the_migration():
    from dataclasses import dataclass
    from typing import Any

    from semestra.modules.schedule import portability

    @dataclass
    class Archive:
        academics: dict[str, Any]

        def payload(self, module: str) -> Any:
            return self.academics

    programs = [
        {"id": "p", "timezone": "America/Toronto"},
        {"id": "q", "timezone": "Asia/Shanghai"},
    ]
    events = [
        {"id": i, "program_id": p, "all_day": True, "start_at": s, "end_at": e}
        for i, p, s, e in (
            ("week", "p", "2026-02-16T05:00:00+00:00", "2026-02-21T05:00:00+00:00"),
            ("read", "p", "2026-02-16T05:00:00+00:00", "2026-02-20T17:00:00+00:00"),
            ("east", "q", "2026-02-16T05:00:00+00:00", "2026-02-21T05:00:00+00:00"),
            ("west", "p", "2026-02-15T16:00:00+00:00", "2026-02-20T16:00:00+00:00"),
        )
    ]
    read = portability._0095({"events": events}, Archive({"programs": programs}))  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    assert {e["id"]: (e["start_date"], e["end_date"]) for e in read["events"]} == {
        "week": ("2026-02-16", "2026-02-20"),
        "read": ("2026-02-16", "2026-02-20"),
        "east": ("2026-02-16", "2026-02-20"),
        "west": ("2026-02-15", "2026-02-19"),
    }


def test_older_backups_read_date_only_deadlines_as_the_migration():
    from dataclasses import dataclass
    from typing import Any

    from semestra.modules.grading import portability

    @dataclass
    class Archive:
        payloads: dict[str, Any]

        def payload(self, module: str) -> Any:
            return self.payloads.get(module)

    academics = {
        "programs": [{"id": "q", "timezone": "Asia/Shanghai"}],
        "courses": [{"id": "cq", "program_id": "q"}],
    }
    tasks = {"items": [{"id": "t", "assessment_id": "east", "due_date": "2026-11-20"}]}
    due = {"course_id": "cq", "due_at": "2026-11-21T04:59:00+00:00", "due_has_time": False}
    grading = {"assessments": [{"id": "east", **due}, {"id": "east_alone", **due}]}
    read = portability._0095(grading, Archive({"academics": academics, "tasks": tasks}))  # pyright: ignore[reportPrivateUsage, reportArgumentType]
    assert [(a["due_date"], a["due_time"]) for a in read["assessments"]] == [
        ("2026-11-20", None),
        ("2026-11-21", None),
    ]
