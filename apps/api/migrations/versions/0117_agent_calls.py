"""agent: one row per tool call (`agent_calls`) replaces the cards table and the call blocks

A Sem tool call was spread over the assistant row's `tool_call` block, the tool row's
`tool_result` block (and the `citation` blocks after it), an `agent_proposals` row when it needed
the user's decision, and a `late` mark on the note that reported a decision made after the
conversation moved on. Each call is now one `agent_calls` row (a card keeps its proposal's id, so
links and open cards still work); those blocks and the `late` marks are removed. What the model
sees (`model_parts`) is unchanged.

Pairing follows the rule the code used: a result answers the nearest earlier call with its id
that has none yet; a card is the one of the answer that made the call. A late note is matched to
the card of the same capability and arguments decided last before it (by time alone when no
such card has the mark's arguments). An `expired` card becomes `pending`:
expiry is now worked out from its age when it is read.

Revision ID: 0117
Revises: 0115
Create Date: 2026-12-11 17:00:00

"""

import json
import uuid
from collections import defaultdict
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

import semestra.core.db

revision: str = "0117"
down_revision: str | Sequence[str] | None = "0115"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = semestra.core.db.UTCDateTime(timezone=True)
STATUSES = "('called', 'pending', 'executing', 'executed', 'failed', 'rejected')"
ASK_USER = "ask_user"

calls = sa.table(
    "agent_calls",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("session_id", sa.String),
    sa.column("message_id", sa.String),
    sa.column("position", sa.Integer),
    sa.column("call_id", sa.String),
    sa.column("capability", sa.String),
    sa.column("args", sa.JSON),
    sa.column("card", sa.Boolean),
    sa.column("preview", sa.JSON),
    sa.column("status", sa.String),
    sa.column("error_code", sa.String),
    sa.column("write", sa.Boolean),
    sa.column("changed", sa.Boolean),
    sa.column("result", sa.JSON),
    sa.column("display", sa.JSON),
    sa.column("memory", sa.JSON),
    sa.column("citations", sa.JSON),
    sa.column("full", sa.String),
    sa.column("note_id", sa.String),
    sa.column("decided_at", sa.String),  # copied as stored
    sa.column("executed_at", sa.String),  # copied as stored
    sa.column("created_at", sa.String),  # copied as stored
)


def _json(raw: Any) -> Any:
    return json.loads(raw) if isinstance(raw, str) else raw


def _capability(name: str) -> str:
    return name.replace("__", ".")


def _citations(model_parts: Any) -> dict[str, list[dict[str, Any]]]:
    """The citations each result of a tool row carried, by call id (they ride in the returned
    part's metadata, which the model never sees)."""
    out: dict[str, list[dict[str, Any]]] = {}
    for message in _json(model_parts) or []:
        for part in message.get("parts", []):
            meta = part.get("metadata")
            if part.get("part_kind") == "tool-return" and isinstance(meta, dict):
                found = [c for c in meta.get("citations") or [] if isinstance(c, dict)]
                if found:
                    out[part.get("tool_call_id")] = found
    return out


def _create_table() -> None:
    op.create_table(
        "agent_calls",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("message_id", sa.String(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("call_id", sa.String(), nullable=False),
        sa.Column("capability", sa.String(), nullable=False),
        sa.Column("args", sa.JSON(), nullable=False),
        sa.Column("card", sa.Boolean(), nullable=False),
        sa.Column("preview", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column("write", sa.Boolean(), nullable=False),
        sa.Column("changed", sa.Boolean(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("display", sa.JSON(), nullable=True),
        sa.Column("memory", sa.JSON(), nullable=True),
        sa.Column("citations", sa.JSON(), nullable=False),
        sa.Column("full", sa.String(), nullable=True),
        sa.Column("note_id", sa.String(), nullable=True),
        sa.Column("decided_at", DT, nullable=True),
        sa.Column("executed_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.CheckConstraint(f"status IN {STATUSES}", name=op.f("ck_agent_calls_status")),
        sa.ForeignKeyConstraint(
            ["message_id"],
            ["agent_messages.id"],
            name=op.f("fk_agent_calls_message_id_agent_messages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["note_id"],
            ["agent_messages.id"],
            name=op.f("fk_agent_calls_note_id_agent_messages"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["agent_sessions.id"],
            name=op.f("fk_agent_calls_session_id_agent_sessions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["auth_users.id"],
            name=op.f("fk_agent_calls_user_id_auth_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_calls")),
    )
    op.create_index("ix_agent_calls_session", "agent_calls", ["session_id"], unique=False)
    op.create_index(op.f("ix_agent_calls_message_id"), "agent_calls", ["message_id"], unique=False)
    op.create_index(op.f("ix_agent_calls_user_id"), "agent_calls", ["user_id"], unique=False)
    op.create_index(op.f("ix_agent_calls_note_id"), "agent_calls", ["note_id"], unique=False)


class _Session:
    """One conversation's rows, rebuilt into calls."""

    def __init__(self, conn: sa.Connection, session_id: str) -> None:
        self.conn = conn
        self.messages = conn.execute(
            sa.text(
                "SELECT id, user_id, role, content, model_parts, created_at FROM agent_messages"
                " WHERE session_id = :s ORDER BY created_at, rowid"
            ),
            {"s": session_id},
        ).all()
        self.cards = {
            (p.message_id, p.call_id): p
            for p in conn.execute(
                sa.text("SELECT * FROM agent_proposals WHERE session_id = :s"), {"s": session_id}
            ).all()
        }
        self.session_id = session_id
        self.rows: list[dict[str, Any]] = []

    def _call(self, message: Any, position: int, block: dict[str, Any]) -> dict[str, Any]:
        card = self.cards.pop((message.id, block.get("id")), None)
        name = _capability(str(block.get("name") or ""))
        row: dict[str, Any] = {
            "id": str(uuid.uuid7()),
            "user_id": message.user_id,
            "session_id": self.session_id,
            "message_id": message.id,
            "position": position,
            "call_id": str(block.get("id") or ""),
            "capability": name,
            "args": block.get("args") or {},
            "card": False,
            "preview": None,
            "status": "called",
            "error_code": None,
            "write": False,
            "changed": False,
            "result": None,
            "display": None,
            "memory": None,
            "citations": [],
            "full": None,
            "note_id": None,
            "decided_at": None,
            "executed_at": None,
            "created_at": message.created_at,
        }
        if card is not None:
            self._card(row, card)
        return row

    def _card(self, row: dict[str, Any], card: Any) -> None:
        status = "pending" if card.status == "expired" else card.status
        question = card.capability == ASK_USER
        row.update(
            id=card.id,
            capability=card.capability,
            args=_json(card.args) or {},
            card=True,
            preview=_json(card.preview),
            status=status,
            error_code=card.error_code,
            write=not question,
            changed=status == "executed" and not question,
            result=_json(card.result),
            display=_json(card.display),
            decided_at=card.decided_at,
            executed_at=card.executed_at,
            created_at=card.created_at,
        )

    def _result(self, row: dict[str, Any], block: dict[str, Any], cited: list[Any]) -> None:
        if not row["card"]:
            row["status"] = "failed" if block.get("is_error") else "executed"
            row["error_code"] = block.get("error_code")
            row["write"] = bool(block.get("write") or block.get("changed"))
            row["changed"] = bool(block.get("changed"))
            row["display"] = block.get("display")
        row["display"] = row["display"] or block.get("display")
        row["memory"] = block.get("memory")
        row["full"] = block.get("full")
        row["citations"] = cited

    def rebuild(self) -> None:
        waiting: list[dict[str, Any]] = []
        notes: list[tuple[Any, list[dict[str, Any]]]] = []
        for message in self.messages:
            content = _json(message.content) or []
            if message.role == "assistant":
                blocks = [b for b in content if b.get("type") == "tool_call"]
                made = [self._call(message, i, b) for i, b in enumerate(blocks)]
                self.rows += made
                waiting += made
                kept = [b for b in content if b.get("type") != "tool_call"]
            elif message.role == "tool":
                cited = _citations(message.model_parts)
                for b in content:
                    if b.get("type") != "tool_result":
                        continue
                    at = next(
                        (
                            i
                            for i in range(len(waiting) - 1, -1, -1)
                            if waiting[i]["call_id"] == b.get("call_id")
                        ),
                        None,
                    )
                    if at is not None:
                        self._result(waiting.pop(at), b, cited.get(b.get("call_id"), []))
                kept = [b for b in content if b.get("type") not in ("tool_result", "citation")]
            else:
                late = [b for b in content if b.get("type") == "note" and b.get("late")]
                if late:
                    notes.append((message, [b["late"] for b in late]))
                kept = [
                    {k: v for k, v in b.items() if k != "late"} if b.get("type") == "note" else b
                    for b in content
                ]
            if kept != content:
                self.conn.execute(
                    sa.text("UPDATE agent_messages SET content = :c WHERE id = :id"),
                    {"c": json.dumps(kept, ensure_ascii=False), "id": message.id},
                )
        # Cards whose call block was missing (never in practice): kept, after the message's calls.
        by_message: defaultdict[str, int] = defaultdict(int)
        for r in self.rows:
            by_message[r["message_id"]] += 1
        for card in self.cards.values():
            message = next((m for m in self.messages if m.id == card.message_id), None)
            if message is None:
                continue
            row = self._call(message, by_message[message.id], {"id": card.call_id, "name": ""})
            self._card(row, card)
            by_message[message.id] += 1
            self.rows.append(row)
        for note, marks in notes:
            for mark in marks:
                found = [
                    r
                    for r in self.rows
                    if r["card"]
                    and r["note_id"] is None
                    and r["capability"] == mark.get("capability")
                    and r["decided_at"] is not None
                    and str(r["decided_at"]) <= str(note.created_at)
                ]
                # Two cards of one capability decided together: the mark's arguments tell them
                # apart; the time only when they do not.
                same = [r for r in found if r["args"] == (mark.get("args") or {})]
                if same or found:
                    max(same or found, key=lambda r: str(r["decided_at"]))["note_id"] = note.id
        if self.rows:
            self.conn.execute(calls.insert(), self.rows)


def upgrade() -> None:
    _create_table()
    conn = op.get_bind()
    for (session_id,) in conn.execute(sa.text("SELECT id FROM agent_sessions")).all():
        _Session(conn, session_id).rebuild()
    op.drop_index("ix_agent_proposals_session", table_name="agent_proposals")
    op.drop_index(op.f("ix_agent_proposals_message_id"), table_name="agent_proposals")
    op.drop_index(op.f("ix_agent_proposals_user_id"), table_name="agent_proposals")
    op.drop_table("agent_proposals")


def downgrade() -> None:
    """Back to the cards table and the call and result blocks. Citations and late marks are not
    put back: those turns lose their file quotes' links and count as not having changed data."""
    op.create_table(
        "agent_proposals",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("message_id", sa.String(), nullable=False),
        sa.Column("call_id", sa.String(), nullable=False),
        sa.Column("capability", sa.String(), nullable=False),
        sa.Column("args", sa.JSON(), nullable=False),
        sa.Column("preview", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column("display", sa.JSON(), nullable=True),
        sa.Column("decided_at", DT, nullable=True),
        sa.Column("executed_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.ForeignKeyConstraint(
            ["message_id"],
            ["agent_messages.id"],
            name=op.f("fk_agent_proposals_message_id_agent_messages"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["agent_sessions.id"],
            name=op.f("fk_agent_proposals_session_id_agent_sessions"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["auth_users.id"],
            name=op.f("fk_agent_proposals_user_id_auth_users"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_agent_proposals")),
    )
    op.create_index("ix_agent_proposals_session", "agent_proposals", ["session_id"], unique=False)
    op.create_index(
        op.f("ix_agent_proposals_message_id"), "agent_proposals", ["message_id"], unique=False
    )
    op.create_index(
        op.f("ix_agent_proposals_user_id"), "agent_proposals", ["user_id"], unique=False
    )
    conn = op.get_bind()
    conn.execute(
        sa.text(
            "INSERT INTO agent_proposals (id, session_id, message_id, call_id, capability, args,"
            " preview, status, result, error_code, display, decided_at, executed_at, created_at,"
            " user_id) SELECT id, session_id, message_id, call_id, capability, args, preview,"
            " status, result, error_code, display, decided_at, executed_at, created_at, user_id"
            " FROM agent_calls WHERE card AND status != 'called'"
        )
    )
    made: defaultdict[str, list[Any]] = defaultdict(list)
    for c in conn.execute(sa.text("SELECT * FROM agent_calls ORDER BY message_id, position")).all():
        made[c.message_id].append(c)
    for message_id, rows in made.items():
        raw = conn.execute(
            sa.text("SELECT content FROM agent_messages WHERE id = :id"), {"id": message_id}
        ).scalar()
        content = _json(raw) or []
        blocks = [
            {
                "type": "tool_call",
                "id": c.call_id,
                "name": c.capability.replace(".", "__"),
                "args": _json(c.args) or {},
            }
            for c in rows
        ]
        timing = [b for b in content if b.get("type") == "timing"]
        rest = [b for b in content if b.get("type") != "timing"]
        conn.execute(
            sa.text("UPDATE agent_messages SET content = :c WHERE id = :id"),
            {"c": json.dumps([*rest, *blocks, *timing], ensure_ascii=False), "id": message_id},
        )
    _restore_results(conn)
    op.drop_index(op.f("ix_agent_calls_note_id"), table_name="agent_calls")
    op.drop_index(op.f("ix_agent_calls_user_id"), table_name="agent_calls")
    op.drop_index(op.f("ix_agent_calls_message_id"), table_name="agent_calls")
    op.drop_index("ix_agent_calls_session", table_name="agent_calls")
    op.drop_table("agent_calls")


def _restore_results(conn: sa.Connection) -> None:
    """A `tool_result` block on the tool row that gave each finished call its result."""
    finished = conn.execute(
        sa.text(
            "SELECT c.*, m.created_at AS made_at FROM agent_calls c"
            " JOIN agent_messages m ON m.id = c.message_id"
            " WHERE c.status IN ('executed', 'failed')"
        )
    ).all()
    for c in finished:
        tools = conn.execute(
            sa.text(
                "SELECT id, content, model_parts FROM agent_messages WHERE session_id = :s"
                " AND role = 'tool' AND created_at >= :at ORDER BY created_at, rowid"
            ),
            {"s": c.session_id, "at": c.made_at},
        ).all()
        for t in tools:
            parts = [p for m in _json(t.model_parts) or [] for p in m.get("parts", [])]
            if not any(
                p.get("part_kind") == "tool-return" and p.get("tool_call_id") == c.call_id
                for p in parts
            ):
                continue
            block = {
                "type": "tool_result",
                "call_id": c.call_id,
                "name": c.capability.replace(".", "__"),
                "capability": c.capability,
                "is_error": c.status == "failed",
                "error_code": c.error_code,
                "changed": bool(c.changed),
                "write": bool(c.write),
                **({"display": _json(c.display)} if c.display else {}),
                **({"memory": _json(c.memory)} if c.memory else {}),
                **({"full": c.full} if c.full else {}),
            }
            content = [*(_json(t.content) or []), block]
            conn.execute(
                sa.text("UPDATE agent_messages SET content = :c WHERE id = :id"),
                {"c": json.dumps(content, ensure_ascii=False), "id": t.id},
            )
            break
