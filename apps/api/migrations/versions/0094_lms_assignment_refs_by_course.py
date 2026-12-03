"""lms: an assignment's to-do and assessment are known by the assignment in its course

The `source_ref` of what an assignment was imported as named the connection
(`lms:<connection>:assignment:<id>`), while to-dos are told apart across all of the user's
Programs: the same LMS course linked in two Programs found the first Program's to-do when the
second imported the assignment, and the second course's record pointed at it (its sync then
changed the first Program's to-do). Refs now name the Semestra course
(`lms:<course>:assignment:<id>`, as an announcement's to-do). A record that points at a to-do of
another Program goes: the assignment is new again in its course, and the next sync offers it.

Revision ID: 0094
Revises: 0093
Create Date: 2026-12-03 02:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0094"
down_revision: str | Sequence[str] | None = "0093"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The assignment's id is what follows the first ":assignment:" (connection and course ids are
# UUIDs): `substr(source_ref, instr(source_ref, ':assignment:') + 12)`.


def upgrade() -> None:
    # A to-do: the course of the record that points at it from its own Program, else its own
    # course (a record of a course unlinked since is gone). One whose new ref is taken (the
    # course was linked to another connection with the same ids) keeps its old one.
    op.execute(
        "UPDATE OR IGNORE tasks_items SET source_ref = 'lms:' || COALESCE(("
        "SELECT l.course_id FROM lms_imported_refs r "
        "JOIN lms_course_links l ON l.id = r.link_id "
        "WHERE r.target_kind = 'task' AND r.target_id = tasks_items.id "
        "AND l.program_id = tasks_items.program_id LIMIT 1), course_id) "
        "|| ':assignment:' || substr(source_ref, instr(source_ref, ':assignment:') + 12) "
        "WHERE source_kind = 'lms' AND source_ref LIKE 'lms:%:assignment:%' "
        "AND (course_id IS NOT NULL OR EXISTS ("
        "SELECT 1 FROM lms_imported_refs r JOIN lms_course_links l ON l.id = r.link_id "
        "WHERE r.target_kind = 'task' AND r.target_id = tasks_items.id "
        "AND l.program_id = tasks_items.program_id))"
    )
    op.execute(
        "UPDATE OR IGNORE grading_assessments SET source_ref = 'lms:' || course_id "
        "|| ':assignment:' || substr(source_ref, instr(source_ref, ':assignment:') + 12) "
        "WHERE source_kind = 'lms' AND source_ref LIKE 'lms:%:assignment:%'"
    )
    op.execute(
        "DELETE FROM lms_imported_refs WHERE target_kind = 'task' AND EXISTS ("
        "SELECT 1 FROM tasks_items t JOIN lms_course_links l ON l.id = lms_imported_refs.link_id "
        "WHERE t.id = lms_imported_refs.target_id AND t.program_id != l.program_id)"
    )


def downgrade() -> None:
    # The connection of the course's link (refs of unlinked courses keep the course id); the
    # records removed by the upgrade do not come back (the sync offers those assignments again).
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
