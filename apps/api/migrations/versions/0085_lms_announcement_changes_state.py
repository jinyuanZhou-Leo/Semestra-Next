"""lms: remember an announcement whose date changes could not be read

Reading what a new announcement changes (M09 §4.7) can fail: the model's error, the monthly AI
limit. The announcement keeps where that stands (`changes_state`: failed, ignored, reading) and
the last error code, so the sync status lists it and the user can read it again or ignore it,
instead of it being lost.

Revision ID: 0085
Revises: 0084
Create Date: 2026-11-29 22:40:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0085"
down_revision: str | Sequence[str] | None = "0084"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.add_column(sa.Column("changes_state", sa.String(), nullable=True))
        batch.add_column(sa.Column("changes_error", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.drop_column("changes_error")
        batch.drop_column("changes_state")
