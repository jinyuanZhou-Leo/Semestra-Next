"""calendar versions: `updated_at` on meeting exceptions, event types and LMS calendar events

The subscription feed answers "not modified" from each calendar source's row count, newest id
and newest `updated_at` (M04 §4), so every table a source reads needs `updated_at`. Existing
rows get the time of the upgrade, which changes every feed's ETag once.

Revision ID: 0102
Revises: 0099
Create Date: 2026-12-05 18:00:00.000000

"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0102"
down_revision: str | Sequence[str] | None = "0099"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("schedule_meeting_exceptions", "schedule_event_types", "lms_calendar_events")


def upgrade() -> None:
    now = datetime.now(UTC)
    for name in TABLES:
        with op.batch_alter_table(name) as batch_op:
            batch_op.add_column(
                sa.Column("updated_at", semestra.core.db.UTCDateTime(timezone=True), nullable=True)
            )
        table = sa.table(name, sa.column("updated_at", semestra.core.db.UTCDateTime(timezone=True)))
        op.execute(table.update().values(updated_at=now))
        with op.batch_alter_table(name) as batch_op:
            batch_op.alter_column(
                "updated_at",
                existing_type=semestra.core.db.UTCDateTime(timezone=True),
                nullable=False,
            )


def downgrade() -> None:
    for name in TABLES:
        with op.batch_alter_table(name) as batch_op:
            batch_op.drop_column("updated_at")
