"""Upgrading to Programs that never share a to-do made from a source (migration 0094): a to-do
taken over by another Program's assessment goes to that Program, what an assignment was imported
as is known by the assignment in its Semestra course, and a record pointing at another Program's
to-do goes (with the sync's changes of it), so the assignment is new again in its course."""

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def test_refs_name_the_course_and_records_of_another_programs_todo_go(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0093")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed

    # One platform course (connection "c") linked in Programs A and B; B's import of a4 found
    # A's to-do and recorded it as B's; B's assessment of a8 took over A's to-do of a8.
    for course, program in (("ca", "A"), ("cb", "B")):
        db.execute(
            "INSERT INTO academics_courses (id, program_id, title, subject_code, credits, "
            "include_in_gpa, instructors, planned_terms, sort_order, user_id, created_at, "
            "updated_at) VALUES (?, ?, 'x', 'X', 0.5, 1, '[]', 1, 0, 'u', '2026-01-01', "
            "'2026-01-01')",
            (course, program),
        )
    for term, start, end in (
        ("fall", "2025-09-01", "2025-12-20"),
        ("winter", "2026-01-05", "2026-04-30"),
    ):
        db.execute(
            "INSERT INTO academics_terms (id, program_id, name, start_date, end_date, breaks, "
            "count_break_weeks, user_id, created_at, updated_at) VALUES "
            "(?, 'B', 'x', ?, ?, '[]', 0, 'u', '2026-01-01', '2026-01-01')",
            (term, start, end),
        )
        db.execute(
            "INSERT INTO academics_course_terms (course_id, term_id, user_id) "
            "VALUES ('cb', ?, 'u')",
            (term,),
        )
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
        ("tt", "A", "cb", "lms:c:assignment:a8"),  # taken over by B's assessment g8
        # Imported again after the course was linked to connection c instead of c0: one ref
        # each, the followed to-do gets it (t9a, though older), else the newest (t10b).
        ("t9a", "A", "ca", "lms:c:assignment:a9"),
        ("t9b", "A", "ca", "lms:c0:assignment:a9"),
        ("t10a", "A", "ca", "lms:c0:assignment:a10"),
        ("t10b", "A", "ca", "lms:c:assignment:a10"),
    ):
        db.execute(
            "INSERT INTO tasks_items (id, program_id, course_id, title, notes, priority, flagged, "
            "position, source_kind, source_ref, user_id, created_at, updated_at) VALUES "
            "(?, ?, ?, 'x', '', 'none', 0, 0, ?, ?, 'u', '2026-01-01', '2026-01-01')",
            (task, program, course, "lms" if ref else None, ref),
        )
    db.execute("UPDATE tasks_items SET assessment_id = 'g8', list_id = 'la-list', term_id = 'x', "
               "due_date = '2026-03-05' WHERE id = 'tt'")  # fmt: skip
    for assessment, ref in (
        ("g", "lms:c:assignment:a1"),
        ("g8", "lms:c:assignment:a8"),
        ("g9a", "lms:c:assignment:a9"),
        ("g9b", "lms:c0:assignment:a9"),
    ):
        db.execute(
            "INSERT INTO grading_assessments (id, course_id, title, due_has_time, weight, "
            "dropped, position, source_kind, source_ref, user_id, created_at, updated_at) "
            "VALUES (?, 'cb', 'Midterm', 0, 10, 0, 0, 'lms', ?, 'u', '2026-01-01', '2026-01-01')",
            (assessment, ref),
        )
    for ref, link, external, kind, target in (
        ("ra", "la", "a4", "task", "ta"),
        ("rb", "lb", "a4", "task", "ta"),  # B's record of A's to-do
        ("rx", "la", "a5", "task", "tx"),
        ("rg", "lb", "a1", "assessment", "g"),
        ("ri", "lb", "a7", None, None),  # ignored
        ("rt", "la", "a8", "task", "tt"),  # A's record of the to-do B's assessment took over
        ("rg8", "lb", "a8", "assessment", "g8"),
        ("r9", "la", "a9", "task", "t9a"),
        ("rg9", "lb", "a9", "assessment", "g9a"),
    ):
        db.execute(
            "INSERT INTO lms_imported_refs (id, link_id, external_id, target_kind, target_id, "
            "snapshot, user_id) VALUES (?, ?, ?, ?, ?, '{}', 'u')",
            (ref, link, external, kind, target),
        )
    for change, ref in (("sb", "rb"), ("st", "rt"), ("sa", "ra")):
        db.execute(
            "INSERT INTO lms_sync_changes (id, ref_id, field, at, user_id) "
            "VALUES (?, ?, 'title', '2026-01-01', 'u')",
            (change, ref),
        )
    # An import waiting for review since before the upgrade writes the new refs on commit.
    db.execute(
        "INSERT INTO imports_sessions (id, program_id, source_kind, target, status, source_refs, "
        "source_meta, summary, user_id, created_at, updated_at) VALUES ('s', 'B', 'lms', '{}', "
        "'ready', '[]', '{}', '{}', 'u', '2026-01-01', '2026-01-01')"
    )
    for item, type_, data in (
        ("ia", "assessment", '{"course_ref": "course:cb", "source_ref": "lms:c:assignment:a3"}'),
        ("it", "task", '{"course_ref": "course:cb", "source_ref": "lms:c:assignment:a2"}'),
        ("ic", "category", '{"course_ref": "course:cb", "name": "Labs"}'),
    ):
        db.execute(
            "INSERT INTO imports_items (id, session_id, type, data, evidence, confidence, "
            "decision, issues, depends_on, position, user_id) "
            "VALUES (?, 's', ?, ?, '{}', '{}', 'accept', '[]', '[]', 0, 'u')",
            (item, type_, data),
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
        "tt": "lms:cb:assignment:a8",
        "t9a": "lms:ca:assignment:a9",
        "t9b": "lms:c0:assignment:a9",
        "t10a": "lms:c0:assignment:a10",
        "t10b": "lms:ca:assignment:a10",
    }
    # The taken-over to-do is the assessment's, in its Program, out of A's list, in the term
    # that holds its due date.
    assert list(
        db.execute(
            "SELECT program_id, course_id, list_id, term_id FROM tasks_items WHERE id = 'tt'"
        )
    ) == [("B", "cb", None, "winter")]
    assert dict(db.execute("SELECT id, source_ref FROM grading_assessments")) == {
        "g": "lms:cb:assignment:a1",
        "g8": "lms:cb:assignment:a8",
        "g9a": "lms:cb:assignment:a9",
        "g9b": "lms:c0:assignment:a9",
    }
    assert {r for (r,) in db.execute("SELECT id FROM lms_imported_refs")} == {
        "ra", "rx", "rg", "ri", "rg8", "r9", "rg9",
    }  # fmt: skip
    assert dict(db.execute("SELECT id, json_extract(data, '$.source_ref') FROM imports_items")) == {
        "ia": "lms:cb:assignment:a3",
        "it": "lms:cb:assignment:a2",
        "ic": None,
    }
    assert {c for (c,) in db.execute("SELECT id FROM lms_sync_changes")} == {"sa"}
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
        account_locale: str | None = None

        def payload(self, module: str) -> Any:
            return self.payloads[module]

    academics = {
        "courses": [{"id": "ca", "program_id": "A"}, {"id": "cb", "program_id": "B"}],
        "terms": [
            {"id": "fall", "start_date": "2025-09-01", "end_date": "2025-12-20"},
            {"id": "winter", "start_date": "2026-01-05", "end_date": "2026-04-30"},
        ],
        "course_terms": [
            {"course_id": "cb", "term_id": "fall"},
            {"course_id": "cb", "term_id": "winter"},
        ],
    }
    lms = {
        "links": [
            {"id": "la", "course_id": "ca", "program_id": "A"},
            {"id": "lb", "course_id": "cb", "program_id": "B"},
        ],
        "refs": [
            {"link_id": "la", "external_id": "a4", "target_kind": "task", "target_id": "ta"},
            {"link_id": "lb", "external_id": "a4", "target_kind": "task", "target_id": "ta"},
            {"link_id": "lb", "external_id": "a1", "target_kind": "assessment", "target_id": "g"},
            # A's record of the to-do B's assessment g8 took over.
            {"link_id": "la", "external_id": "a8", "target_kind": "task", "target_id": "tt"},
            {"link_id": "lb", "external_id": "a8", "target_kind": "assessment", "target_id": "g8"},
            {"link_id": "la", "external_id": "a9", "target_kind": "task", "target_id": "t9a"},
            {"link_id": "lb", "external_id": "a9", "target_kind": "assessment",
             "target_id": "g9a"},
        ],
    }  # fmt: skip
    tasks = {
        "items": [
            {"id": "ta", "program_id": "A", "course_id": None, "source_kind": "lms",
             "source_ref": "lms:c:assignment:a4"},
            {"id": "tm", "program_id": "A", "course_id": "ca", "source_kind": "manual",
             "source_ref": None},
            {"id": "tt", "program_id": "A", "course_id": "cb", "list_id": "l", "term_id": "x",
             "assessment_id": "g8", "due_date": "2026-03-05", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a8"},
            # Imported again under another connection (as the migration: one ref each).
            {"id": "t9a", "program_id": "A", "course_id": "ca", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a9"},
            {"id": "t9b", "program_id": "A", "course_id": "ca", "source_kind": "lms",
             "source_ref": "lms:c0:assignment:a9"},
            {"id": "t10a", "program_id": "A", "course_id": "ca", "source_kind": "lms",
             "source_ref": "lms:c0:assignment:a10"},
            {"id": "t10b", "program_id": "A", "course_id": "ca", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a10"},
        ]
    }  # fmt: skip
    grading = {
        "assessments": [
            {"id": "g", "course_id": "cb", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a1"},
            {"id": "g8", "course_id": "cb", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a8"},
            {"id": "g9a", "course_id": "cb", "source_kind": "lms",
             "source_ref": "lms:c:assignment:a9"},
            {"id": "g9b", "course_id": "cb", "source_kind": "lms",
             "source_ref": "lms:c0:assignment:a9"},
        ]
    }  # fmt: skip
    archive = Archive({"academics": academics, "lms": lms, "tasks": tasks, "grading": grading})

    refs = older_backups._0094(lms, archive)["refs"]  # pyright: ignore[reportPrivateUsage]
    assert [(r["link_id"], r["external_id"]) for r in refs] == [
        ("la", "a4"), ("lb", "a1"), ("lb", "a8"), ("la", "a9"), ("lb", "a9"),
    ]  # fmt: skip
    items = older_backups._tasks_0094(tasks, archive)["items"]  # pyright: ignore[reportPrivateUsage]
    assert [i["source_ref"] for i in items] == [
        "lms:ca:assignment:a4", None, "lms:cb:assignment:a8",
        "lms:ca:assignment:a9", "lms:c0:assignment:a9",
        "lms:c0:assignment:a10", "lms:ca:assignment:a10",
    ]  # fmt: skip
    moved = items[2]
    assert (moved["program_id"], moved["list_id"], moved["term_id"]) == ("B", None, "winter")
    assessments = older_backups._grading_0094(grading, archive)["assessments"]  # pyright: ignore[reportPrivateUsage]
    assert [a["source_ref"] for a in assessments] == [
        "lms:cb:assignment:a1", "lms:cb:assignment:a8",
        "lms:cb:assignment:a9", "lms:c0:assignment:a9",
    ]  # fmt: skip
