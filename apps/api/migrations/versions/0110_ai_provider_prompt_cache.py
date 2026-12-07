"""ai: the conversation cache length belongs to the Anthropic provider

Sem's "How you chat" setting (`assistant.prompt_cache`, 5 minutes or an hour) only ever did
something with Anthropic, so it moves to the Anthropic provider's own settings
(`ai_providers.prompt_cache`). A user who chose the hour keeps it on each of their Anthropic
providers; the setting goes from `settings_values`.

Revision ID: 0110
Revises: 0109
Create Date: 2026-12-07 18:00:00

"""

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0110"
down_revision: str | Sequence[str] | None = "0109"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _load(raw: object) -> dict[str, object]:
    return json.loads(raw) if isinstance(raw, str) else dict(raw or {})  # type: ignore[arg-type]


def upgrade() -> None:
    op.add_column(
        "ai_providers",
        sa.Column("prompt_cache", sa.String(), nullable=False, server_default="5m"),
    )
    conn = op.get_bind()
    rows = conn.execute(
        sa.text("SELECT id, user_id, data FROM settings_values WHERE namespace = 'assistant'")
    ).all()
    for row_id, user_id, raw in rows:
        values = _load(raw)
        if "prompt_cache" not in values:
            continue
        if values.pop("prompt_cache") == "1h":
            conn.execute(
                sa.text(
                    "UPDATE ai_providers SET prompt_cache = '1h'"
                    " WHERE user_id = :u AND kind = 'anthropic'"
                ),
                {"u": user_id},
            )
        conn.execute(
            sa.text("UPDATE settings_values SET data = :d WHERE id = :id"),
            {"d": json.dumps(values), "id": row_id},
        )


def downgrade() -> None:
    with op.batch_alter_table("ai_providers") as batch:
        batch.drop_column("prompt_cache")
