"""agent: remember on the account that reading announcements was turned off

Before 2.10.0 reading new announcements for changed dates was an LMS account setting
(`read_announcements`); it is now a preset routine (0088). A user who had turned it off gets that
routine off on every Program bound to a learning platform, now (0088) and later
(`agent_preferences.announcement_routine_off`, read when a Program is newly bound). The old
setting goes.

Revision ID: 0093
Revises: 0090
Create Date: 2026-12-02 06:00:00.000000

"""

import json
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.sqlite import insert

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0093"
down_revision: str | Sequence[str] | None = "0090"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


preferences = sa.table(
    "agent_preferences",
    sa.column("user_id", sa.String),
    sa.column("auto_approve", sa.JSON),
    sa.column("mcp_allow_destructive", sa.Boolean),
    sa.column("updated_at", semestra.core.db.UTCDateTime(timezone=True)),
    sa.column("announcement_routine_off", sa.Boolean),
)


def _data(raw: Any) -> dict[str, Any]:
    data = json.loads(raw) if isinstance(raw, str) else raw
    return dict(data or {})


def upgrade() -> None:
    with op.batch_alter_table("agent_preferences") as batch:
        batch.add_column(
            sa.Column(
                "announcement_routine_off",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            )
        )
    conn = op.get_bind()
    now = datetime.now(UTC)
    rows = conn.execute(
        sa.text(
            "SELECT id, user_id, data FROM settings_values "
            "WHERE namespace = 'lms' AND scope_type = 'account'"
        )
    ).all()
    for row_id, user_id, raw in rows:
        data = _data(raw)
        if "read_announcements" not in data:
            continue
        if data.pop("read_announcements") is False:
            conn.execute(
                insert(preferences)
                .values(
                    user_id=user_id,
                    auto_approve=[],
                    mcp_allow_destructive=False,
                    updated_at=now,
                    announcement_routine_off=True,
                )
                .on_conflict_do_update(
                    index_elements=["user_id"], set_={"announcement_routine_off": True}
                )
            )
        conn.execute(
            sa.text("UPDATE settings_values SET data = :data WHERE id = :id"),
            {"data": json.dumps(data), "id": row_id},
        )


def downgrade() -> None:
    with op.batch_alter_table("agent_preferences") as batch:
        batch.drop_column("announcement_routine_off")
