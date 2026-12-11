"""Confirmation cards (M12 §3.5): what a card shows, the user's decisions, and the results of
calls the conversation moved past. A decided card runs here, before the model goes on; the loop
then hands its outcome to the model (`loop._prepare`)."""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass
from functools import partial
from typing import Any

import structlog
from pydantic_ai.messages import ModelRequest, ToolCallPart, ToolReturnPart
from starlette.datastructures import State

from semestra.core.capability import Capability, registry
from semestra.core.context import SyncCtx, run_after_commit
from semestra.core.errors import AppError
from semestra.modules.agent import history, outcome, service, tools
from semestra.modules.agent.display import make_preview
from semestra.modules.agent.models import AgentProposal, AgentSession
from semestra.modules.agent.outcome import Outcome
from semestra.modules.agent.runtime import agent_ctx
from semestra.modules.agent.store import Event, result_event

log = structlog.get_logger()

CONTINUE_NOTE = "The user pressed Continue: carry on from where you stopped."


# --- what a card shows ------------------------------------------------------------------------


def edited(prop: AgentProposal, called: dict[str, Any]) -> bool:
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
    calls: Sequence[ToolCallPart],
    props: dict[str, AgentProposal],
) -> tuple[ModelRequest, str]:
    """Stores a result for each open call, so the history stays valid when the conversation
    moves on: a decided card's outcome, else a placeholder (its decision arrives as a note).
    Returns the request and its row's id."""
    parts: list[ToolReturnPart] = []
    blocks: list[dict[str, Any]] = []
    for c in calls:
        prop = props.get(c.tool_call_id)
        if prop is None:
            result = outcome.error("agent.interrupted")
        else:
            result = outcome.proposal_outcome(prop)
        part = ToolReturnPart(c.tool_name, result.content, tool_call_id=c.tool_call_id)
        parts.append(part)
        if prop is None or prop.status not in ("pending", "expired"):
            cap = service.capability(tools.capability_name(c.tool_name))
            part.metadata = outcome.result_meta(cap, result)
            blocks.append(history.result_block(part))
    request = ModelRequest(parts=parts)
    row = service.add_message(ctx, session, "tool", blocks, model_parts=history.dump(request))
    return request, row.id


def close_open_calls(ctx: SyncCtx, session: AgentSession) -> None:
    """Before a new user message: the calls of the last answer that still wait get a result."""
    rows = service.messages(ctx, session.id)
    stored = [m for m in map(history.load, rows) if m is not None]
    calls = history.open_calls(stored)
    if calls:
        props = history.open_proposals(rows, service.proposals(ctx, session.id))
        close_calls(ctx, session, calls, props)


# --- decisions ------------------------------------------------------------------------------


@dataclass
class Claimed:
    """Decisions checked and their cards taken (`claim`), ready to run (`run`)."""

    decisions: Sequence[Any]
    rows: list[AgentProposal]
    caps: dict[str, Capability | None]  # None: a question (`ask_user`)
    previews: dict[str, dict[str, Any]]
    scope: Any
    message_ids: set[str]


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
        session, rows = await ctx.run(_claimed_rows, session_id, [d.proposal_id for d in decisions])
        scope = service.scope_ref(session)
        for row in rows:
            if row.status == "expired":
                await ctx.commit()
            service.check_pending(row)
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
    return Claimed(decisions, rows, cap_by_id, edited_preview, scope, {r.message_id for r in rows})


def _claimed_rows(
    ctx: SyncCtx, session_id: str, ids: list[str]
) -> tuple[AgentSession, list[AgentProposal]]:
    session = service.get_session_row(ctx, session_id)
    if len(set(ids)) != len(ids):
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["decisions"], "code": "duplicate"}]
        )
    return session, [service.get_proposal(ctx, session.id, i) for i in ids]


def _take(ctx: SyncCtx, decisions: Sequence[Any], rows: list[AgentProposal]) -> None:
    for d, row in zip(decisions, rows, strict=True):
        service.claim_proposal(ctx, row, reject=d.decision == "reject")


def _capability(row: AgentProposal) -> Capability | None:
    return None if row.capability == tools.ASK_USER else registry.get(row.capability)


def _check_kind(d: Any, row: AgentProposal) -> None:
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
    conversation had moved on before the decision."""
    decisions, rows, cap_by_id = claimed.decisions, claimed.rows, claimed.caps
    edited_preview, scope, message_ids = claimed.previews, claimed.scope, claimed.message_ids
    out: list[Event] = []
    results: list[tuple[AgentProposal, Outcome]] = []
    for d, row in zip(decisions, rows, strict=True):
        cap = cap_by_id[row.id]
        if d.decision == "answer":
            # `ran=False`: an answer changed no data (a late note must not say it did).
            result = Outcome(True, {"answer": d.answer}, ran=False)
            results.append((row, result))
            await asyncio.shield(_record(state, user_id, session_id, row, result, "executed", None))
            continue
        if d.decision == "reject":
            text = outcome.SKIPPED if cap is None else outcome.REJECTED
            if d.reason:
                text += f" Their reason: {d.reason}"
            result = Outcome(True, {"rejected": True, "message": text}, ran=False)
            results.append((row, result))
            await asyncio.shield(_record(state, user_id, session_id, row, result, "rejected", None))
            continue
        args = d.args if d.decision == "edit" and d.args is not None else row.args
        settle = (
            partial(outcome.settle_conflicts, cap=cap, args=args, keep=d.keep)
            if cap is not None and d.keep
            else None
        )
        result = await outcome.invoke(state, user_id, scope, row.capability, args, before=settle)
        row.args = args
        status = "executed" if result.ok else "failed"
        results.append((row, result))
        # Stored at once: if anything stops the rest, this card still shows what it did.
        # The write is committed: a client leaving now must not leave the card "interrupted".
        await asyncio.shield(
            _record(state, user_id, session_id, row, result, status, edited_preview.get(row.id))
        )
        if d.remember and cap is not None and cap.effect == "write" and result.ok:
            async with agent_ctx(state, user_id, scope=None) as ctx:
                await ctx.run(service.remember_auto_approve, cap.name)
                await ctx.commit()
                await run_after_commit(ctx)

    async with agent_ctx(state, user_id, scope=None) as ctx:
        out, still_pending = await ctx.run(
            _results, session_id, results, cap_by_id, message_ids, out
        )
        await ctx.commit()
    return out, not still_pending


def _results(
    ctx: SyncCtx,
    session_id: str,
    results: list[tuple[AgentProposal, Outcome]],
    cap_by_id: dict[str, Capability | None],
    message_ids: set[str],
    out: list[Event],
) -> tuple[list[Event], list[AgentProposal]]:
    """`run`'s end: the events of the decided cards, and the cards of the answer still pending;
    a decision the conversation moved past becomes a note."""
    session = service.get_session_row(ctx, session_id)
    messages = service.messages(ctx, session.id)
    stored = [m for m in map(history.load, messages) if m is not None]
    open_ids = {c.tool_call_id for c in history.open_calls(stored)}
    props = history.open_proposals(messages, service.proposals(ctx, session.id))
    still_open = {p.id for p in props.values() if p.call_id in open_ids}
    for row, result in results:
        fresh = service.get_proposal(ctx, session.id, row.id)
        part = ToolReturnPart(
            tools.tool_name(row.capability),
            result.content,
            tool_call_id=row.call_id,
            metadata=outcome.result_meta(cap_by_id[row.id], result),
        )
        out += result_event(row.message_id, part)
        out.append(
            {"event": "proposal", "data": service.proposal_out(fresh).model_dump(mode="json")}
        )
        if row.id not in still_open:
            # The conversation moved on before this decision: the model hears it as a note.
            # `late` marks what ran here: regenerating or editing must not drop it silently.
            note = history.late_note(row.capability, result.content, not result.ok)
            late = {
                "capability": row.capability,
                "args": row.args,
                "ran": result.ran,
                "ok": result.ok,
            }
            service.add_message(
                ctx, session, "user", [{"type": "note", "text": note, "late": late}]
            )
    ctx.db.flush()
    still_pending = [
        p
        for p in service.proposals(ctx, session.id)
        if p.message_id in message_ids and p.status == "pending" and p.id in still_open
    ]
    return out, still_pending


async def _record(
    state: State,
    user_id: str,
    session_id: str,
    row: AgentProposal,
    result: Outcome,
    status: str,
    preview: dict[str, Any] | None,
) -> None:
    """Stores a decided card's outcome in its own transaction."""

    def write(ctx: SyncCtx) -> None:
        fresh = service.get_proposal(ctx, session_id, row.id)
        fresh.status = status
        fresh.args = row.args
        if preview is not None:
            fresh.preview = preview
        fresh.decided_at = ctx.now
        if status != "rejected":
            fresh.executed_at = ctx.now
        fresh.result = result.payload
        fresh.error_code = result.error_code
        fresh.display = result.display or None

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
