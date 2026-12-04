"""tasks, lms: Programs never share a to-do made from a source

To-dos were looked up by source across all of the user's Programs (the unique index, the import's
"already there" check, an assessment taking over the to-do of its item), while what an LMS
assignment was imported as was known by its connection (`lms:<connection>:assignment:<id>`). The
same LMS course linked in two Programs therefore found the first Program's to-do when the second
imported an assignment (the second course's record then followed it), and an assessment of the
second Program could take over the first Program's to-do (it kept its Program, with the other
Program's course).

Sources are now looked up in their Program only (the unique index is on the Program), and refs
name the Semestra course (`lms:<course>:assignment:<id>`, as an announcement's to-do). Existing
data, in order:
1. A to-do taken over by an assessment of another Program goes to the assessment's Program (it
   is that assessment's to-do): out of its list, in the course term that holds its due date, else
   the course's earliest.
2. Refs name the course: a to-do's is the course of the record that points at it from its own
   Program, else its own course; an assessment's is its course. Where two would get the same ref
   (the course was linked to another connection and the assignment imported again), one platform
   assignment stays one object of the course (M09 表 4b): the one a record points at gets it, else
   the newest; the others keep their old one, so nothing finds them by the assignment any more.
   An LMS import still waiting for review writes the new refs too.
3. A record that points at a to-do of another Program goes, with the sync's changes of it (the
   foreign keys are not enforced here): the assignment is new again in its course.

Revision ID: 0094
Revises: 0093
Create Date: 2026-12-03 02:00:00.000000

"""

import re
from collections.abc import Iterable, Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0094"
down_revision: str | Sequence[str] | None = "0093"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The assignment's id is what follows the first ":assignment:" (connection and course ids are
# UUIDs): `substr(source_ref, instr(source_ref, ':assignment:') + 12)`.

_INDEX = "uq_tasks_items_source"
_WHERE = sa.text("source_kind IN ('lms', 'lms_announcement')")


def upgrade() -> None:
    op.execute(
        "UPDATE tasks_items SET "
        "program_id = (SELECT c.program_id FROM grading_assessments a "
        "JOIN academics_courses c ON c.id = a.course_id WHERE a.id = tasks_items.assessment_id), "
        "course_id = (SELECT a.course_id FROM grading_assessments a "
        "WHERE a.id = tasks_items.assessment_id), "
        "list_id = NULL, "
        "term_id = COALESCE(("
        "SELECT ct.term_id FROM grading_assessments a "
        "JOIN academics_course_terms ct ON ct.course_id = a.course_id "
        "JOIN academics_terms t ON t.id = ct.term_id "
        "WHERE a.id = tasks_items.assessment_id "
        "AND tasks_items.due_date BETWEEN t.start_date AND t.end_date "
        "ORDER BY t.start_date, t.id LIMIT 1), ("
        "SELECT ct.term_id FROM grading_assessments a "
        "JOIN academics_course_terms ct ON ct.course_id = a.course_id "
        "JOIN academics_terms t ON t.id = ct.term_id "
        "WHERE a.id = tasks_items.assessment_id ORDER BY t.start_date, t.id LIMIT 1)) "
        "WHERE assessment_id IS NOT NULL AND program_id != ("
        "SELECT c.program_id FROM grading_assessments a "
        "JOIN academics_courses c ON c.id = a.course_id WHERE a.id = tasks_items.assessment_id)"
    )
    bind = op.get_bind()
    own_record = (
        "SELECT l.course_id FROM lms_imported_refs r JOIN lms_course_links l ON l.id = r.link_id "
        "WHERE r.target_kind = 'task' AND r.target_id = t.id AND l.program_id = t.program_id "
        "LIMIT 1"
    )
    tasks = bind.execute(
        sa.text(
            f"SELECT t.id, t.program_id, COALESCE(({own_record}), t.course_id), "  # noqa: S608
            f"({own_record}) IS NOT NULL, t.source_ref FROM tasks_items t "
            "WHERE t.source_kind = 'lms' AND t.source_ref LIKE 'lms:%:assignment:%'"
        )
    )
    _write("tasks_items", _claimed(tasks))
    assessments = bind.execute(
        sa.text(
            "SELECT a.id, a.course_id, a.course_id, EXISTS (SELECT 1 FROM lms_imported_refs r "
            "WHERE r.target_kind = 'assessment' AND r.target_id = a.id), a.source_ref "
            "FROM grading_assessments a "
            "WHERE a.source_kind = 'lms' AND a.source_ref LIKE 'lms:%:assignment:%'"
        )
    )
    _write("grading_assessments", _claimed(assessments))
    op.execute(
        "UPDATE imports_items SET data = json_set(data, '$.source_ref', 'lms:' || "
        "substr(json_extract(data, '$.course_ref'), 8) || ':assignment:' || substr("
        "json_extract(data, '$.source_ref'), "
        "instr(json_extract(data, '$.source_ref'), ':assignment:') + 12)) "
        "WHERE type IN ('assessment', 'task') "
        "AND json_extract(data, '$.source_ref') LIKE 'lms:%:assignment:%' "
        "AND json_extract(data, '$.course_ref') LIKE 'course:%'"
    )
    other_program = (
        "SELECT r.id FROM lms_imported_refs r JOIN lms_course_links l ON l.id = r.link_id "
        "JOIN tasks_items t ON t.id = r.target_id "
        "WHERE r.target_kind = 'task' AND t.program_id != l.program_id"
    )
    op.execute(f"DELETE FROM lms_sync_changes WHERE ref_id IN ({other_program})")  # noqa: S608
    op.execute(f"DELETE FROM lms_imported_refs WHERE id IN ({other_program})")  # noqa: S608
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_index(_INDEX)
        batch.create_index(
            _INDEX, ["program_id", "source_kind", "source_ref"], unique=True, sqlite_where=_WHERE
        )


_ASSIGNMENT = re.compile(r"^lms:[^:]+:assignment:(?P<id>.+)$")


def _claimed(rows: Iterable[Sequence[Any]]) -> dict[str, str]:
    """The new ref of each row (id, scope, course, followed, old ref) that gets one: in a scope
    (the to-do's Program, the assessment's course), a ref goes to the row a record follows, else
    to the newest (UUIDv7 ids sort by creation)."""
    wanted: dict[tuple[str, str], list[tuple[bool, str]]] = {}
    for id_, scope, course, followed, ref in rows:
        if course and (m := _ASSIGNMENT.match(ref)):
            new = f"lms:{course}:assignment:{m['id']}"
            wanted.setdefault((scope, new), []).append((bool(followed), id_))
    return {max(found)[1]: ref for (_, ref), found in wanted.items()}


def _write(table: str, refs: dict[str, str]) -> None:
    for id_, ref in refs.items():
        op.execute(
            sa.text(f"UPDATE OR IGNORE {table} SET source_ref = :ref WHERE id = :id").bindparams(  # noqa: S608
                ref=ref, id=id_
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_index(_INDEX)
        batch.create_index(
            _INDEX, ["user_id", "source_kind", "source_ref"], unique=True, sqlite_where=_WHERE
        )
    # The connection of the course's link (refs of unlinked courses keep the course id); moved
    # to-dos and removed records do not come back (the sync offers those assignments again).
    for statement in (
        "UPDATE OR IGNORE tasks_items SET source_ref = 'lms:' || ("
        "SELECT l.connection_id FROM lms_course_links l WHERE l.course_id = tasks_items.course_id)"
        " || ':assignment:' || substr(source_ref, instr(source_ref, ':assignment:') + 12) "
        "WHERE source_kind = 'lms' AND source_ref LIKE 'lms:%:assignment:%' AND EXISTS ("
        "SELECT 1 FROM lms_course_links l WHERE l.course_id = tasks_items.course_id)",
        "UPDATE OR IGNORE grading_assessments SET source_ref = 'lms:' || ("
        "SELECT l.connection_id FROM lms_course_links l "
        "WHERE l.course_id = grading_assessments.course_id)"
        " || ':assignment:' || substr(source_ref, instr(source_ref, ':assignment:') + 12) "
        "WHERE source_kind = 'lms' AND source_ref LIKE 'lms:%:assignment:%' AND EXISTS ("
        "SELECT 1 FROM lms_course_links l WHERE l.course_id = grading_assessments.course_id)",
    ):
        op.execute(statement)
