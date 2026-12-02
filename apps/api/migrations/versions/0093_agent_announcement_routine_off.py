"""agent: remember on the account that reading announcements was turned off

Before 2.10.0 reading new announcements for changed dates was an LMS account setting
(`read_announcements`); it is now a preset routine (0088). A user who had turned it off gets that
routine off on every Program bound to a learning platform, now (0088) and later: the choice is
kept on the account (`agent_preset_off`), and travels with backups. The old setting goes.

Revision ID: 0093
Revises: 0092
Create Date: 2026-12-02 06:00:00.000000

"""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0093"
down_revision: str | Sequence[str] | None = "0092"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = semestra.core.db.UTCDateTime(timezone=True)

preset_off = sa.table(
    "agent_preset_off",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("preset", sa.String),
    sa.column("created_at", DT),
)


def _data(raw: Any) -> dict[str, Any]:
    data = json.loads(raw) if isinstance(raw, str) else raw
    return dict(data or {})


def upgrade() -> None:
    op.create_table(
        "agent_preset_off",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("preset", sa.String(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["auth_users.id"],
            name=op.f("fk_agent_preset_off_user_id_auth_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_preset_off")),
    )
    op.create_index("ux_agent_preset_off", "agent_preset_off", ["user_id", "preset"], unique=True)
    op.create_index(
        op.f("ix_agent_preset_off_user_id"), "agent_preset_off", ["user_id"], unique=False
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
                preset_off.insert().values(
                    id=str(uuid.uuid7()),
                    user_id=user_id,
                    preset="announcement_changes",
                    created_at=now,
                )
            )
        conn.execute(
            sa.text("UPDATE settings_values SET data = :data WHERE id = :id"),
            {"data": json.dumps(data), "id": row_id},
        )


def downgrade() -> None:
    op.drop_index(op.f("ix_agent_preset_off_user_id"), table_name="agent_preset_off")
    op.drop_index("ux_agent_preset_off", table_name="agent_preset_off")
    op.drop_table("agent_preset_off")
