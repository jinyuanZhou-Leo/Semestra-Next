"""tasks: a course's task belongs to one of the course's terms

Tasks kept the term they got when they were created, so a course that later moved to another
term (or lost a term) left its tasks in the old term, or in none, and a term's to-dos showed
another term's course (M05 §3). Each such task gets the term the app now gives it: the course's
term containing its due date, else the one running today, else the course's first; none when the
course is in no term. Tasks already in one of their course's terms keep it.

Revision ID: 0082
Revises: 0081
Create Date: 2026-11-29 16:00:00.000000

"""

from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, date, datetime

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0082"
down_revision: str | Sequence[str] | None = "0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _day(value: object) -> date | None:
    if value is None or isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def upgrade() -> None:
    conn = op.get_bind()
    terms = {
        row.id: (_day(row.start_date), _day(row.end_date))
        for row in conn.execute(sa.text("SELECT id, start_date, end_date FROM academics_terms"))
    }
    course_terms: dict[str, list[str]] = defaultdict(list)
    for row in conn.execute(sa.text("SELECT course_id, term_id FROM academics_course_terms")):
        if row.term_id in terms:
            course_terms[row.course_id].append(row.term_id)
    for own in course_terms.values():
        own.sort(key=lambda t: (terms[t][0], terms[t][1], t))
    today = datetime.now(UTC).date()
    tasks = conn.execute(
        sa.text(
            "SELECT id, course_id, term_id, due_date FROM tasks_items WHERE course_id IS NOT NULL"
        )
    ).all()
    for task in tasks:
        own = course_terms.get(task.course_id, [])
        if task.term_id in own:
            continue
        term_id = None
        for day in (_day(task.due_date), today):
            if day is not None and term_id is None:
                term_id = next((t for t in own if terms[t][0] <= day <= terms[t][1]), None)
        if term_id is None and own:
            term_id = own[0]
        if term_id != task.term_id:
            conn.execute(
                sa.text("UPDATE tasks_items SET term_id = :term WHERE id = :id"),
                {"term": term_id, "id": task.id},
            )


def downgrade() -> None:
    # The old terms were inconsistent with the courses; nothing to restore.
    pass
