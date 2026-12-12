"""Confirmation cards (M12 §3.5): what a card shows, the user's decisions, and the results of
calls the conversation moved past. A decided card runs here, before the model goes on; the loop
then hands its outcome to the model (`loop._prepare`)."""

import asyncio
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import partial
from typing import Any

import structlog
from pydantic_ai.messages import ModelRequest, ToolCallPart, ToolReturnPart
from sqlalchemy import update
from starlette.datastructures import State

from semestra.core.capability import Capability, registry
from semestra.core.context import SyncCtx, run_after_commit
from semestra.core.errors import AppError
from semestra.modules.agent import calls, history, outcome, service, tools
from semestra.modules.agent.display import make_preview
from semestra.modules.agent.models import AgentCall, AgentMessage, AgentSession
from semestra.modules.agent.outcome import Outcome
from semestra.modules.agent.runtime import agent_ctx
from semestra.modules.agent.store import Event, call_event

log = structlog.get_logger()

CONTINUE_NOTE = "The user pressed Continue: carry on from where you stopped."


# --- what a card shows ------------------------------------------------------------------------


def edited(prop: AgentCall, called: dict[str, Any]) -> bool:
    """Whether the user changed the arguments on the card; the ones filled in from the
    conversation (the Program) do not count."""
    try:
        filled = registry.context_args(registry.get(prop.capability))
    except AppError:
        filled = {}
    return any(
        called.get(k) != v for k, v in prop.args.items() if k in called or k not in filled
    ) or any(k not in prop.args for k in called)


# --- calls the conversation moved past -----------------------------------------------------------


def close_calls(
    ctx: SyncCtx,
    session: AgentSession,
    open_calls: Sequence[ToolCallPart],
    rows: dict[str, AgentCall],
) -> tuple[ModelRequest, str]:
    """Gives the model a result for each open call, so the history stays valid when the
    conversation moves on: a decided card's outcome, else a placeholder (a card's decision
    arrives later as a note). A call that never ran or ended is recorded as interrupted.
    Returns the request and its row's id."""
    parts: list[ToolReturnPart] = []
    for c in open_calls:
        row = rows.get(c.tool_call_id)
        if row is None:
            result = outcome.error(calls.INTERRUPTED)
        else:
            calls.interrupt(ctx, row)
            result = calls.outcome(row, ctx.now)
        parts.append(ToolReturnPart(c.tool_name, result.content, tool_call_id=c.tool_call_id))
    request = ModelRequest(parts=parts)
    row = service.add_message(ctx, session, "tool", [], model_parts=history.dump(request))
    return request, row.id


def close_open_calls(ctx: SyncCtx, session: AgentSession) -> None:
    """Before a new user message: the calls of the last answer that still wait get a result."""
    rows = service.messages(ctx, session.id)
    stored = [m for m in map(history.load, rows) if m is not None]
    open_calls = history.open_calls(stored)
    if open_calls:
        last = calls.of_message(calls.of_session(ctx, session.id), calls.last_response(rows))
        close_calls(ctx, session, open_calls, last)


def open_cards(messages: Sequence[AgentMessage], session_calls: Iterable[AgentCall]) -> set[str]:
    """The rows of the last answer whose call the history has not answered yet: the cards a
    decision resumes. Any other card was moved past: the model got a placeholder for it, and its
    outcome reaches the model as a note (`tell_late`). Takes the rows its caller read; only those
    from the last answer on are parsed, as only they can answer its calls."""
    last = calls.last_response(messages)
    if last is None:
        return set()
    at = next(i for i in range(len(messages) - 1, -1, -1) if messages[i].id == last)
    tail = [m for m in map(history.load, messages[at:]) if m is not None]
    open_ids = {c.tool_call_id for c in history.open_calls(tail)}
    return {c.id for c in calls.of_message(session_calls, last).values() if c.call_id in open_ids}


def tell_late(ctx: SyncCtx, session: AgentSession, row: AgentCall, result: Outcome) -> AgentMessage:
    """A card the conversation moved past has ended: the model hears its outcome as a note,
    which the row points to (`note_id`). Always in the transaction that ends the card (`_record`
    for an outcome, `close_late_cards` for a cut-off one), so a card never ends untold."""
    note = history.late_note(
        row.capability,
        result.content,
        ok=result.ok,
        unknown=result.error_code == calls.INTERRUPTED,
    )
    added = service.add_message(ctx, session, "user", [{"type": "note", "text": note}])
    ctx.db.flush()
    ctx.db.execute(update(AgentCall).where(AgentCall.id == row.id).values(note_id=added.id))
    return added


def close_late_cards(
    ctx: SyncCtx,
    session: AgentSession,
    messages: Sequence[AgentMessage],
    session_calls: Sequence[AgentCall],
) -> list[AgentMessage]:
    """Before the model is asked (`loop._history_rows`, with the rows it read): a card decided
    after the conversation moved past it and cut off while it ran is recorded as interrupted,
    and the model told that it may have run. Returns the notes added, the newest rows. No
    decision runs meanwhile: it is part of a turn, and a conversation runs one turn at a time."""
    still_open = open_cards(messages, session_calls)
    notes: list[AgentMessage] = []
    for row in session_calls:
        if row.card and row.status in calls.OPEN and row.id not in still_open:
            result = calls.outcome(row, ctx.now)  # `agent.interrupted`
            calls.interrupt(ctx, row)
            notes.append(tell_late(ctx, session, row, result))
    return notes


# --- decisions ------------------------------------------------------------------------------


@dataclass
class Claimed:
    """Decisions checked and their cards taken (`claim`), ready to run (`run`)."""

    decisions: Sequence[Any]
    rows: list[AgentCall]
    caps: dict[str, Capability | None]  # None: a question (`ask_user`)
    previews: dict[str, dict[str, Any]]
    scope: Any
    message_ids: set[str]
    # The answer's cards the history has not answered (`open_cards`); any other is late. Holds
    # until the turn ends: the route keeps the conversation's slot, so nothing else answers them.
    open: set[str]


async def decide(
    state: State, user_id: str, session_id: str, decisions: Sequence[Any]
) -> tuple[list[Event], bool]:
    """`claim`, then `run`."""
    return await run(state, user_id, session_id, await claim(state, user_id, session_id, decisions))


async def claim(state: State, user_id: str, session_id: str, decisions: Sequence[Any]) -> Claimed:
    """Checks the user's decisions and takes their cards, so no other decision can run them. Quick
    and in the request: what is wrong with a decision (a card already decided, expired, edited
    arguments that do not validate) is its error response. The writes run in `run`, as part of
    the turn, which every client can follow."""
    async with agent_ctx(state, user_id, scope=None) as ctx:
        session, rows, still_open = await ctx.run(
            _claimed_rows, session_id, [d.proposal_id for d in decisions]
        )
        scope = service.scope_ref(session)
        for row in rows:
            calls.check_pending(row, ctx.now)
        cap_by_id = {r.id: _capability(r) for r in rows}
        for d, row in zip(decisions, rows, strict=True):
            _check_kind(d, row)
        # Edited arguments get a fresh preview, so the card shows what actually ran.
        edited_preview: dict[str, dict[str, Any]] = {}
        for d, row in zip(decisions, rows, strict=True):
            cap = cap_by_id[row.id]
            if d.decision == "edit" and cap is not None:
                if d.args is None:
                    raise AppError(
                        "common.validation", 422, errors=[{"loc": ["args"], "code": "missing"}]
                    )
                edited_preview[row.id] = await make_preview(ctx, cap, d.args)  # validates
        await ctx.run(_take, decisions, rows)
        await ctx.commit()
    return Claimed(
        decisions, rows, cap_by_id, edited_preview, scope, {r.message_id for r in rows}, still_open
    )


def _claimed_rows(
    ctx: SyncCtx, session_id: str, ids: list[str]
) -> tuple[AgentSession, list[AgentCall], set[str]]:
    session = service.get_session_row(ctx, session_id)
    if len(set(ids)) != len(ids):
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["decisions"], "code": "duplicate"}]
        )
    rows = [calls.get(ctx, session.id, i) for i in ids]
    if any(not r.card for r in rows):
        raise AppError("agent.proposal_not_pending", 409)
    return (
        session,
        rows,
        open_cards(service.messages(ctx, session.id), calls.of_session(ctx, session.id)),
    )


def _take(ctx: SyncCtx, decisions: Sequence[Any], rows: list[AgentCall]) -> None:
    for d, row in zip(decisions, rows, strict=True):
        calls.claim(ctx, row, reject=d.decision == "reject")


def _capability(row: AgentCall) -> Capability | None:
    return None if row.capability == tools.ASK_USER else registry.get(row.capability)


def _check_kind(d: Any, row: AgentCall) -> None:
    """A question takes an answer or a skip; a confirmation card anything but an answer."""
    question = row.capability == tools.ASK_USER
    if question and d.decision in ("approve", "edit"):
        raise AppError("common.validation", 422, errors=[{"loc": ["decision"], "code": "invalid"}])
    if d.decision == "answer" and (not question or not (d.answer or "").strip()):
        loc = "answer" if question else "decision"
        raise AppError("common.validation", 422, errors=[{"loc": [loc], "code": "invalid"}])


async def run(
    state: State, user_id: str, session_id: str, claimed: Claimed
) -> tuple[list[Event], bool]:
    """Runs the claimed decisions: an approved card runs now, so it shows its result at once.
    Returns the events to send and whether the model should go on (no card of the answer still
    waits). The model then gets the outcomes through `DeferredToolResults`, or as a note when the
    conversation had moved on before the decision (`_record`)."""
    decisions, rows, cap_by_id = claimed.decisions, claimed.rows, claimed.caps
    edited_preview, scope = claimed.previews, claimed.scope

    async def record(row: AgentCall, result: Outcome, args: dict[str, Any]) -> None:
        # Stored at once: if anything stops the rest, this card still shows what it did.
        # The write is committed: a client leaving now must not leave the card "interrupted".
        late = row.id not in claimed.open
        preview = edited_preview.get(row.id)
        await asyncio.shield(_record(state, user_id, session_id, row, result, args, preview, late))

    for d, row in zip(decisions, rows, strict=True):
        cap = cap_by_id[row.id]
        if d.decision == "answer":
            # `ran=False`: an answer changed no data (a late note must not say it did).
            await record(row, Outcome(True, {"answer": d.answer}, ran=False), row.args)
            continue
        if d.decision == "reject":
            text = outcome.SKIPPED if cap is None else outcome.REJECTED
            if d.reason:
                text += f" Their reason: {d.reason}"
            await record(
                row, Outcome(True, {"rejected": True, "message": text}, ran=False), row.args
            )
            continue
        args = d.args if d.decision == "edit" and d.args is not None else row.args
        settle = (
            partial(outcome.settle_conflicts, cap=cap, args=args, keep=d.keep)
            if cap is not None and d.keep
            else None
        )
        result = await outcome.invoke(state, user_id, scope, row.capability, args, before=settle)
        row.args = args
        await record(row, result, args)
        if d.remember and cap is not None and cap.effect == "write" and result.ok:
            async with agent_ctx(state, user_id, scope=None) as ctx:
                await ctx.run(service.remember_auto_approve, cap.name)
                await ctx.commit()
                await run_after_commit(ctx)

    async with agent_ctx(state, user_id, scope=None) as ctx:
        out, waiting = await ctx.run(_results, session_id, claimed)
    return out, not waiting


def _results(ctx: SyncCtx, session_id: str, claimed: Claimed) -> tuple[list[Event], bool]:
    """`run`'s end: the decided cards' rows, and whether a card of their answer still waits."""
    out = [call_event(calls.get(ctx, session_id, r.id), ctx) for r in claimed.rows]
    waiting = any(
        c.id in claimed.open
        and c.message_id in claimed.message_ids
        and c.status == "pending"
        and not calls.expired(c, ctx.now)
        for c in calls.of_session(ctx, session_id)
    )
    return out, waiting


async def _record(
    state: State,
    user_id: str,
    session_id: str,
    row: AgentCall,
    result: Outcome,
    args: dict[str, Any],
    preview: dict[str, Any] | None,
    late: bool,
) -> None:
    """Stores a decided card's outcome in its own transaction; for a card the conversation
    moved past (`late`), with the note that tells the model (`tell_late`)."""

    def write(ctx: SyncCtx) -> None:
        fresh = calls.get(ctx, session_id, row.id)
        calls.decided(ctx, fresh, result, args=args, preview=preview)
        if late:
            tell_late(ctx, service.get_session_row(ctx, session_id), fresh, result)

    async with agent_ctx(state, user_id, scope=None) as ctx:
        await ctx.run(write)
        await ctx.commit()


def _resumable(block: dict[str, Any]) -> bool:
    return block.get("type") == "paused" or (
        block.get("type") == "interrupted" and block.get("by") == "error"
    )


async def continue_turn(state: State, user_id: str, session_id: str) -> None:
    """Continue after a pause, or after an error cut the answer short: the counts start afresh
    and the model is told to go on."""

    def write(ctx: SyncCtx) -> None:
        session = service.get_session_row(ctx, session_id)
        last = service.answer_end(service.messages(ctx, session.id))
        if last is None or not any(_resumable(b) for b in last.content):
            raise AppError("agent.not_paused", 409)
        service.reset_turn(session)
        service.add_message(ctx, session, "user", [{"type": "note", "text": CONTINUE_NOTE}])

    async with agent_ctx(state, user_id, scope=None) as ctx:
        await ctx.run(write)
        await ctx.commit()
