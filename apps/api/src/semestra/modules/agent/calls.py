"""One tool call of an answer (M12 §3.5): the row in `agent_calls` is the single record of what
the model asked for, whether it waits for the user's decision (a card) and what it did. The
chat, the stream, the regenerate and edit rules and resuming a run all read it; the model's own
copy of the call and its result stays in the messages' `model_parts`, which are replayed to it.

A row's status changes only through `move`, along `NEXT`:

    called ──► executed | failed                    a call that runs at once (a read, an
      │                                             auto-approved write, one the loop refused)
      └──► pending ──► executing ──► executed | failed     a card approved, edited or answered
              └──► rejected                                 a card rejected or skipped

What time and a lost turn make of a row is shown (`shown_status`), never written by a read:
a card pending longer than `TTL` has expired, and a call still `called` or `executing` while no
turn of its conversation runs was interrupted (the turn was stopped before it ran, or the server
stopped) and shows as failed with `agent.interrupted`. A decision on an expired card is refused;
the next message or Continue records the interruption (`decisions.close_calls`).
"""

from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic_ai.messages import ModelResponse, ToolCallPart, ToolReturnPart
from sqlalchemy import select, update

from semestra.core.capability import Capability, registry
from semestra.core.context import AnyCtx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.agent import history, shown, tools
from semestra.modules.agent.models import AgentCall, AgentMessage
from semestra.modules.agent.outcome import (
    ASK_EXPIRED,
    ASK_PENDING,
    REJECTED,
    SKIPPED,
    Outcome,
    citations,
)
from semestra.modules.agent.schemas import AgentCallOut, ShownStatus

CallStatus = Literal["called", "pending", "executing", "executed", "failed", "rejected"]

NEXT: dict[str, frozenset[str]] = {
    "called": frozenset({"pending", "executed", "failed"}),
    "pending": frozenset({"executing", "rejected"}),
    "executing": frozenset({"executed", "failed"}),
}
# Not done yet: running while a turn of the conversation runs, else interrupted.
OPEN = frozenset({"called", "executing"})

TTL = timedelta(hours=24)
INTERRUPTED = "agent.interrupted"

PENDING = "Waiting for the user's decision on the confirmation card; not executed yet."
EXPIRED = "The confirmation card expired without a decision; the action was not executed."


def move(ctx: SyncCtx, row: AgentCall, to: CallStatus, **values: Any) -> bool:
    """Moves the row from the status it was read with to `to`, setting `values`; False when its
    status changed meanwhile (another tab decided the card). Raises on a move `NEXT` does not
    allow: that is a bug, never the user's doing."""
    if to not in NEXT.get(row.status, frozenset()):
        raise ValueError(f"agent call {row.id}: {row.status} → {to} is not allowed")
    result = ctx.db.execute(
        update(AgentCall)
        .where(AgentCall.id == row.id, AgentCall.status == row.status)
        .values(status=to, **values)
    )
    return result.rowcount == 1  # pyright: ignore[reportAttributeAccessIssue]


# --- reading --------------------------------------------------------------------------------


def of_session(ctx: SyncCtx, session_id: str) -> list[AgentCall]:
    return list(
        ctx.db.scalars(
            select(AgentCall)
            .where(AgentCall.session_id == session_id, AgentCall.user_id == ctx.user_id)
            .order_by(AgentCall.created_at, AgentCall.message_id, AgentCall.position)
        ).all()
    )


def of_message(calls: Iterable[AgentCall], message_id: str | None) -> dict[str, AgentCall]:
    """The calls one response made, by call id (ids repeat across responses, never in one)."""
    return {c.call_id: c for c in calls if c.message_id == message_id}


def last_response(rows: Sequence[AgentMessage]) -> str | None:
    """The row of the conversation's last model response: the one whose calls may be open."""
    return next((r.id for r in reversed(rows) if isinstance(history.load(r), ModelResponse)), None)


def get(ctx: SyncCtx, session_id: str, call_id: str) -> AgentCall:
    from semestra.core.errors import not_found

    row = ctx.db.get(AgentCall, call_id)
    if row is None or row.user_id != ctx.user_id or row.session_id != session_id:
        raise not_found("proposal", call_id)
    return row


def belongs(calls: Iterable[AgentCall], message_ids: set[str]) -> list[AgentCall]:
    """The calls whose outcome belongs to these rows: made in them, unless a late decision's
    note told the model about it (then the note's answer holds what ran)."""
    return [
        c for c in calls if (c.note_id in message_ids if c.note_id else c.message_id in message_ids)
    ]


def expired(row: AgentCall, now: datetime) -> bool:
    return row.status == "pending" and row.created_at + TTL <= now


def shown_status(row: AgentCall, now: datetime, generating: bool) -> tuple[ShownStatus, str | None]:
    """The status and error code a reader gets (see the module doc)."""
    if expired(row, now):
        return "expired", row.error_code
    if row.status in OPEN and not generating:
        return "failed", INTERRUPTED
    return row.status, row.error_code  # pyright: ignore[reportReturnType]


def touched_data(row: AgentCall) -> bool:
    """Whether the call changed, or may have changed, the user's data: a card that ran (a failed
    write may have done part of it), a write that went through, or a write without an outcome
    (the stream was cut while it may have run)."""
    if row.capability == tools.ASK_USER:
        return False
    if row.card:
        return row.status in ("executed", "failed")
    cap = capability(row.capability)
    if cap is None or cap.effect == "read":
        return False
    return row.changed or row.status in OPEN


def applied(row: AgentCall) -> str | None:
    """A change that went through, as `capability(args)` (what an edited message notes)."""
    if not row.changed:
        return None
    return f"{row.capability}({tools.summarize_args(row.args or {})})"


def outcome(row: AgentCall, now: datetime) -> Outcome:
    """What a card gave, as the tool's result the model gets."""
    shown_ = row.display or {}
    status = "expired" if expired(row, now) else row.status
    if status == "executed":
        return Outcome(True, row.result, citations=citations(row.result), display=shown_)
    if status == "failed":
        code = row.error_code or INTERRUPTED
        payload = row.result if row.result is not None else {"error": {"code": code, "params": {}}}
        return Outcome(False, payload, code, display=shown_)
    if status == "rejected":
        message = (row.result or {}).get("message") if isinstance(row.result, dict) else None
        default = SKIPPED if row.capability == tools.ASK_USER else REJECTED
        return Outcome(True, {"rejected": True, "message": message or default}, ran=False)
    if row.capability == tools.ASK_USER:
        return Outcome(True, ASK_EXPIRED if status == "expired" else ASK_PENDING, ran=False)
    return Outcome(True, EXPIRED if status == "expired" else PENDING, ran=False)


def capability(name: str) -> Capability | None:
    try:
        return registry.get(name)
    except AppError:
        return None


def out(row: AgentCall, ctx: AnyCtx) -> AgentCallOut:
    cap = capability(row.capability)
    status, error_code = shown_status(row, ctx.now, ctx.state.agent.generating(row.session_id))
    return AgentCallOut(
        id=row.id,
        session_id=row.session_id,
        message_id=row.message_id,
        position=row.position,
        call_id=row.call_id,
        capability=row.capability,
        effect=cap.effect if cap else "read",
        args=row.args,
        card=row.card,
        input_schema=(shown.edit_schema(cap.input_model) if cap and status == "pending" else None),
        preview=shown.present(row.preview),
        status=status,
        error_code=error_code,
        write=row.write,
        changed=row.changed,
        result=row.result if row.card else None,
        display=shown.present(row.display),
        memory=row.memory,
        citations=row.citations or [],
        created_at=row.created_at,
        decided_at=row.decided_at,
        executed_at=row.executed_at,
    )


# --- writing --------------------------------------------------------------------------------


def create(
    ctx: SyncCtx, session_id: str, message_id: str, response: ModelResponse
) -> list[AgentCall]:
    """A `called` row for each tool call of a stored response."""
    rows: list[AgentCall] = []
    parts = [p for p in response.parts if isinstance(p, ToolCallPart)]
    for i, part in enumerate(parts):
        name = tools.capability_name(part.tool_name)
        cap = capability(name)
        row = AgentCall(
            user_id=ctx.user_id,
            session_id=session_id,
            message_id=message_id,
            position=i,
            call_id=part.tool_call_id,
            capability=name,
            args=history.args_of(part),
            status="called",
            write=bool(cap is not None and cap.effect != "read" and cap.changes_data),
            citations=[],
            created_at=ctx.now,
        )
        ctx.db.add(row)
        rows.append(row)
    return rows


def propose(
    ctx: SyncCtx, row: AgentCall, args: dict[str, Any], preview: dict[str, Any] | None
) -> None:
    """The call waits for the user: a card. Its arguments are the ones the card shows (filled
    in from the conversation); a question is a card too, but no write."""
    move(ctx, row, "pending", card=True, args=args, preview=preview)


def claim(ctx: SyncCtx, row: AgentCall, *, reject: bool) -> None:
    """Takes a pending card before its write runs, so a second decision (another tab, a retried
    request) cannot run it again. An approved one is `executing` until its outcome is stored."""
    to: CallStatus = "rejected" if reject else "executing"
    if row.status != "pending" or not move(ctx, row, to, decided_at=ctx.now):
        raise AppError("agent.proposal_not_pending", 409, current=row.status)


def check_pending(row: AgentCall, now: datetime) -> None:
    if expired(row, now):
        raise AppError("agent.proposal_expired", 410)
    if row.status != "pending":
        raise AppError("agent.proposal_not_pending", 409, current=row.status)


def decided(
    ctx: SyncCtx,
    row: AgentCall,
    result: Outcome,
    *,
    args: dict[str, Any],
    preview: dict[str, Any] | None,
) -> None:
    """Stores what a decided card did: executed or failed once it ran (or was answered),
    already rejected when it was claimed."""
    cap = None if row.capability == tools.ASK_USER else capability(row.capability)
    values: dict[str, Any] = {
        "args": args,
        "result": result.payload,
        "error_code": result.error_code,
        "display": result.display or None,
        "changed": bool(result.ok and result.ran and cap is not None and cap.effect != "read"),
        "citations": result.citations,
    }
    if preview is not None:
        values["preview"] = preview
    if row.status == "rejected":
        ctx.db.execute(update(AgentCall).where(AgentCall.id == row.id).values(**values))
        return
    to: CallStatus = "executed" if result.ok else "failed"
    move(ctx, row, to, executed_at=ctx.now, **values)


def interrupt(ctx: SyncCtx, row: AgentCall) -> None:
    """A call the conversation moved past before it ran or ended."""
    if row.status in OPEN:
        move(ctx, row, "failed", error_code=INTERRUPTED)


def finish(ctx: SyncCtx, row: AgentCall, part: ToolReturnPart) -> bool:
    """Stores the result a call that ran at once got; False when the row already has one (a
    decided card being resumed, a result stored as it arrived)."""
    if row.status != "called":
        return False
    fields = result_fields(part)
    to: CallStatus = "failed" if fields.pop("failed") else "executed"
    return move(ctx, row, to, executed_at=ctx.now, **fields)


def result_fields(part: ToolReturnPart) -> dict[str, Any]:
    """What the chat keeps of a result. Our tools put `ok`, `error_code`, `changed` and the uncut
    text (`full`) in the return's metadata, which the model never sees. A call Pydantic AI sent
    back to the model (bad arguments, a tool not found yet) has no metadata."""
    content = part.model_response_str(wrap_if_error=False)
    meta: dict[str, Any] = dict(part.metadata or {}) if isinstance(part.metadata, dict) else {}
    if part.outcome == "retried":
        cause = part.retry.cause if part.retry is not None else None
        # Rows stored before Pydantic AI 2.65 load without a cause.
        missing = cause in ("unknown_tool", "unavailable_tool") or (
            cause is None and ("Unknown tool" in content or "not available yet" in content)
        )
        meta = {"ok": False, "error_code": "common.not_found" if missing else "common.validation"}
    return {
        "failed": not meta.get("ok", True),
        "error_code": meta.get("error_code"),
        "changed": bool(meta.get("changed")),
        "display": meta.get("display") or None,
        "memory": meta.get("memory") or None,
        "citations": [c for c in meta.get("citations") or [] if isinstance(c, dict)],
        "full": meta.get("full") or None,
    }
