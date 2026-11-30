"""agent: Sem no longer pauses at a limit of tool calls or model requests

Only the pause for a repeated call remains. Answers that paused at the old limit (reason
`tool_limit`) lose their `paused` block, and a turn waiting at it forgets the pause, so the
conversation reads as an ordinary one; the user just writes the next message.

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

OLD = "tool_limit"


def upgrade() -> None:
    conn = op.get_bind()
    messages = list(
        conn.execute(
            sa.text("SELECT id, content FROM agent_messages WHERE content LIKE :p"),
            {"p": f"%{OLD}%"},
        )
    )
    for row in messages:
        blocks = json.loads(row.content)
        kept = [b for b in blocks if not (b.get("type") == "paused" and b.get("reason") == OLD)]
        if len(kept) != len(blocks):
            conn.execute(
                sa.text("UPDATE agent_messages SET content = :c WHERE id = :i"),
                {"c": json.dumps(kept, ensure_ascii=False), "i": row.id},
            )
    sessions = list(
        conn.execute(
            sa.text("SELECT id, state FROM agent_sessions WHERE state LIKE :p"), {"p": f"%{OLD}%"}
        )
    )
    for row in sessions:
        state = json.loads(row.state)
        turn = state.get("turn")
        if isinstance(turn, dict) and turn.get("pause") == OLD:
            turn["pause"] = None
            conn.execute(
                sa.text("UPDATE agent_sessions SET state = :s WHERE id = :i"),
                {"s": json.dumps(state, ensure_ascii=False), "i": row.id},
            )


def downgrade() -> None:
    pass
