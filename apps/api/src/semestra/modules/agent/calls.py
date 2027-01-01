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
the next message or Continue records the interruption (`decisions.close_calls`; for a card the
conversation had moved past, `decisions.close_late_cards`, which also tells the model).
"""

from collections.abc import Iterable, Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import select, update

from semestra.core.capability import Capability, registry
from semestra.core.context import AnyCtx, SyncCtx
from semestra.core.errors import AppError, agent_hints
from semestra.modules.agent import shown, tools
from semestra.modules.agent.models import AgentCall, AgentMessage
from semestra.modules.agent.outcome import (
    ASK_EXPIRED,
    ASK_PENDING,
    REJECTED,
    SKIPPED,
    Outcome,
    chat_display,
    citations,
    error,
)
from semestra.modules.agent.schemas import AgentCallOut, ShownStatus

if TYPE_CHECKING:
    from pydantic_ai.messages import ModelResponse, ToolReturnPart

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
MAY_HAVE_RUN = "may have run: it was cut off before its outcome was stored"
LOST = (
    "This call ran and succeeded, but its result was lost before it reached you. Any change it "
    "made is saved, so do not repeat it; read the data again if you need the details."
)

agent_hints(
    {
        INTERRUPTED: "This call was cut off before its outcome was stored, so it may have run. If "
        "it changes data, read that data first to see whether the change took effect before "
        "making it again.",
    }
)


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


# A conversation's calls in the order they were made.
_ORDER = (AgentCall.created_at, AgentCall.message_id, AgentCall.position)


def of_session(ctx: SyncCtx, session_id: str) -> list[AgentCall]:
    return list(
        ctx.db.scalars(
            select(AgentCall)
            .where(AgentCall.session_id == session_id, AgentCall.user_id == ctx.user_id)
            .order_by(*_ORDER)
        ).all()
    )


def full_result(ctx: SyncCtx, session_id: str, call_id: str) -> tuple[str, str] | None:
    """The capability and uncut result of the conversation's latest call with this id that
    has one (ids can repeat across answers)."""
    row = ctx.db.execute(
        select(AgentCall.capability, AgentCall.full)
        .where(
            AgentCall.session_id == session_id,
            AgentCall.user_id == ctx.user_id,
            AgentCall.call_id == call_id,
            AgentCall.full.is_not(None),
        )
        .order_by(*(c.desc() for c in _ORDER))
        .limit(1)
    ).first()
    if row is None or row.full is None:
        return None
    return row.capability, row.full


def of_message(calls: Iterable[AgentCall], message_id: str | None) -> dict[str, AgentCall]:
    """The calls one response made, by call id (ids repeat across responses, never in one)."""
    return {c.call_id: c for c in calls if c.message_id == message_id}


def last_response(rows: Sequence[AgentMessage]) -> str | None:
    """The row of the conversation's last model response: the one whose calls may be open."""
    from pydantic_ai.messages import ModelResponse

    from semestra.modules.agent import history

    return next((r.id for r in reversed(rows) if isinstance(history.load(r), ModelResponse)), None)


def get(ctx: SyncCtx, session_id: str, call_id: str) -> AgentCall:
    from semestra.core.errors import not_found

    row = ctx.get_owned(AgentCall, call_id)
    if row is None or row.session_id != session_id:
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


def unknown(row: AgentCall) -> bool:
    """Whether the call may have run without its outcome being stored: it is still open (running,
    or cut off) or was recorded as interrupted (`interrupt`)."""
    return row.status in OPEN or (row.status == "failed" and row.error_code == INTERRUPTED)


def touched_data(row: AgentCall) -> bool:
    """Whether the call changed the user's data (a write that went through: `changed`, even if
    its capability was renamed since), or may have: a write without an outcome (`unknown`), card
    or not. A write that failed was rolled back (`outcome.invoke`), and a question changes
    nothing."""
    if row.changed:
        return True
    if not unknown(row) or row.capability == tools.ASK_USER:
        return False
    cap = capability(row.capability)
    return cap is not None and cap.effect != "read"


def applied(row: AgentCall) -> str | None:
    """A change that went through or may have (`touched_data`), as `capability(args)`: what an
    edited message notes."""
    if not touched_data(row):
        return None
    done = f"{row.capability}({tools.summarize_args(row.args or {})})"
    return done if row.changed else f"{done} ({MAY_HAVE_RUN})"


def outcome(row: AgentCall, now: datetime) -> Outcome:
    """What the call gave, as the tool's result the model gets when the history has none: a
    card's stored outcome (`decided`). A call that ran at once hands its result to the model in
    the next request, which keeps it (`store.Store.sync`); the row only says how it ended, so when
    the turn was cut off in between, the model hears that it ran (`LOST`). A call without an
    outcome (`unknown`) is `agent.interrupted`, whose hint says it may have run."""
    shown_ = row.display or {}
    if unknown(row):
        return replace(error(INTERRUPTED), display=shown_)
    status = "expired" if expired(row, now) else row.status
    if status == "executed" and not row.card:
        return Outcome(True, {"note": LOST}, display=shown_)
    if status == "executed":
        return Outcome(True, row.result, citations=citations(row.result), display=shown_)
    if status == "failed":
        if row.result is None:
            return replace(error(row.error_code or INTERRUPTED), display=shown_)
        return Outcome(False, row.result, row.error_code, display=shown_)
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
    from pydantic_ai.messages import ToolCallPart

    from semestra.modules.agent import history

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
        "display": chat_display(result) or None,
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
    """Stores what the result the model got tells (`result_fields`), whatever the row's status:
    the outcome of a call that ran at once, which ends it; and the uncut text when the model got
    it cut, which `read_tool_result` reads on in, a decided card's too (its outcome was stored by
    `decided`, but the cut is made only as the run hands it to the model). True when the call
    ended here; False when the row already had its outcome (a decided card being resumed, a
    result stored as it arrived)."""
    fields = result_fields(part)
    failed = fields.pop("failed")
    if row.status != "called":
        if fields["full"] is not None:
            ctx.db.execute(
                update(AgentCall)
                .where(AgentCall.id == row.id, AgentCall.full.is_(None))
                .values(full=fields["full"])
            )
        return False
    to: CallStatus = "failed" if failed else "executed"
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
