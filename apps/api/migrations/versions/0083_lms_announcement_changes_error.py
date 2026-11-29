"""lms: remember an announcement whose date changes could not be read

Reading what a new announcement changes (M09 §4.7) can fail: the model's error, the monthly AI
limit. The error code is kept on the announcement so the sync panel lists it and the user can
read it again or dismiss it, instead of it being lost.

Revision ID: 0083
Revises: 0081
Create Date: 2026-11-29 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0083"
down_revision: str | Sequence[str] | None = "0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.add_column(sa.Column("changes_error", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.drop_column("changes_error")
