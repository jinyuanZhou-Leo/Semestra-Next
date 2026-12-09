"""agent: the model a conversation was switched to

`agent_sessions.model` holds `{provider_id, model}` when the user picked a model for the
conversation in the input box; null follows the AI settings' choice for Sem.

Revision ID: 0111
Revises: 0110
Create Date: 2026-12-09 23:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0111"
down_revision: str | Sequence[str] | None = "0110"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("agent_sessions", sa.Column("model", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("agent_sessions", "model")
