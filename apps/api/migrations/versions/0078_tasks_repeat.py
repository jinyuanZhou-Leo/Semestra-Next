"""tasks: repeating tasks

`tasks_items.repeat_rule` holds an iCalendar RRULE value (M05 §3.4). Completing a task that has
one creates the next task with the rule; the completed task keeps none. The tasks of one repeat
share `repeat_series`, and only one of them holds the rule at a time.

Revision ID: 0078
Revises: 0077
Create Date: 2026-11-28 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0078"
down_revision: str | Sequence[str] | None = "0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.add_column(sa.Column("repeat_rule", sa.String(), nullable=True))
        batch.add_column(sa.Column("repeat_series", sa.String(), nullable=True))
        batch.create_index(
            "uq_tasks_items_repeat",
            ["user_id", "repeat_series"],
            unique=True,
            sqlite_where=sa.text("repeat_rule IS NOT NULL"),
        )


def downgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_index("uq_tasks_items_repeat")
        batch.drop_column("repeat_series")
        batch.drop_column("repeat_rule")
