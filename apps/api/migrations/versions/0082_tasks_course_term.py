"""tasks: one rule for a task's term

A task's term was decided in two places that could disagree: its own `term_id` (kept from when
it was created, so a course that later moved to another term left its tasks behind) and the term
of the list it is in (a term's list showed all its tasks, whatever their term). A term's to-dos
therefore showed other terms' courses. The rule now (M05 §3): a term's list puts its tasks in
that term; a course's task is in one of the course's terms; a course's task cannot be in a list
of a term the course is not in. Rows written before are brought in line the way the app does it:
a task in such a list goes to the inbox, a course's task outside its course's terms gets the
course's term containing its due date, else the one running today, else the course's first.

Revision ID: 0082
Revises: 0081
Create Date: 2026-11-29 16:00:00.000000

"""

from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Any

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
    list_terms = dict(conn.execute(sa.text("SELECT id, term_id FROM tasks_lists")).all())
    today = datetime.now(UTC).date()
    tasks = conn.execute(
        sa.text("SELECT id, course_id, term_id, list_id, due_date FROM tasks_items")
    ).all()
    for task in tasks:
        own = course_terms.get(task.course_id, []) if task.course_id else []
        list_term = list_terms.get(task.list_id)
        list_id, term_id = task.list_id, task.term_id
        if list_term is not None and (task.course_id is None or list_term in own):
            term_id = list_term
        else:
            if list_term is not None:
                list_id = None  # the course is not in the term of its list: to the inbox
            if task.course_id is not None and term_id not in own:
                term_id = _inferred(own, terms, _day(task.due_date), today)
        if (list_id, term_id) != (task.list_id, task.term_id):
            conn.execute(
                sa.text("UPDATE tasks_items SET list_id = :list, term_id = :term WHERE id = :id"),
                {"list": list_id, "term": term_id, "id": task.id},
            )


def _inferred(
    own: list[str], terms: dict[str, tuple[Any, Any]], due: date | None, today: date
) -> str | None:
    for day in (due, today):
        if day is not None:
            for t in own:
                if terms[t][0] <= day <= terms[t][1]:
                    return t
    return own[0] if own else None


def downgrade() -> None:
    # The old terms were inconsistent with the courses; nothing to restore.
    pass
