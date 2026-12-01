"""tasks: a to-do's place

Where a to-do happens (an exam's room, read from pasted text), as its own field rather than in
the notes, so reading a new room later changes only it (M05 §3).

Revision ID: 0089
Revises: 0088
Create Date: 2026-12-01 19:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0089"
down_revision: str | Sequence[str] | None = "0088"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.add_column(sa.Column("location", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("tasks_items") as batch:
        batch.drop_column("location")
