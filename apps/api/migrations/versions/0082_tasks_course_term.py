"""tasks: placeholder for a reverted data migration

The original 0082 rewrote the terms of existing tasks and was removed again the same day (#484),
but the hosted database had already run it and could not find its revision when upgrading. It
changed no schema, so nothing is left to do here: the revision only has to exist.

Revision ID: 0082
Revises: 0081
Create Date: 2026-11-29 16:00:00.000000

"""

from collections.abc import Sequence

# revision identifiers, used by Alembic.
revision: str = "0082"
down_revision: str | Sequence[str] | None = "0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
