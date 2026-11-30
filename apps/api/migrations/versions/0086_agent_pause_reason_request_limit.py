"""agent: the pause reason `tool_limit` is now `request_limit`

Sem no longer caps tool calls; the pause that remains is the cap on model requests per message.
Stored answers carry the reason in their `paused` block, and a turn waiting for a decision keeps
it in the session's `state.turn.pause`.

Revision ID: 0086
Revises: 0085
Create Date: 2026-11-30 04:00:00.000000

"""

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0086"
down_revision: str | Sequence[str] | None = "0085"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _rename(old: str, new: str) -> None:
    conn = op.get_bind()
    rows = list(
        conn.execute(
            sa.text("SELECT id, content FROM agent_messages WHERE content LIKE :p"),
            {"p": f"%{old}%"},
        )
    )
    for row in rows:
        blocks = json.loads(row.content)
        for b in blocks:
            if b.get("type") == "paused" and b.get("reason") == old:
                b["reason"] = new
        conn.execute(
            sa.text("UPDATE agent_messages SET content = :c WHERE id = :i"),
            {"c": json.dumps(blocks, ensure_ascii=False), "i": row.id},
        )
    for row in conn.execute(
        sa.text("SELECT id, state FROM agent_sessions WHERE state LIKE :p"), {"p": f"%{old}%"}
    ).fetchall():
        state = json.loads(row.state)
        turn = state.get("turn")
        if isinstance(turn, dict) and turn.get("pause") == old:
            turn["pause"] = new
            conn.execute(
                sa.text("UPDATE agent_sessions SET state = :s WHERE id = :i"),
                {"s": json.dumps(state, ensure_ascii=False), "i": row.id},
            )


def upgrade() -> None:
    _rename("tool_limit", "request_limit")


def downgrade() -> None:
    _rename("request_limit", "tool_limit")
