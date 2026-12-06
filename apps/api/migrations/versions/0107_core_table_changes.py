"""core: count each user's changes of the calendar sources' tables

The subscription feed answered "not modified" from the newest `updated_at` of each table a
calendar source reads, but writers set `updated_at` to when their request or job started, so a
write that committed after a later-started one could leave the feed's ETag as it was (M04 §4).
Triggers now add 1 to `core_table_changes` for the row's user on every write to those tables,
in the same transaction. The stamps change format, which changes every feed's ETag once.

Revision ID: 0107
Revises: 0106
Create Date: 2026-12-05 21:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from semestra.core.changes import count_changes_sql, drop_count_changes_sql

# revision identifiers, used by Alembic.
revision: str = "0107"
down_revision: str | Sequence[str] | None = "0106"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = (
    "schedule_sections",
    "schedule_meetings",
    "schedule_meeting_exceptions",
    "schedule_events",
    "schedule_event_types",
    "tasks_items",
    "lms_calendar_events",
)


def upgrade() -> None:
    op.create_table(
        "core_table_changes",
        sa.Column("user_id", sa.String(), nullable=False),
        sa.Column("table_name", sa.String(), nullable=False),
        sa.Column("changes", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["auth_users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "table_name"),
    )
    for table in TABLES:
        for statement in count_changes_sql(table):
            op.execute(statement)


def downgrade() -> None:
    for table in TABLES:
        for statement in drop_count_changes_sql(table):
            op.execute(statement)
    op.drop_table("core_table_changes")
