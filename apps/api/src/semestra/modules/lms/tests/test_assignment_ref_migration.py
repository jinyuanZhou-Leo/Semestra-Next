"""Upgrading to assignment refs by course (migration 0094): what an assignment was imported as is
known by the assignment in its Semestra course, and a record pointing at another Program's to-do
goes, so the assignment is new again in its course."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_refs_name_the_course_and_records_of_another_programs_todo_go(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite+aiosqlite:///{path}"
    command.upgrade(cfg, "0093")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed

    # One platform course (connection "c") linked in Programs A and B; B's import of a4 found
    # A's to-do and recorded it as B's.
    for link, course, program in (("la", "ca", "A"), ("lb", "cb", "B")):
        db.execute(
            "INSERT INTO lms_course_links (id, course_id, program_id, connection_id, "
            "external_course_id, sync_enabled, user_id, created_at, updated_at) "
            "VALUES (?, ?, ?, 'c', '101', 1, 'u', '2026-01-01', '2026-01-01')",
            (link, course, program),
        )
    for task, program, course, ref in (
        ("ta", "A", "ca", "lms:c:assignment:a4"),
        ("tx", "A", None, "lms:c:assignment:a5"),  # its course cleared, still followed by A
        ("tn", "A", None, "lms:c:assignment:a6"),  # no course and no record: left as it is
        ("tm", "A", "ca", None),
    ):
        db.execute(
            "INSERT INTO tasks_items (id, program_id, course_id, title, notes, priority, flagged, "
            "position, source_kind, source_ref, user_id, created_at, updated_at) VALUES "
            "(?, ?, ?, 'x', '', 'none', 0, 0, ?, ?, 'u', '2026-01-01', '2026-01-01')",
            (task, program, course, "lms" if ref else None, ref),
        )
    db.execute(
        "INSERT INTO grading_assessments (id, course_id, title, due_has_time, weight, dropped, "
        "position, source_kind, source_ref, user_id, created_at, updated_at) VALUES "
        "('g', 'cb', 'Midterm', 0, 10, 0, 0, 'lms', 'lms:c:assignment:a1', 'u', '2026-01-01', "
        "'2026-01-01')"
    )
    for ref, link, external, kind, target in (
        ("ra", "la", "a4", "task", "ta"),
        ("rb", "lb", "a4", "task", "ta"),  # B's record of A's to-do
        ("rx", "la", "a5", "task", "tx"),
        ("rg", "lb", "a1", "assessment", "g"),
        ("ri", "lb", "a7", None, None),  # ignored
    ):
        db.execute(
            "INSERT INTO lms_imported_refs (id, link_id, external_id, target_kind, target_id, "
            "snapshot, user_id) VALUES (?, ?, ?, ?, ?, '{}', 'u')",
            (ref, link, external, kind, target),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "0094")
    db = sqlite3.connect(path)
    assert dict(db.execute("SELECT id, source_ref FROM tasks_items")) == {
        "ta": "lms:ca:assignment:a4",
        "tx": "lms:ca:assignment:a5",
        "tn": "lms:c:assignment:a6",
        "tm": None,
    }
    assert list(db.execute("SELECT source_ref FROM grading_assessments")) == [
        ("lms:cb:assignment:a1",)
    ]
    assert {r for (r,) in db.execute("SELECT id FROM lms_imported_refs")} == {
        "ra", "rx", "rg", "ri",
    }  # fmt: skip
    db.close()


def test_older_backups_are_read_as_the_migration_changed_the_tables():
    """A backup made before 0094 restores as the migration left the tables (`older_backups`)."""
    from dataclasses import dataclass
    from datetime import UTC, datetime
    from typing import Any

    from semestra.modules.lms import older_backups

    @dataclass
    class Archive:
        payloads: dict[str, Any]
        now: datetime = datetime(2026, 12, 3, tzinfo=UTC)
        preferences: bool = False

        def payload(self, module: str) -> Any:
            return self.payloads[module]

    lms = {
        "links": [
            {"id": "la", "course_id": "ca", "program_id": "A"},
            {"id": "lb", "course_id": "cb", "program_id": "B"},
        ],
        "refs": [
            {"link_id": "la", "external_id": "a4", "target_kind": "task", "target_id": "ta"},
            {"link_id": "lb", "external_id": "a4", "target_kind": "task", "target_id": "ta"},
            {"link_id": "lb", "external_id": "a1", "target_kind": "assessment", "target_id": "g"},
        ],
    }
    tasks = {
        "items": [
            {"id": "ta", "program_id": "A", "course_id": None, "source_kind": "lms",
             "source_ref": "lms:c:assignment:a4"},
            {"id": "tm", "program_id": "A", "course_id": "ca", "source_kind": "manual",
             "source_ref": None},
        ]
    }  # fmt: skip
    grading = {
        "assessments": [
            {"id": "g", "course_id": "cb", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a1"},
        ]
    }  # fmt: skip
    archive = Archive({"lms": lms, "tasks": tasks, "grading": grading})

    refs = older_backups._0094(lms, archive)["refs"]  # pyright: ignore[reportPrivateUsage]
    assert [(r["link_id"], r["external_id"]) for r in refs] == [("la", "a4"), ("lb", "a1")]
    items = older_backups._tasks_0094(tasks, archive)["items"]  # pyright: ignore[reportPrivateUsage]
    assert [i["source_ref"] for i in items] == ["lms:ca:assignment:a4", None]
    (assessment,) = older_backups._grading_0094(grading, archive)["assessments"]  # pyright: ignore[reportPrivateUsage]
    assert assessment["source_ref"] == "lms:cb:assignment:a1"
