"""tasks: a task's term is derived, not stored

`tasks_items.term_id` was decided when a task was written and never followed later changes: a
course moved to another term, or a term's dates changed, left its tasks in the old term. A task's
term now follows its course (the course's term; for a course in several terms, by due date) and,
without a course, the term its due date falls in (M05 §3, `tasks.rules.TermPlan`), so the column
goes. Lists keep their term.

Rebuilding the table (batch mode) drops its triggers: the change counter (0107) is made again.

Revision ID: 0116
Revises: 0115
Create Date: 2026-12-11 18:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from semestra.core.changes import count_changes_sql, drop_count_changes_sql

revision: str = "0116"
down_revision: str | Sequence[str] | None = "0115"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("ix_tasks_items_term_id", table_name="tasks_items")
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_column("term_id")
    for statement in (*drop_count_changes_sql("tasks_items"), *count_changes_sql("tasks_items")):
        op.execute(statement)


def downgrade() -> None:
    # The previous version reads a task without a term as belonging to every term.
    with op.batch_alter_table("tasks_items") as batch:
        batch.add_column(sa.Column("term_id", sa.String(), nullable=True))
        batch.create_foreign_key(
            "fk_tasks_items_term_id_academics_terms",
            "academics_terms",
            ["term_id"],
            ["id"],
            ondelete="SET NULL",
        )
    op.create_index("ix_tasks_items_term_id", "tasks_items", ["term_id"])
    for statement in (*drop_count_changes_sql("tasks_items"), *count_changes_sql("tasks_items")):
        op.execute(statement)
