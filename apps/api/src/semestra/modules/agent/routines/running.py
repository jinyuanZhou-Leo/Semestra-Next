"""One run of a routine (M12 自动任务): it opens a new conversation with the routine's message
and has an ordinary turn there, then records how it ended (`states`).

The run's job only starts the turn, like a message sent in the chat: the turn runs in the agent
runtime and ends the run when it does (`_follow`), so a run never holds a background worker while
the model answers. Each step writes in a transaction of its own (SQLite has one writer).
"""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select

from semestra.core.capability import registry
from semestra.core.context import Ctx, SyncCtx, run_after_commit, run_as_system
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.jobs import JobCtx, enqueue, job_handler
from semestra.modules.agent import service, skills
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun, AgentSession
from semestra.modules.agent.routines import states, views
from semestra.modules.agent.routines.states import RunStatus
from semestra.modules.agent.runtime import AgentRuntime, Claim, agent_ctx
from semestra.modules.agent.schemas import AgentScope, MessageReference

RUN_JOB = "agent.routine.run"
# A run that ended with something to tell: M18 notifies the user when it failed or skipped what
# its permission does not allow (what it found is Sem's to tell, `agent.notification.send`).
FINISHED = "agent.routine.finished"
# What of the previous run's answer the next run's message carries.
PREVIOUS_ANSWER_CHARS = 4000
# A run waits for one of the user's generation slots this many times, a minute apart, before it
# is skipped.
BUSY_RETRIES = 10
BUSY_WAIT = timedelta(minutes=1)
# Why a run did not start that is no fault of its own: turned off meanwhile, the month's limit,
# another of its runs still going, or the user's conversations all busy.
SKIP_CODES = frozenset(
    {
        "agent.routine_off",
        "ai.usage_limit_reached",
        "ai.not_configured",
        "agent.routine_running",
        "agent.routine_daily_limit",
        "agent.busy",
    }
)


class RunPayload(BaseModel):
    run_id: str
    # How many times it found the user's generation slots taken (they were chatting).
    waited: int = 0


class RunResult(BaseModel):
    status: str


def queue(ctx: SyncCtx, run: AgentRoutineRun) -> None:
    """Queues the job that starts a run that is now `running`."""
    enqueue(ctx, RUN_JOB, RunPayload(run_id=run.id))


def start_now(
    ctx: SyncCtx, routine: AgentRoutine, trigger: list[dict[str, Any]] | None = None
) -> AgentRoutineRun:
    """A run the user starts ("Run now", or "Run again" with an earlier run's events): at once,
    unless the month's AI limit is reached."""
    check_usage(ctx)
    run = states.record(
        ctx, routine, "running", scheduled_for=ctx.now, manual=True, trigger=trigger
    )
    queue(ctx, run)
    return run


# --- how it ends ----------------------------------------------------------------------------


def finish(ctx: SyncCtx, run: AgentRoutineRun, status: RunStatus, reason: str | None) -> None:
    """Ends a running run as its turn ended (`done`, or `failed`/`skipped` with the error), read
    with the marks it holds (`states.outcome`)."""
    status, reason = states.outcome(run, status, reason)
    if status == "quiet":
        # Nothing to tell: not notified, and kept out of the conversations (still in the runs).
        run.seen_at = ctx.now
        if run.session_id is not None:
            session = ctx.db.get(AgentSession, run.session_id)
            if session is not None and session.archived_at is None:
                session.archived_at = ctx.now
                events.publish(ctx, "agent.session.updated", {"session_id": session.id})
    states.move(ctx, run, status, reason)
    routine = ctx.db.get(AgentRoutine, run.routine_id)
    if routine is None or status not in states.TOLD:
        return
    events.publish(
        ctx,
        FINISHED,
        {
            "routine_id": routine.id,
            "run_id": run.id,
            "title": routine.title,
            "program_id": routine.program_id,
            "session_id": run.session_id,
            "status": status,
            "reason": reason,
            "manual": run.manual,
            "skipped": bool(run.skipped),
        },
    )


async def end(state: Any, user_id: str, run_id: str, status: RunStatus, reason: str | None) -> None:
    """`finish`, in a transaction of its own, if the run is still going: a run found interrupted
    is not finished again by a turn ending later."""

    def write(ctx: SyncCtx) -> None:
        run = ctx.db.get(AgentRoutineRun, run_id)
        if run is not None and run.status == "running":
            finish(ctx, run, status, reason)

    await run_as_system(state, user_id, write)


def _on_failure(ctx: SyncCtx, payload: RunPayload, job: Any) -> None:
    """The worker died or the job was cancelled: the run did not finish."""
    run = ctx.db.get(AgentRoutineRun, payload.run_id)
    if run is not None and run.status == "running":
        finish(ctx, run, "failed", job.error_code or "common.internal")


# --- its conversation -----------------------------------------------------------------------


def _previous(ctx: SyncCtx, routine_id: str, run_id: str) -> dict[str, Any] | None:
    """The last answer of this routine's previous run that finished, for "since last time"."""
    previous = ctx.db.scalar(
        select(AgentRoutineRun)
        .where(
            AgentRoutineRun.routine_id == routine_id,
            AgentRoutineRun.status == "done",
            AgentRoutineRun.session_id.is_not(None),
            AgentRoutineRun.id != run_id,
        )
        .order_by(AgentRoutineRun.scheduled_for.desc())
        .limit(1)
    )
    if previous is None or previous.session_id is None:
        return None
    text = views.answer_text(ctx, previous.session_id)
    if not text:
        return None
    return {
        "type": "previous_run",
        "session_id": previous.session_id,
        "scheduled_for": previous.scheduled_for.isoformat(),
        "text": text[:PREVIOUS_ANSWER_CHARS],
    }


def check_usage(ctx: SyncCtx) -> None:
    """Raises `ai.usage_limit_reached` while the month's AI cost is at the user's limit (M06
    §7.1)."""
    from semestra.modules.ai import usage_limit

    if usage_limit.stops(ctx, "chat"):
        raise AppError("ai.usage_limit_reached", 429)


async def _open(ctx: Ctx, payload: RunPayload) -> str:
    """Opens the run's conversation with the routine's message; raises why it does not run."""
    run, routine = await ctx.run(_run_of, payload)
    if not await ctx.state.agent.chat_available(ctx):
        raise AppError("ai.not_configured", 409, purpose="chat")
    session = await ctx.run(_new_session, routine)
    refs = [MessageReference.model_validate(r) for r in routine.references]
    if any(r.kind == "skill" for r in refs):
        # A skill picked then that is not available now is left out, the others still come: the
        # text still names it.
        usable = {s.name for s in skills.visible_skills(await registry.available(ctx, "agent"))}
        refs = [r for r in refs if r.kind != "skill" or r.id in usable]
    skill_blocks, reference_blocks = await service.chip_blocks(ctx, session.id, refs)
    blocks: list[dict[str, Any]] = [
        {
            "type": "routine",
            "routine_id": routine.id,
            "title": routine.title,
            "scheduled_for": run.scheduled_for.isoformat(),
            "manual": run.manual,
            "permission": routine.permission,
        },
        *skill_blocks,
        {"type": "text", "text": routine.prompt},
        *reference_blocks,
    ]
    await ctx.run(_first_message, run, routine, session, blocks)
    return session.id


def _run_of(ctx: SyncCtx, payload: RunPayload) -> tuple[AgentRoutineRun, AgentRoutine]:
    run = ctx.db.get(AgentRoutineRun, payload.run_id)
    if run is None:
        raise not_found()
    routine = ctx.db.get(AgentRoutine, run.routine_id)
    if routine is None:
        raise AppError("agent.routine_off", 409)
    return run, routine


def _new_session(ctx: SyncCtx, routine: AgentRoutine) -> AgentSession:
    # Before a conversation is opened for nothing (each request checks again).
    check_usage(ctx)
    session = service.create_session(ctx, AgentScope(program_id=routine.program_id))
    session.title = routine.title
    return session


def _first_message(
    ctx: SyncCtx,
    run: AgentRoutineRun,
    routine: AgentRoutine,
    session: AgentSession,
    blocks: list[dict[str, Any]],
) -> None:
    if run.trigger is not None:
        # What happened is the run's subject; an earlier run was about other things.
        blocks.append({"type": "trigger", "items": run.trigger})
    elif (previous := _previous(ctx, routine.id, run.id)) is not None:
        blocks.append(previous)
    service.add_message(ctx, session, "user", blocks)
    run.session_id = session.id
    states.announce(ctx, routine.id)


async def _turn(state: Any, claim: Claim) -> AsyncIterator[dict[str, str]]:
    from semestra.modules.agent import loop, store

    async with agent_ctx(state, claim.user_id, scope=None) as ctx:
        after = await ctx.run(service.last_message_id, claim.session_id)
    yield store.sse(store.event("start", after=after))
    async for item in loop.generate(state, claim.user_id, claim.session_id, claim.cancel):
        yield store.sse(item)


def _error_of(items: list[dict[str, str]]) -> str | None:
    for item in items:
        if item.get("event") == "error":
            try:
                return str(json.loads(item.get("data") or "{}").get("code") or "common.internal")
            except ValueError:
                return "common.internal"
    return None


async def _follow(state: Any, user_id: str, run_id: str, gen: Any) -> None:
    """Records how the run's turn ended, once it has."""
    await asyncio.shield(gen.task)
    error = _error_of(gen.items)
    await end(state, user_id, run_id, "failed" if error else "done", error)


@job_handler(RUN_JOB, max_attempts=1, lane="background", listed=False, on_failure=_on_failure)
async def run_routine(ctx: JobCtx, payload: RunPayload) -> RunResult:
    """Starts a run's turn. While the user's generation slots are taken (they are chatting), it
    tries again a minute later, before a conversation is opened."""
    state, user_id = ctx.state, ctx.user_id
    rt: AgentRuntime = state.agent
    if not rt.has_room(user_id):
        if payload.waited + 1 >= BUSY_RETRIES:
            await end(state, user_id, payload.run_id, "skipped", "agent.busy")
            return RunResult(status="skipped")
        again = payload.model_copy(update={"waited": payload.waited + 1})
        await ctx.run(enqueue, RUN_JOB, again, run_after=ctx.now + BUSY_WAIT)
        return RunResult(status="waiting")
    try:
        async with agent_ctx(state, user_id, scope=None) as c:
            session_id = await _open(c, payload)
            # Claimed before the conversation is saved: no other turn can take it meanwhile.
            claim = rt.claim(user_id, session_id)
            try:
                await c.commit()
            except BaseException:
                claim.release()
                raise
        await run_after_commit(c)
    except AppError as exc:
        status: RunStatus = "skipped" if exc.code in SKIP_CODES else "failed"
        await end(state, user_id, payload.run_id, status, exc.code)
        return RunResult(status=status)
    gen = rt.start(claim, _turn(state, claim))
    rt.background(_follow(state, user_id, payload.run_id, gen))
    return RunResult(status="running")
