"""ai: prompt-cache writes on each usage row

`ai_usage_events.cache_write_tokens` is the part of `input_tokens` a call wrote to the provider's
prompt cache. Providers that bill writes (Anthropic: 1.25x the input price for five minutes, 2x
for an hour) charge it above the input price, so the cost estimate includes it, and comparing
reads with writes shows whether caching pays. Rows before this have none.

Revision ID: 0108
Revises: 0107
Create Date: 2026-12-06 15:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0108"
down_revision: str | Sequence[str] | None = "0107"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("ai_usage_events", sa.Column("cache_write_tokens", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("ai_usage_events", "cache_write_tokens")
