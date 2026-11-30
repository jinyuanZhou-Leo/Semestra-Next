"""Routines (M12 定时任务): a prompt Sem runs on its own at set times.

* A routine belongs to a Program; its schedule is wall-clock time in the Program's time zone
  (`routine_rules`). `next_run_at` is kept in UTC and recomputed on every save, after every run
  and when the Program's time zone changes.
* A tick every minute (`agent.routines.tick`) claims the due routines with one
  `UPDATE … RETURNING` (several processes never run one twice: the run's unique key is the
  routine and the time it was due), records a `running` run and queues `agent.routine.run`.
* A run is an ordinary turn in a new conversation: the same loop, tools, cards and auto-approve
  list as a conversation the user starts. Only the monthly AI limit differs (M06 §7.1): on
  schedule a run is background work (`current.background`), skipped at the limit and stopped by it
  at any request; "Run now" is the user's own, refused at the limit and otherwise run to its end.
* Each run's message carries the routine (who sent it, when) and the previous run's answer, so a
  prompt like "what is new since last time" works.
* Runs that fail are not retried (writes may already have been made); the next scheduled time
  runs as usual. A run missed while the server was down is made up once if it was due within
  `routine_rules.CATCH_UP`; older ones are recorded as missed.
"""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import and_, delete, func, select, update

from semestra.core.capability import Http, capability
from semestra.core.context import Ctx, run_after_commit, run_as_system
from semestra.core.errors import AppError, not_found
from semestra.core.events import Event, events
from semestra.core.jobs import JobCtx, enqueue, job_handler, periodic
from semestra.modules.agent import current, service
from semestra.modules.agent.models import (
    AgentMessage,
    AgentProposal,
    AgentRoutine,
    AgentRoutineRun,
)
from semestra.modules.agent.routine_rules import CATCH_UP, Schedule, next_run
from semestra.modules.agent.runtime import AgentRuntime, Claim, agent_ctx
from semestra.modules.agent.schemas import AgentScope, MessageReference

log = structlog.get_logger()

MAX_ENABLED = 10
TITLE_MAX = 80
PROMPT_MAX = 4000
# What of the previous run's answer the next run's message carries.
PREVIOUS_ANSWER_CHARS = 4000
RETENTION = timedelta(days=90)
# A run waits for one of the user's generation slots this long before it is skipped.
BUSY_RETRIES = 10
MAX_CATCH_UP_STEPS = 5000
STALE_RUN = timedelta(hours=2)
BUSY_WAIT = timedelta(minutes=1)

UPDATED = "agent.routine.updated"
FINISHED = "agent.routine.finished"

TAGS = ("agent",)
AGENT_AND_HTTP = ("agent", "http")
HTTP_ONLY = ("http",)

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)]
Prompt = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PROMPT_MAX)
]
RunStatus = Literal["running", "done", "waiting", "failed", "skipped", "missed"]

_PROMPT_HELP = (
    "What Sem should do each time, written so it stands on its own: it runs later in a new "
    "conversation without this one, so name courses and things instead of saying 'that course'."
)


# --- schemas --------------------------------------------------------------------------------


class RoutineRunOut(BaseModel):
    id: str
    routine_id: str
    scheduled_for: datetime
    manual: bool
    status: RunStatus = Field(
        description="`waiting`: it ran and Sem waits for the user to confirm a change"
    )
    reason: str | None = Field(description="Error code of a failed or skipped run")
    session_id: str | None
    unread: bool
    summary: str = Field(description="The start of Sem's answer")


class RoutineOut(BaseModel):
    id: str
    program_id: str
    title: str
    prompt: str
    references: list[MessageReference]
    schedule: Schedule
    enabled: bool
    next_run_at: datetime | None
    last_run: RoutineRunOut | None
    unread: int = Field(description="Runs whose conversation the user has not opened")
    created_at: datetime
    updated_at: datetime


class RoutineList(BaseModel):
    items: list[RoutineOut]


class RoutineRunList(BaseModel):
    items: list[RoutineRunOut]


class RoutineCreateInput(BaseModel):
    program_id: str = Field(min_length=1, max_length=64, description="Program it runs in")
    title: Title = Field(description="A short name, e.g. 'Weekday morning plan'")
    prompt: Prompt = Field(description=_PROMPT_HELP)
    references: list[MessageReference] = Field(
        default_factory=list,
        max_length=20,
        description="Skills, courses, terms and files picked in the input box (UI only)",
    )
    schedule: Schedule = Field(description="When it runs, in the Program's time zone")
    enabled: bool = Field(default=True, description="Whether it runs")


class RoutineUpdateInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    title: Title | None = Field(default=None, description="New name")
    prompt: Prompt | None = Field(default=None, description=_PROMPT_HELP)
    references: list[MessageReference] | None = Field(
        default=None, max_length=20, description="Replaces the references (UI only)"
    )
    schedule: Schedule | None = Field(default=None, description="New schedule")
    enabled: bool | None = Field(default=None, description="Turn it on or off")


class RoutineRef(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")


class RoutineListInput(BaseModel):
    program_id: str | None = Field(
        default=None, max_length=64, description="Only this Program's routines"
    )


class RoutineRunListInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    limit: int = Field(default=50, ge=1, le=100, description="How many, newest first")


class Deleted(BaseModel):
    deleted: bool


class RunStarted(BaseModel):
    run_id: str


# --- reading --------------------------------------------------------------------------------


async def _row(ctx: Ctx, routine_id: str) -> AgentRoutine:
    row = await ctx.db.get(AgentRoutine, routine_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found()
    return row


async def _zone(ctx: Ctx, program_id: str) -> ZoneInfo:
    from semestra.modules.academics import service as academics

    return ZoneInfo((await academics.get_program_row(ctx, program_id)).timezone)


def schedule_of(row: AgentRoutine) -> Schedule:
    return Schedule.model_validate(row.schedule)


async def _answer_text(ctx: Ctx, session_id: str) -> str:
    """The text of Sem's last answer in a conversation."""
    rows = (
        await ctx.db.scalars(
            select(AgentMessage)
            .where(AgentMessage.session_id == session_id, AgentMessage.role == "assistant")
            .order_by(AgentMessage.created_at.desc(), AgentMessage.id.desc())
            .limit(1)
        )
    ).all()
    if not rows:
        return ""
    parts = [b.get("text", "") for b in rows[0].content if b.get("type") == "text"]
    return "\n\n".join(p for p in parts if p).strip()


async def _waiting(ctx: Ctx, session_ids: list[str]) -> set[str]:
    if not session_ids:
        return set()
    return set(
        (
            await ctx.db.scalars(
                select(AgentProposal.session_id).where(
                    AgentProposal.session_id.in_(session_ids),
                    AgentProposal.status == "pending",
                    AgentProposal.created_at > ctx.now - timedelta(hours=24),
                )
            )
        ).all()
    )


async def _runs_out(ctx: Ctx, rows: list[AgentRoutineRun]) -> list[RoutineRunOut]:
    sessions = [r.session_id for r in rows if r.session_id]
    waiting = await _waiting(ctx, sessions)
    out: list[RoutineRunOut] = []
    for r in rows:
        status: RunStatus = r.status  # pyright: ignore[reportAssignmentType]
        if status == "done" and r.session_id in waiting:
            status = "waiting"
        summary = ""
        if r.session_id and r.status in ("done", "failed"):
            summary = (await _answer_text(ctx, r.session_id)).split("\n", 1)[0][:200]
        out.append(
            RoutineRunOut(
                id=r.id,
                routine_id=r.routine_id,
                scheduled_for=r.scheduled_for,
                manual=r.manual,
                status=status,
                reason=r.reason,
                session_id=r.session_id,
                unread=r.session_id is not None and r.seen_at is None and r.status != "running",
                summary=summary,
            )
        )
    return out


async def _out(ctx: Ctx, rows: list[AgentRoutine]) -> list[RoutineOut]:
    ids = [r.id for r in rows]
    unread: dict[str, int] = {}
    last: dict[str, AgentRoutineRun] = {}
    if ids:
        unread = {
            routine_id: count
            for routine_id, count in (
                await ctx.db.execute(
                    select(AgentRoutineRun.routine_id, func.count())
                    .where(
                        AgentRoutineRun.routine_id.in_(ids),
                        AgentRoutineRun.session_id.is_not(None),
                        AgentRoutineRun.seen_at.is_(None),
                        AgentRoutineRun.status != "running",
                    )
                    .group_by(AgentRoutineRun.routine_id)
                )
            ).all()
        }
        newest = (
            select(AgentRoutineRun.routine_id, func.max(AgentRoutineRun.created_at).label("at"))
            .where(AgentRoutineRun.routine_id.in_(ids))
            .group_by(AgentRoutineRun.routine_id)
            .subquery()
        )
        for run in await ctx.db.scalars(
            select(AgentRoutineRun).join(
                newest,
                and_(
                    AgentRoutineRun.routine_id == newest.c.routine_id,
                    AgentRoutineRun.created_at == newest.c.at,
                ),
            )
        ):
            last[run.routine_id] = run
    runs = await _runs_out(ctx, list(last.values()))
    by_routine = {r.routine_id: r for r in runs}
    return [
        RoutineOut(
            id=r.id,
            program_id=r.program_id,
            title=r.title,
            prompt=r.prompt,
            references=[MessageReference.model_validate(x) for x in r.references],
            schedule=schedule_of(r),
            enabled=r.enabled,
            next_run_at=r.next_run_at,
            last_run=by_routine.get(r.id),
            unread=unread.get(r.id, 0),
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
        for r in rows
    ]


async def routine_out(ctx: Ctx, row: AgentRoutine) -> RoutineOut:
    return (await _out(ctx, [row]))[0]


async def mark_seen(ctx: Ctx, session_id: str) -> None:
    """The user opened a run's conversation: it is no longer unread."""
    result = await ctx.db.execute(
        update(AgentRoutineRun)
        .where(
            AgentRoutineRun.user_id == ctx.user_id,
            AgentRoutineRun.session_id == session_id,
            AgentRoutineRun.seen_at.is_(None),
            AgentRoutineRun.status != "running",
        )
        .values(seen_at=ctx.now)
        .returning(AgentRoutineRun.routine_id)
    )
    for routine_id in {r for (r,) in result.all()}:
        await events.publish(ctx, UPDATED, {"routine_id": routine_id})


# --- writing --------------------------------------------------------------------------------


async def _check_limit(ctx: Ctx, program_id: str, *, besides: str | None = None) -> None:
    """At most `MAX_ENABLED` routines are on across the account. The error says how many of them
    are in other Programs, as the page lists one Program's."""
    rows = (
        (
            await ctx.db.execute(
                select(AgentRoutine.program_id).where(
                    AgentRoutine.user_id == ctx.user_id,
                    AgentRoutine.enabled.is_(True),
                    *([AgentRoutine.id != besides] if besides is not None else []),
                )
            )
        )
        .scalars()
        .all()
    )
    if len(rows) >= MAX_ENABLED:
        elsewhere = sum(1 for p in rows if p != program_id)
        raise AppError("agent.routine_limit", 409, limit=MAX_ENABLED, elsewhere=elsewhere)


async def _plan(ctx: Ctx, row: AgentRoutine) -> None:
    """Sets when it runs next; a `once` routine whose time has passed turns off."""
    if not row.enabled:
        row.next_run_at = None
        return
    row.next_run_at = next_run(schedule_of(row), await _zone(ctx, row.program_id), ctx.now)
    if row.next_run_at is None:
        row.enabled = False


def _check_once(schedule: Schedule, when: datetime | None) -> None:
    if schedule.kind == "once" and when is None:
        raise AppError(
            "common.validation",
            422,
            errors=[{"loc": ["schedule", "date"], "code": "routine_time_passed"}],
        )


async def check_create(ctx: Ctx, inp: RoutineCreateInput) -> None:
    from semestra.modules.academics import service as academics

    await academics.get_program_row(ctx, inp.program_id)
    if inp.enabled:
        await _check_limit(ctx, inp.program_id)
    if inp.enabled:
        _check_once(inp.schedule, next_run(inp.schedule, await _zone(ctx, inp.program_id), ctx.now))


async def check_update(ctx: Ctx, inp: RoutineUpdateInput) -> None:
    row = await _row(ctx, inp.id)
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if enabled and not row.enabled:
        await _check_limit(ctx, row.program_id, besides=row.id)
    if enabled and (inp.schedule is not None or inp.enabled):
        schedule = inp.schedule or schedule_of(row)
        _check_once(schedule, next_run(schedule, await _zone(ctx, row.program_id), ctx.now))


async def create(ctx: Ctx, inp: RoutineCreateInput) -> AgentRoutine:
    await check_create(ctx, inp)
    row = AgentRoutine(
        user_id=ctx.user_id,
        program_id=inp.program_id,
        title=inp.title,
        prompt=inp.prompt,
        references=[r.model_dump() for r in inp.references],
        schedule=inp.schedule.model_dump(mode="json"),
        enabled=inp.enabled,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    await _plan(ctx, row)
    ctx.db.add(row)
    await ctx.db.flush()
    await events.publish(ctx, UPDATED, {"routine_id": row.id})
    return row


async def update_routine(ctx: Ctx, inp: RoutineUpdateInput) -> AgentRoutine:
    await check_update(ctx, inp)
    row = await _row(ctx, inp.id)
    if inp.title is not None:
        row.title = inp.title
    if inp.prompt is not None:
        row.prompt = inp.prompt
        # References belong to the text they were picked in: a new text without new ones keeps
        # only those it still names.
        if inp.references is None:
            row.references = [
                r
                for r in row.references
                if f"{'/' if r.get('kind') == 'skill' else '@'}{r.get('label', '')}" in inp.prompt
            ]
    if inp.references is not None:
        row.references = [r.model_dump() for r in inp.references]
    if inp.schedule is not None:
        row.schedule = inp.schedule.model_dump(mode="json")
    if inp.enabled is not None:
        row.enabled = inp.enabled
    await _plan(ctx, row)
    row.updated_at = ctx.now
    await ctx.db.flush()
    await events.publish(ctx, UPDATED, {"routine_id": row.id})
    return row


async def delete_routine(ctx: Ctx, routine_id: str) -> None:
    row = await _row(ctx, routine_id)
    await ctx.db.delete(row)
    await ctx.db.flush()
    await events.publish(ctx, UPDATED, {"routine_id": routine_id, "deleted": True})


# --- previews (Sem's cards) -----------------------------------------------------------------


def _link(program_id: str, routine_id: str | None = None) -> dict[str, str]:
    to = f"/p/{program_id}/assistant/routines"
    return {"to": f"{to}/{routine_id}" if routine_id else to}


async def _next_change(ctx: Ctx, program_id: str, schedule: Schedule, enabled: bool) -> list[Any]:
    if not enabled:
        return []
    when = next_run(schedule, await _zone(ctx, program_id), ctx.now)
    return [{"field": "next_run_at", "after": when.isoformat()}] if when else []


async def preview_create(ctx: Ctx, inp: RoutineCreateInput) -> dict[str, Any]:
    changes: list[Any] = [
        {"field": "schedule", "after": inp.schedule.model_dump(mode="json")},
        *await _next_change(ctx, inp.program_id, inp.schedule, inp.enabled),
        {"field": "prompt", "after": inp.prompt},
    ]
    if not inp.enabled:
        changes.append({"field": "enabled", "after": False})
    return {"target": inp.title, "changes": changes, "link": _link(inp.program_id)}


async def preview_update(ctx: Ctx, inp: RoutineUpdateInput) -> dict[str, Any]:
    row = await _row(ctx, inp.id)
    old = schedule_of(row)
    changes: list[Any] = []
    if inp.title is not None and inp.title != row.title:
        changes.append({"field": "title", "before": row.title, "after": inp.title})
    if inp.schedule is not None and inp.schedule != old:
        changes.append(
            {
                "field": "schedule",
                "before": old.model_dump(mode="json"),
                "after": inp.schedule.model_dump(mode="json"),
            }
        )
    if inp.prompt is not None and inp.prompt != row.prompt:
        changes.append({"field": "prompt", "before": row.prompt, "after": inp.prompt})
    if inp.enabled is not None and inp.enabled != row.enabled:
        changes.append({"field": "enabled", "before": row.enabled, "after": inp.enabled})
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if inp.schedule is not None or inp.enabled:
        changes += await _next_change(ctx, row.program_id, inp.schedule or old, enabled)
    return {
        "target": inp.title or row.title,
        "changes": changes,
        "link": _link(row.program_id, row.id),
    }


async def preview_delete(ctx: Ctx, inp: RoutineRef) -> dict[str, Any]:
    row = await _row(ctx, inp.id)
    return {"target": row.title, "changes": [], "link": _link(row.program_id)}


# --- capabilities ---------------------------------------------------------------------------


@capability(
    name="agent.routine.list",
    summary="List the user's routines: prompts Sem runs on its own at set times.",
    description="""Each with its schedule (in the Program's time zone), whether it is on, when it
runs next and how its last run went.""",
    effect="read",
    http=Http("GET", "/agent/routines"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
)
async def routine_list(ctx: Ctx, inp: RoutineListInput) -> RoutineList:
    stmt = select(AgentRoutine).where(AgentRoutine.user_id == ctx.user_id)
    if inp.program_id:
        stmt = stmt.where(AgentRoutine.program_id == inp.program_id)
    rows = list(await ctx.db.scalars(stmt.order_by(AgentRoutine.created_at)))
    return RoutineList(items=await _out(ctx, rows))


@capability(
    name="agent.routine.get",
    summary="Get one routine.",
    description="Its prompt, schedule, next run and last run.",
    effect="read",
    http=Http("GET", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
)
async def routine_get(ctx: Ctx, inp: RoutineRef) -> RoutineOut:
    return await routine_out(ctx, await _row(ctx, inp.id))


@capability(
    name="agent.routine.create",
    summary="Create a routine: a prompt Sem runs on its own at set times, in a new "
    "conversation, notifying the user of the result.",
    description=f"""Use when the user wants Sem to do something later or regularly that needs
reading their data and thinking (a morning plan, a weekly review of grades and feedback, a check
before an exam). Not for a plain reminder: create a to-do with a due time instead. The prompt runs
without this conversation, so write it to stand on its own. Times are wall-clock in the
Program's time zone; once, daily, weekly on chosen days, or monthly on a day. At most
{MAX_ENABLED} routines can be on across all Programs.""",
    effect="write",
    http=Http("POST", "/agent/routines"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=preview_create,
    check=check_create,
    always_ask=True,
)
async def routine_create(ctx: Ctx, inp: RoutineCreateInput) -> RoutineOut:
    return await routine_out(ctx, await create(ctx, inp))


@capability(
    name="agent.routine.update",
    summary="Change a routine's name, prompt or schedule, or turn it on or off.",
    description="Only the fields sent are changed. Changes apply from its next run.",
    effect="write",
    http=Http("PATCH", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=preview_update,
    check=check_update,
    always_ask=True,
)
async def routine_update(ctx: Ctx, inp: RoutineUpdateInput) -> RoutineOut:
    return await routine_out(ctx, await update_routine(ctx, inp))


@capability(
    name="agent.routine.delete",
    summary="Delete a routine.",
    description="The conversations of its past runs are kept.",
    effect="destructive",
    http=Http("DELETE", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=preview_delete,
)
async def routine_delete(ctx: Ctx, inp: RoutineRef) -> Deleted:
    await delete_routine(ctx, inp.id)
    return Deleted(deleted=True)


@capability(
    name="agent.routine.run_list",
    summary="List a routine's runs.",
    description="Newest first, with skipped and missed runs.",
    effect="read",
    http=Http("GET", "/agent/routines/{id}/runs"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def run_list(ctx: Ctx, inp: RoutineRunListInput) -> RoutineRunList:
    await _row(ctx, inp.id)
    rows = list(
        await ctx.db.scalars(
            select(AgentRoutineRun)
            .where(AgentRoutineRun.routine_id == inp.id)
            .order_by(AgentRoutineRun.scheduled_for.desc(), AgentRoutineRun.created_at.desc())
            .limit(inp.limit)
        )
    )
    return RoutineRunList(items=await _runs_out(ctx, rows))


@capability(
    name="agent.routine.run_now",
    summary="Run a routine now.",
    description="""Its next scheduled run stays as it was. Refused with ai.usage_limit_reached
once the month's AI cost reached the user's limit; once started it runs to its end.""",
    effect="write",
    http=Http("POST", "/agent/routines/{id}:run"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def run_now(ctx: Ctx, inp: RoutineRef) -> RunStarted:
    row = await _row(ctx, inp.id)
    await _check_usage(ctx, background=False)
    run = AgentRoutineRun(
        user_id=ctx.user_id,
        routine_id=row.id,
        scheduled_for=ctx.now,
        manual=True,
        status="running",
        created_at=ctx.now,
    )
    ctx.db.add(run)
    await ctx.db.flush()
    await enqueue(ctx, RUN_JOB, RunPayload(run_id=run.id, background=False))
    await events.publish(ctx, UPDATED, {"routine_id": row.id})
    return RunStarted(run_id=run.id)


# --- scheduling -----------------------------------------------------------------------------

RUN_JOB = "agent.routine.run"

# Why a run did not start that is no fault of its own: turned off meanwhile, the month's limit,
# another of its runs still going, or the user's conversations all busy.
SKIP_CODES = frozenset(
    {"agent.routine_off", "ai.usage_limit_reached", "agent.routine_running", "agent.busy"}
)


class RunPayload(BaseModel):
    run_id: str
    background: bool = True
    # How many times it found the user's generation slots taken (they were chatting).
    waited: int = 0


class RunResult(BaseModel):
    status: str


def _latest_due(schedule: Schedule, zone: ZoneInfo, due: datetime, now: datetime) -> datetime:
    """The last time the schedule was due by `now`, from `due` on: after a while away, the run
    to make up is the most recent one."""
    latest = due
    for _ in range(MAX_CATCH_UP_STEPS):
        following = next_run(schedule, zone, latest)
        if following is None or following > now:
            break
        latest = following
    return latest


async def _take(ctx: Ctx, routine_id: str) -> None:
    """Runs a due routine: moves it to its next time (only if no one else did, so two ticks never
    take it twice) and records the run. After a while away only the most recent due time runs,
    when it is no more than `CATCH_UP` late; the ones before it are recorded once as missed. A
    run is skipped while the routine's previous one still goes."""
    row = await ctx.db.get(AgentRoutine, routine_id)
    if row is None or not row.enabled or row.next_run_at is None or row.next_run_at > ctx.now:
        return
    due = row.next_run_at
    schedule, zone = schedule_of(row), await _zone(ctx, row.program_id)
    following = next_run(schedule, zone, ctx.now)
    taken = await ctx.db.execute(
        update(AgentRoutine)
        .where(AgentRoutine.id == row.id, AgentRoutine.next_run_at == due)
        .values(next_run_at=following, enabled=following is not None)
        .returning(AgentRoutine.id)
        .execution_options(synchronize_session=False)
    )
    if taken.first() is None:
        return
    latest = _latest_due(schedule, zone, due, ctx.now)
    busy = await ctx.db.scalar(
        select(AgentRoutineRun.id).where(
            AgentRoutineRun.routine_id == row.id, AgentRoutineRun.status == "running"
        )
    )
    status, reason = "running", None
    if ctx.now - latest > CATCH_UP:
        status = "missed"
    elif busy is not None:
        status, reason = "skipped", "agent.routine_running"

    def record(when: datetime, status: str, reason: str | None) -> AgentRoutineRun:
        run = AgentRoutineRun(
            user_id=row.user_id,
            routine_id=row.id,
            scheduled_for=when,
            manual=False,
            status=status,
            reason=reason,
            created_at=ctx.now,
        )
        ctx.db.add(run)
        return run

    if latest != due and status != "missed":
        record(due, "missed", None)
    run = record(latest, status, reason)
    await ctx.db.flush()
    if status == "running":
        await enqueue(ctx, RUN_JOB, RunPayload(run_id=run.id))
    await events.publish(ctx, UPDATED, {"routine_id": row.id})


@periodic("agent.routines.tick", every=timedelta(minutes=1), first_after=timedelta(seconds=10))
async def tick(ctx: Ctx) -> None:
    # A turn ends well within this; a run still "running" after it was cut off by a restart.
    stale = (
        await ctx.db.execute(
            select(AgentRoutineRun.id, AgentRoutineRun.user_id).where(
                AgentRoutineRun.status == "running",
                AgentRoutineRun.created_at < ctx.now - STALE_RUN,
            )
        )
    ).all()
    due = (
        await ctx.db.execute(
            select(AgentRoutine.id, AgentRoutine.user_id).where(
                AgentRoutine.enabled.is_(True), AgentRoutine.next_run_at <= ctx.now
            )
        )
    ).all()
    await ctx.db.rollback()  # no read transaction left open while each one is taken
    for run_id, user_id in stale:
        await _record(ctx.state, user_id, run_id, "failed", "agent.interrupted")
    for routine_id, user_id in due:
        try:
            await run_as_system(ctx.state, user_id, lambda c, r=routine_id: _take(c, r))
        except Exception:
            log.exception("agent.routine.take_failed", routine_id=routine_id)


@periodic("agent.routines.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=5))
async def cleanup(ctx: Ctx) -> None:
    """Runs are kept for 90 days; their conversations stay like any other."""
    await ctx.db.execute(
        delete(AgentRoutineRun).where(AgentRoutineRun.created_at < ctx.now - RETENTION)
    )


@events.subscribe("academics.program.updated")
async def on_program_updated(ctx: Ctx, event: Event) -> None:
    """Times are wall-clock in the Program's time zone: a new zone moves the next run."""
    if "timezone" not in (event.data.get("fields") or []):
        return
    rows = await ctx.db.scalars(
        select(AgentRoutine).where(
            AgentRoutine.program_id == event.data["program_id"], AgentRoutine.enabled.is_(True)
        )
    )
    for row in rows:
        await _plan(ctx, row)
        await events.publish(ctx, UPDATED, {"routine_id": row.id})


# --- running --------------------------------------------------------------------------------


async def _finish(ctx: Ctx, run: AgentRoutineRun, status: str, reason: str | None) -> None:
    run.status = status
    run.reason = reason
    await events.publish(ctx, UPDATED, {"routine_id": run.routine_id})
    routine = await ctx.db.get(AgentRoutine, run.routine_id)
    if routine is None or status not in ("done", "failed") or run.session_id is None:
        return
    waiting = bool(await _waiting(ctx, [run.session_id]))
    await events.publish(
        ctx,
        FINISHED,
        {
            "routine_id": routine.id,
            "run_id": run.id,
            "title": routine.title,
            "program_id": routine.program_id,
            "session_id": run.session_id,
            "status": "waiting" if status == "done" and waiting else status,
            "reason": reason,
            "manual": run.manual,
            "summary": (await _answer_text(ctx, run.session_id))[:400],
        },
    )


async def _record(state: Any, user_id: str, run_id: str, status: str, reason: str | None) -> None:
    async def write(ctx: Ctx) -> None:
        run = await ctx.db.get(AgentRoutineRun, run_id)
        if run is not None:
            await _finish(ctx, run, status, reason)

    await run_as_system(state, user_id, write)


async def _previous(ctx: Ctx, routine_id: str, run_id: str) -> dict[str, Any] | None:
    """The last answer of this routine's previous run that finished, for "since last time"."""
    previous = await ctx.db.scalar(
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
    text = await _answer_text(ctx, previous.session_id)
    if not text:
        return None
    return {
        "type": "previous_run",
        "session_id": previous.session_id,
        "scheduled_for": previous.scheduled_for.isoformat(),
        "text": text[:PREVIOUS_ANSWER_CHARS],
    }


async def _check_usage(ctx: Ctx, *, background: bool) -> None:
    """Raises `ai.usage_limit_reached` while the month's AI cost is at the user's limit (M06
    §7.1)."""
    from semestra.modules.ai import usage_limit
    from semestra.modules.ai.resolve import try_resolve

    if (resolved := await try_resolve(ctx, "chat")) is not None:
        await usage_limit.check(ctx, resolved, background=background)


async def _open(ctx: Ctx, payload: RunPayload) -> str:
    """Opens the run's conversation with the routine's message; raises why it does not run."""
    run = await ctx.db.get(AgentRoutineRun, payload.run_id)
    if run is None:
        raise not_found()
    routine = await ctx.db.get(AgentRoutine, run.routine_id)
    if routine is None:
        raise AppError("agent.routine_off", 409)
    if not await ctx.state.agent.chat_available(ctx):
        raise AppError("ai.not_configured", 409, purpose="chat")
    # Before a conversation is opened for nothing (on schedule each request checks again).
    await _check_usage(ctx, background=payload.background)
    session = await service.create_session(ctx, AgentScope(program_id=routine.program_id))
    session.title = routine.title
    refs = [MessageReference.model_validate(r) for r in routine.references]
    try:
        skill_blocks, reference_blocks = await service.chip_blocks(ctx, session.id, refs)
    except AppError:
        # A skill picked then is not available now: the text still names it.
        skill_blocks, reference_blocks = await service.chip_blocks(
            ctx, session.id, [r for r in refs if r.kind != "skill"]
        )
    blocks: list[dict[str, Any]] = [
        {
            "type": "routine",
            "routine_id": routine.id,
            "title": routine.title,
            "scheduled_for": run.scheduled_for.isoformat(),
            "manual": run.manual,
        },
        *skill_blocks,
        {"type": "text", "text": routine.prompt},
        *reference_blocks,
    ]
    if (previous := await _previous(ctx, routine.id, run.id)) is not None:
        blocks.append(previous)
    service.add_message(ctx, session, "user", blocks)
    run.session_id = session.id
    await events.publish(ctx, UPDATED, {"routine_id": routine.id})
    return session.id


async def _turn(state: Any, claim: Claim) -> AsyncIterator[dict[str, str]]:
    from semestra.modules.agent import loop, store

    async with agent_ctx(state, claim.user_id, scope=None) as ctx:
        after = await service.last_message_id(ctx, claim.session_id)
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


async def _on_failure(ctx: Ctx, payload: RunPayload, job: Any) -> None:
    """The worker died or the job was cancelled: the run did not finish."""
    run = await ctx.db.get(AgentRoutineRun, payload.run_id)
    if run is not None and run.status == "running":
        await _finish(ctx, run, "failed", job.error_code or "common.internal")


async def _follow(state: Any, user_id: str, run_id: str, gen: Any) -> None:
    """Records how the run's turn ended, once it has."""
    await asyncio.shield(gen.task)
    error = _error_of(gen.items)
    await _record(state, user_id, run_id, "failed" if error else "done", error)


@job_handler(RUN_JOB, max_attempts=1, lane="background", listed=False, on_failure=_on_failure)
async def run_routine(ctx: JobCtx, payload: RunPayload) -> RunResult:
    """One run: a new conversation with the routine's message, then an ordinary turn. The job
    only starts the turn, like a message sent in the chat: the turn runs in the agent runtime
    and records the run when it ends, so a run never holds a background worker while the model
    answers. While the user's generation slots are taken, it tries again a minute later, before
    a conversation is opened. Each step writes in a transaction of its own (SQLite has one
    writer)."""
    state, user_id = ctx.state, ctx.user_id
    rt: AgentRuntime = state.agent
    if not rt.has_room(user_id):
        if payload.waited + 1 >= BUSY_RETRIES:
            await _record(state, user_id, payload.run_id, "skipped", "agent.busy")
            return RunResult(status="skipped")
        again = payload.model_copy(update={"waited": payload.waited + 1})
        await enqueue(ctx, RUN_JOB, again, run_after=ctx.now + BUSY_WAIT)
        return RunResult(status="waiting")
    try:
        async with agent_ctx(state, user_id, scope=None) as c:
            session_id = await _open(c, payload)
            # Claimed before the conversation is saved: no other turn can take it meanwhile.
            claim = rt.claim(user_id, session_id)
            try:
                await c.db.commit()
            except BaseException:
                claim.release()
                raise
        await run_after_commit(c)
    except AppError as exc:
        status = "skipped" if exc.code in SKIP_CODES else "failed"
        await _record(state, user_id, payload.run_id, status, exc.code)
        return RunResult(status=status)
    token = current.background.set(payload.background)
    try:
        gen = rt.start(claim, _turn(state, claim))
    finally:
        current.background.reset(token)
    rt.background(_follow(state, user_id, payload.run_id, gen))
    return RunResult(status="running")
