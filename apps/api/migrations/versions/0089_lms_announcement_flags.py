"""lms: flag announcements; one to-do per announcement

An announcement the user flagged keeps when (`lms_announcements.flagged_at`); the sync never
changes it. A to-do made from an announcement (`source_kind` `lms_announcement`) is one per
announcement, as an LMS import's is one per assignment: the unique index covers both.

Revision ID: 0089
Revises: 0088
Create Date: 2026-12-01 21:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0089"
down_revision: str | Sequence[str] | None = "0088"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.add_column(
            sa.Column("flagged_at", semestra.core.db.UTCDateTime(timezone=True), nullable=True)
        )
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_index("uq_tasks_items_source")
        batch.create_index(
            "uq_tasks_items_source",
            ["user_id", "source_kind", "source_ref"],
            unique=True,
            sqlite_where=sa.text("source_kind IN ('lms', 'lms_announcement')"),
        )


def downgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_index("uq_tasks_items_source")
        batch.create_index(
            "uq_tasks_items_source",
            ["user_id", "source_kind", "source_ref"],
            unique=True,
            sqlite_where=sa.text("source_kind = 'lms'"),
        )
    with op.batch_alter_table("lms_announcements") as batch:
        batch.drop_column("flagged_at")
