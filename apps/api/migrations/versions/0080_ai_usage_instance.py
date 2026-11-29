"""ai: usage made with the server's own provider

`ai_usage_events.instance` marks a call made with the server's own provider (the operator's key):
it shows in the user's usage but stays outside the monthly limit (M06 §7.1). Earlier calls are
left counted.

Revision ID: 0080
Revises: 0079
Create Date: 2026-11-28 23:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0080"
down_revision: str | Sequence[str] | None = "0079"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("ai_usage_events") as batch:
        batch.add_column(
            sa.Column("instance", sa.Boolean(), nullable=False, server_default=sa.text("0"))
        )


def downgrade() -> None:
    with op.batch_alter_table("ai_usage_events") as batch:
        batch.drop_column("instance")
