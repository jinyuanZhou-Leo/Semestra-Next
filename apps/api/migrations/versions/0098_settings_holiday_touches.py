"""settings: holiday greetings and animations can be turned off

Revision ID: 0098
Revises: 0097
Create Date: 2026-12-04 21:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0098"
down_revision: str | Sequence[str] | None = "0097"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("settings_preferences", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("holiday_touches", sa.Boolean(), server_default=sa.true(), nullable=False)
        )


def downgrade() -> None:
    with op.batch_alter_table("settings_preferences", schema=None) as batch_op:
        batch_op.drop_column("holiday_touches")
