"""portability: credentials in backups

Revision ID: 0125
Revises: 0124
Create Date: 2026-12-27 18:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0125"
down_revision: str | Sequence[str] | None = "0124"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("portability_archives", sa.Column("sealed_credentials", sa.String()))
    op.add_column("portability_archives", sa.Column("opened_credentials", sa.String()))


def downgrade() -> None:
    op.drop_column("portability_archives", "opened_credentials")
    op.drop_column("portability_archives", "sealed_credentials")
