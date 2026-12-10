"""Running one capability for the assistant or an MCP client, and what a call gave (M12 §3.2).

`invoke` is the only way the loop, the cards (`decisions`) and MCP run a capability; tests
replace it here. `result_meta` is what the chat stores with every tool result.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import structlog
from pydantic import BaseModel
from starlette.datastructures import State

from semestra.core.capability import Capability, Surface, registry
from semestra.core.context import AuthInfo, Ctx, ScopeRef, run_after_commit
from semestra.core.errors import AppError, agent_hint
from semestra.modules.agent import display, history, tools
from semestra.modules.agent.models import AgentProposal
from semestra.modules.agent.runtime import agent_ctx

log = structlog.get_logger()

REJECTED = "The user rejected this action; it was not executed."
SKIPPED = "The user skipped this question without answering."
ASK_PENDING = "Waiting for the user's answer."
ASK_EXPIRED = "The question expired without an answer."


@dataclass
class Outcome:
    ok: bool
    payload: Any
    error_code: str | None = None
    citations: list[dict[str, Any]] = field(default_factory=lambda: [])
    ran: bool = True  # False for a rejected proposal or a skipped call: nothing was executed
    display: dict[str, Any] = field(default_factory=lambda: {})  # the chat's line (display.py)

    @property
    def content(self) -> str:
        return tools.serialize(self.payload)


def citations(payload: Any) -> list[dict[str, Any]]:
    """Results that quote files carry `citations: [{id, ...}]` (M07); the UI resolves
    `[[cite:<id>]]` markers against them."""
    raw = payload.get("citations") if isinstance(payload, dict) else None
    if not isinstance(raw, list):
        return []
    return [c for c in raw if isinstance(c, dict) and isinstance(c.get("id"), str)]  # pyright: ignore[reportUnknownVariableType]


def error_payload(exc: AppError) -> dict[str, Any]:
    """A failed call as the model reads it: the code, its params and, when one is registered, a
    hint on what to do next (`core.errors.agent_hints`)."""
    hint = agent_hint(exc.code)
    return {"error": {"code": exc.code, "params": exc.params, **({"hint": hint} if hint else {})}}


def error(code: str, *, ran: bool = True, **params: Any) -> Outcome:
    return Outcome(False, error_payload(AppError(code, **params)), code, ran=ran)


def result_meta(cap: Capability | None, outcome: Outcome) -> dict[str, Any]:
    """What the chat keeps with a tool result (the model never sees it): whether it worked,
    whether it is a change to the user's data (`write`, so that a failed one says so in the
    answer, not only a successful one) and whether it changed it (then the answer can no longer
    be regenerated)."""
    return {
        "ok": outcome.ok,
        "error_code": outcome.error_code,
        "write": bool(cap is not None and cap.effect != "read" and cap.changes_data),
        "changed": bool(outcome.ok and outcome.ran and cap is not None and cap.effect != "read"),
        "citations": outcome.citations,
        "display": outcome.display,
    }


async def settle_conflicts(
    ctx: Ctx,
    cap: Capability,
    args: dict[str, Any],
    keep: dict[str, bool],
    surface: Surface = "agent",
) -> None:
    """Records the user's choices on where a write meets what they have (Sem's card, an MCP
    form: conflict key → keep what is there), in the write's own transaction. Keys the
    capability does not report now are ignored."""
    if not keep or cap.conflicts is None or cap.resolve_conflicts is None:
        return
    inp = await registry.validate(ctx, cap, args, surface)
    known = {c.key for c in await ctx.call(cap.conflicts, inp)}
    chosen = {k: v for k, v in keep.items() if k in known}
    if chosen:
        await ctx.call(cap.resolve_conflicts, inp, chosen)


async def invoke(
    state: State,
    user_id: str,
    scope: ScopeRef | None,
    name: str,
    args: dict[str, Any],
    *,
    surface: Surface = "agent",
    auth: AuthInfo | None = None,
    changes: bool = False,
    before: Callable[[Ctx], Awaitable[None]] | None = None,
) -> Outcome:
    """Runs a capability in its own transaction as the agent (or MCP client), then dispatches
    its events so open pages refresh. `changes`: a write that runs without a card; its step
    shows what the card would have (before → after), worked out before it runs. `before`: what
    the user chose on an MCP form, recorded in the same transaction."""
    async with agent_ctx(state, user_id, scope=scope, actor=surface) as ctx:
        ctx.auth = auth
        try:
            card = await _card(ctx, name, args) if changes else {}
            if before is not None:
                await before(ctx)
            out = await registry.invoke(ctx, name, args, surface)
            await ctx.commit()
            payload = out.model_dump(mode="json") if isinstance(out, BaseModel) else out
            shown = await _display(ctx, name, args, payload) if surface == "agent" else {}
            if card.get("changes"):
                shown["changes"] = card["changes"]
            if isinstance(card.get("link"), dict):
                shown["link"] = card["link"]
        except AppError as exc:
            await ctx.rollback()
            return Outcome(False, error_payload(exc), exc.code)
        except Exception:
            # A bug in one capability fails that call, not the whole turn. The model is told it
            # is not its fault (the hint) and the id the log line carries, for the user to report.
            log.exception("agent_capability_failed", capability=name, request_id=ctx.request_id)
            await ctx.rollback()
            return error("common.internal", request_id=ctx.request_id)
    await run_after_commit(ctx)
    return Outcome(True, payload, citations=citations(payload), display=shown)


async def _card(ctx: Ctx, name: str, args: dict[str, Any]) -> dict[str, Any]:
    """What the confirmation card of this write would show. Wrong arguments fail as the call
    itself would; any other failure only leaves the step without its changes."""
    try:
        cap = registry.get(name)
        filled = await registry.with_context_args(ctx, cap, args)
        return await display.make_preview(ctx, cap, filled)
    except AppError:
        raise
    except Exception:
        log.exception("agent_display_failed", capability=name)
        return {}


async def _display(ctx: Ctx, name: str, args: dict[str, Any], payload: Any) -> dict[str, Any]:
    """The chat's names and counts for this call; a failure here never fails the call."""
    try:
        return await display.describe(ctx, name, args, payload)
    except Exception:
        log.exception("agent_display_failed", capability=name)
        return {}


def proposal_outcome(row: AgentProposal) -> Outcome:
    """What a decided proposal gave, as the tool's result."""
    shown = row.display or {}
    if row.status == "executed":
        return Outcome(True, row.result, citations=citations(row.result), display=shown)
    if row.status == "failed":
        code = row.error_code or "agent.interrupted"
        payload = row.result if row.result is not None else {"error": {"code": code, "params": {}}}
        return Outcome(False, payload, code, display=shown)
    if row.status == "rejected":
        message = (row.result or {}).get("message") if isinstance(row.result, dict) else None
        default = SKIPPED if row.capability == tools.ASK_USER else REJECTED
        return Outcome(True, {"rejected": True, "message": message or default}, ran=False)
    if row.capability == tools.ASK_USER:
        return Outcome(True, ASK_EXPIRED if row.status == "expired" else ASK_PENDING, ran=False)
    return Outcome(True, history.EXPIRED if row.status == "expired" else history.PENDING, ran=False)
