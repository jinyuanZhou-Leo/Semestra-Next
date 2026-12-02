"""Routines (M12 自动任务): a prompt Sem runs on its own at set times or when something happens.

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
* A routine on an event (`routine_rules.EventTrigger`) has no schedule: what happens is offered to
  it (`routine_events.offer`) and gathered in a `queued` run for `GATHER`; the tick then starts
  it like a scheduled one, at most `DAILY_RUNS` a day. Its message lists what happened instead
  of the previous answer; one about files waits, at most `FILE_WAIT`, until they are read
  (M07). "Run again" starts one of its runs again with the same events.
* Sem marks a run with nothing to tell (`agent.routine.quiet`): it is not notified, and its
  conversation is archived (still opened from the routine's runs).
"""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

import structlog
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import and_, delete, func, select, update

from semestra.core.capability import Http, capability
from semestra.core.context import Ctx, run_after_commit, run_as_system
from semestra.core.errors import AppError, not_found
from semestra.core.events import Event, events
from semestra.core.jobs import CoreJob, JobCtx, enqueue, job_handler, periodic
from semestra.modules.agent import current, service
from semestra.modules.agent.models import (
    AgentMessage,
    AgentPresetOff,
    AgentPresetOffer,
    AgentRoutine,
    AgentRoutineRun,
    AgentSession,
)
from semestra.modules.agent.presets import (
    ANNOUNCEMENT_PRESET,
    BY_ID,
    PresetId,
    PresetOut,
    preset_out,
)
from semestra.modules.agent.presets import PRESETS as ALL_PRESETS
from semestra.modules.agent.routine_rules import (
    CATCH_UP,
    DAILY_RUNS,
    FILE_WAIT,
    EventTrigger,
    Permission,
    Schedule,
    next_run,
)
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
# A run's turn is stopped after this long. Generous on purpose: what bounds a routine's cost is
# the user's monthly AI limit; this only ends a turn that would otherwise never stop.
RUN_TIME_LIMIT = timedelta(hours=1)
TIME_LIMIT = "agent.routine_time_limit"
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
RunStatus = Literal["queued", "running", "done", "quiet", "failed", "skipped", "missed"]

_PERMISSION_HELP = (
    "What its runs may do on their own: `read` only reads; `draft` also prepares imports the "
    "user reviews; `write` also changes data, never deletes; `all` may also delete. A run never "
    "asks: what this does not allow is not run, and the run lists it."
)

_PROMPT_HELP = (
    "What Sem should do each time, written so it stands on its own: it runs later in a new "
    "conversation without this one, so name courses and things instead of saying 'that course'."
)


# --- schemas --------------------------------------------------------------------------------


class TriggerItem(BaseModel):
    """Something that happened, for an event's run."""

    event: str = Field(description="The routine's event kind (`EventTrigger.kind`)")
    course_id: str | None
    course: str | None = Field(description="The course's short name when it happened")
    ref: str = Field(
        description="What it is: an LMS ref (`announcement:…`, `assignment:…`), a course file's "
        "item id, or a to-do's id"
    )
    title: str
    url: str = Field(description="Where it opens in the app")
    at: datetime


class RoutineRunOut(BaseModel):
    id: str
    routine_id: str
    scheduled_for: datetime
    manual: bool
    status: RunStatus = Field(
        description="`queued`: an event's run gathering what else happens before it starts; "
        "`quiet`: Sem found nothing to tell"
    )
    trigger: list[TriggerItem] | None = Field(description="What an event's run is about")
    reason: str | None = Field(description="Error code of a failed or skipped run")
    skipped: list[str] = Field(
        description="Capabilities the run wanted but the routine's permission does not allow"
    )
    session_id: str | None
    unread: bool
    summary: str = Field(description="The start of Sem's answer")


class RoutineOut(BaseModel):
    id: str
    program_id: str
    title: str
    prompt: str
    references: list[MessageReference]
    schedule: Schedule | None = Field(description="When it runs; null for an event's routine")
    event: EventTrigger | None = Field(description="What it runs on; null for a scheduled one")
    preset: PresetId | None = Field(description="The preset it was added from")
    permission: Permission = Field(description=_PERMISSION_HELP)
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
    schedule: Schedule | None = Field(
        default=None, description="When it runs, in the Program's time zone (or `event`)"
    )
    event: EventTrigger | None = Field(
        default=None, description="Or what it runs on: something that happens"
    )
    preset: PresetId | None = Field(
        default=None, description="The preset it is added from (agent.preset.list)"
    )
    permission: Permission = Field(default="draft", description=_PERMISSION_HELP)
    enabled: bool = Field(default=True, description="Whether it runs")

    @model_validator(mode="after")
    def _one_trigger(self) -> RoutineCreateInput:
        if (self.schedule is None) == (self.event is None):
            raise ValueError("give either schedule or event")
        return self


class RoutineUpdateInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    title: Title | None = Field(default=None, description="New name")
    prompt: Prompt | None = Field(default=None, description=_PROMPT_HELP)
    references: list[MessageReference] | None = Field(
        default=None, max_length=20, description="Replaces the references (UI only)"
    )
    schedule: Schedule | None = Field(
        default=None, description="New schedule (an event's routine becomes a scheduled one)"
    )
    event: EventTrigger | None = Field(
        default=None, description="New event (a scheduled routine becomes an event's one)"
    )
    permission: Permission | None = Field(default=None, description=_PERMISSION_HELP)
    enabled: bool | None = Field(default=None, description="Turn it on or off")

    @model_validator(mode="after")
    def _one_trigger(self) -> RoutineUpdateInput:
        if self.schedule is not None and self.event is not None:
            raise ValueError("give schedule or event, not both")
        return self


class RoutineRef(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")


class RoutineListInput(BaseModel):
    program_id: str | None = Field(
        default=None, max_length=64, description="Only this Program's routines"
    )


class RoutineRunListInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    limit: int = Field(default=50, ge=1, le=100, description="How many, newest first")


class RunRef(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Run id")


class QuietInput(BaseModel):
    pass


class Quiet(BaseModel):
    quiet: bool


class PresetList(BaseModel):
    items: list[PresetOut]


class PresetListInput(BaseModel):
    locale: Literal["en", "zh-CN"] | None = Field(
        default=None, description="The language to write them in; the user's own by default"
    )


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


def schedule_of(row: AgentRoutine) -> Schedule | None:
    return Schedule.model_validate(row.schedule) if row.schedule is not None else None


def event_of(row: AgentRoutine) -> EventTrigger | None:
    return EventTrigger.model_validate(row.event) if row.event is not None else None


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


async def _runs_out(ctx: Ctx, rows: list[AgentRoutineRun]) -> list[RoutineRunOut]:
    out: list[RoutineRunOut] = []
    for r in rows:
        summary = ""
        if r.session_id and r.status in ("done", "quiet", "failed"):
            summary = (await _answer_text(ctx, r.session_id)).split("\n", 1)[0][:200]
        out.append(
            RoutineRunOut(
                id=r.id,
                routine_id=r.routine_id,
                scheduled_for=r.scheduled_for,
                manual=r.manual,
                status=r.status,  # pyright: ignore[reportArgumentType]
                trigger=[TriggerItem.model_validate(i) for i in r.trigger]
                if r.trigger is not None
                else None,
                reason=r.reason,
                skipped=r.skipped or [],
                session_id=r.session_id,
                unread=r.session_id is not None
                and r.seen_at is None
                and r.status not in ("running", "quiet"),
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
                        AgentRoutineRun.status.not_in(("running", "quiet")),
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
            event=event_of(r),
            preset=r.preset,  # pyright: ignore[reportArgumentType]
            permission=r.permission,  # pyright: ignore[reportArgumentType]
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


async def _plan(ctx: Ctx, row: AgentRoutine, *, was_on: bool = False) -> None:
    """Sets when it runs next; a `once` routine whose time has passed turns off. One turned on
    (`was_on`: it was on before) starts looking at what happens from now."""
    if row.enabled and not was_on:
        row.armed_at = ctx.now
    schedule = schedule_of(row)
    if not row.enabled or schedule is None:
        row.next_run_at = None
        return
    row.next_run_at = next_run(schedule, await _zone(ctx, row.program_id), ctx.now)
    if row.next_run_at is None:
        row.enabled = False


def _check_once(schedule: Schedule, when: datetime | None) -> None:
    if schedule.kind == "once" and when is None:
        raise AppError(
            "common.validation",
            422,
            errors=[{"loc": ["schedule", "date"], "code": "routine_time_passed"}],
        )


async def _check_event(ctx: Ctx, program_id: str, event: EventTrigger) -> None:
    """The courses an event's routine names are the Program's."""
    from semestra.modules.academics import service as academics

    for course_id in event.course_ids or []:
        course = await academics.get_course_row(ctx, course_id)
        if course.program_id != program_id:
            raise not_found("course", course_id)


async def check_create(ctx: Ctx, inp: RoutineCreateInput) -> None:
    from semestra.modules.academics import service as academics

    await academics.get_program_row(ctx, inp.program_id)
    if inp.enabled:
        await _check_limit(ctx, inp.program_id)
    if inp.event is not None:
        await _check_event(ctx, inp.program_id, inp.event)
    if inp.enabled and inp.schedule is not None:
        _check_once(inp.schedule, next_run(inp.schedule, await _zone(ctx, inp.program_id), ctx.now))


async def check_update(ctx: Ctx, inp: RoutineUpdateInput) -> None:
    row = await _row(ctx, inp.id)
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if enabled and not row.enabled:
        await _check_limit(ctx, row.program_id, besides=row.id)
    if inp.event is not None:
        await _check_event(ctx, row.program_id, inp.event)
    schedule = inp.schedule or (schedule_of(row) if inp.event is None else None)
    if enabled and schedule is not None and (inp.schedule is not None or inp.enabled):
        _check_once(schedule, next_run(schedule, await _zone(ctx, row.program_id), ctx.now))


async def create(ctx: Ctx, inp: RoutineCreateInput) -> AgentRoutine:
    await check_create(ctx, inp)
    row = AgentRoutine(
        user_id=ctx.user_id,
        program_id=inp.program_id,
        title=inp.title,
        prompt=inp.prompt,
        references=[r.model_dump() for r in inp.references],
        schedule=inp.schedule.model_dump(mode="json") if inp.schedule is not None else None,
        event=inp.event.model_dump(mode="json") if inp.event is not None else None,
        preset=inp.preset,
        permission=inp.permission,
        enabled=inp.enabled,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    await _plan(ctx, row)
    ctx.db.add(row)
    await ctx.db.flush()
    await events.publish(ctx, UPDATED, {"routine_id": row.id})
    return row


@events.subscribe("lms.program.bound")
async def on_program_bound(ctx: Ctx, event: Event) -> None:
    """A Program newly bound to a learning platform gets the routine that finds what its
    announcements change (the preset `announcement_changes`), as reading them was on by default
    before it was a routine and as upgraded accounts got it (migration 0088): it is listed on the
    routines page, where it can be turned off or changed. Once per Program: one already added
    (even if turned off since) is left alone, and one the user deleted is not added again
    (`AgentPresetOffer`). It is added off when the user had turned reading announcements off
    (`AgentPresetOff`, migration 0093), no model can run it or the
    account's limit of routines on is reached."""
    from semestra.modules import ai

    if not event.data.get("added") or ctx.user is None:
        return
    program_id = str(event.data["program_id"])
    offered = await ctx.db.scalar(
        select(AgentPresetOffer.id).where(
            AgentPresetOffer.user_id == ctx.user_id,
            AgentPresetOffer.program_id == program_id,
            AgentPresetOffer.preset == ANNOUNCEMENT_PRESET,
        )
    )
    if offered is not None:
        return
    ctx.db.add(
        AgentPresetOffer(
            user_id=ctx.user_id,
            program_id=program_id,
            preset=ANNOUNCEMENT_PRESET,
            created_at=ctx.now,
        )
    )
    preset = preset_out(BY_ID[ANNOUNCEMENT_PRESET], ctx.user.locale or ctx.locale)
    # Off for a user who had turned reading announcements off before it was a routine; else on
    # only when it can run: with a model to run it and a free place among the routines on.
    turned_off = await ctx.db.scalar(
        select(AgentPresetOff.id).where(
            AgentPresetOff.user_id == ctx.user_id, AgentPresetOff.preset == ANNOUNCEMENT_PRESET
        )
    )
    enabled = turned_off is None and await ai.available(ctx, "chat")
    if enabled:
        try:
            await _check_limit(ctx, program_id)
        except AppError:
            enabled = False
    await create(
        ctx,
        RoutineCreateInput(
            program_id=program_id,
            title=preset.title,
            prompt=preset.prompt,
            references=preset.references,
            event=preset.event,
            preset=preset.id,
            permission=preset.permission,
            enabled=enabled,
        ),
    )


async def update_routine(ctx: Ctx, inp: RoutineUpdateInput) -> AgentRoutine:
    await check_update(ctx, inp)
    row = await _row(ctx, inp.id)
    was_on = row.enabled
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
        row.schedule, row.event = inp.schedule.model_dump(mode="json"), None
    if inp.event is not None:
        before = event_of(row)
        row.event, row.schedule = inp.event.model_dump(mode="json"), None
        # Another kind of event, or another lead, looks at what happens from now.
        if before is None or (before.kind, before.lead) != (inp.event.kind, inp.event.lead):
            was_on = False
    if inp.permission is not None:
        row.permission = inp.permission
    if inp.enabled is not None:
        row.enabled = inp.enabled
    await _plan(ctx, row, was_on=was_on)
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


async def _next_change(
    ctx: Ctx, program_id: str, schedule: Schedule | None, enabled: bool
) -> list[Any]:
    if not enabled or schedule is None:
        return []
    when = next_run(schedule, await _zone(ctx, program_id), ctx.now)
    return [{"field": "next_run_at", "after": when.isoformat()}] if when else []


async def _event_value(ctx: Ctx, event: EventTrigger) -> dict[str, Any]:
    """An event as the card shows it: with the courses' names."""
    from semestra.modules.academics import service as academics

    names: list[str] = []
    for course_id in event.course_ids or []:
        course = await academics.get_course_row(ctx, course_id)
        names.append(course.alias or course.code or course.title)
    return {**event.model_dump(mode="json"), "courses": names}


async def _trigger_change(
    ctx: Ctx, schedule: Schedule | None, event: EventTrigger | None
) -> dict[str, Any]:
    if schedule is not None:
        return {"field": "schedule", "after": schedule.model_dump(mode="json")}
    assert event is not None
    return {"field": "event", "after": await _event_value(ctx, event)}


async def preview_create(ctx: Ctx, inp: RoutineCreateInput) -> dict[str, Any]:
    changes: list[Any] = [
        await _trigger_change(ctx, inp.schedule, inp.event),
        *await _next_change(ctx, inp.program_id, inp.schedule, inp.enabled),
        {"field": "prompt", "after": inp.prompt},
        {"field": "permission", "after": inp.permission},
    ]
    if not inp.enabled:
        changes.append({"field": "enabled", "after": False})
    return {"target": inp.title, "changes": changes, "link": _link(inp.program_id)}


async def preview_update(ctx: Ctx, inp: RoutineUpdateInput) -> dict[str, Any]:
    row = await _row(ctx, inp.id)
    old, old_event = schedule_of(row), event_of(row)
    changes: list[Any] = []
    if inp.title is not None and inp.title != row.title:
        changes.append({"field": "title", "before": row.title, "after": inp.title})
    if (inp.schedule is not None and inp.schedule != old) or (
        inp.event is not None and inp.event != old_event
    ):
        before = await _trigger_change(ctx, old, old_event)
        after = await _trigger_change(ctx, inp.schedule, inp.event)
        if before["field"] == after["field"]:
            changes.append({**after, "before": before["after"]})
        else:
            changes += [{"field": before["field"], "before": before["after"]}, after]
    if inp.prompt is not None and inp.prompt != row.prompt:
        changes.append({"field": "prompt", "before": row.prompt, "after": inp.prompt})
    if inp.permission is not None and inp.permission != row.permission:
        changes.append({"field": "permission", "before": row.permission, "after": inp.permission})
    if inp.enabled is not None and inp.enabled != row.enabled:
        changes.append({"field": "enabled", "before": row.enabled, "after": inp.enabled})
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if inp.schedule is not None or (inp.enabled and inp.event is None):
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
    summary="List the user's routines: prompts Sem runs on its own at set times or when "
    "something happens.",
    description="""Each with its schedule (in the Program's time zone) or event, whether it is on,
when it runs next and how its last run went.""",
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
    summary="Create a routine: a prompt Sem runs on its own at set times or when something "
    "happens, in a new conversation, notifying the user of the result.",
    description=f"""Use when the user wants Sem to do something later, regularly or whenever
something happens that needs reading their data and thinking (a morning plan, a weekly review,
explaining each new grade, checking what new announcements change). Not for a plain reminder:
create a to-do with a due time instead. Give `schedule` (wall-clock in the Program's time zone:
once, daily, weekly on chosen days, or monthly on a day) or `event` (only the kinds listed;
other things cannot start a routine, never imitate them with a frequent schedule). The prompt
runs without this conversation, so write it to stand on its own; for an event, the run's
message lists what happened. `permission` is what its runs may do without the user there: give
the least the prompt needs (`read` to tell, `draft` to prepare imports, more only when the user
asks for it). For a preset (agent.preset.list) pass its `preset`, title, prompt, trigger and
permission. At most {MAX_ENABLED} routines can be on across all Programs.""",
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
    summary="Change a routine's name, prompt, schedule, event or permission, or turn it on or off.",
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
    if row.schedule is None:  # an event's routine runs on what happened: "Run again" a run
        raise AppError("agent.routine_on_event", 409)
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


@capability(
    name="agent.routine.run_again",
    summary="Run one of an event routine's runs again, with the same events.",
    description="""The user's own request: it runs past the routine's daily number of runs.
Refused with ai.usage_limit_reached once the month's AI cost reached the user's limit.""",
    effect="write",
    http=Http("POST", "/agent/routine-runs/{id}:again"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def run_again(ctx: Ctx, inp: RunRef) -> RunStarted:
    before = await ctx.db.get(AgentRoutineRun, inp.id)
    if before is None or before.user_id != ctx.user_id:
        raise not_found()
    row = await _row(ctx, before.routine_id)
    if before.trigger is None or before.status in ("queued", "running"):
        raise AppError("agent.routine_run_not_again", 409)
    await _check_usage(ctx, background=False)
    run = AgentRoutineRun(
        user_id=ctx.user_id,
        routine_id=row.id,
        scheduled_for=ctx.now,
        manual=True,
        status="running",
        trigger=before.trigger,
        created_at=ctx.now,
    )
    ctx.db.add(run)
    await ctx.db.flush()
    await enqueue(ctx, RUN_JOB, RunPayload(run_id=run.id, background=False))
    await events.publish(ctx, UPDATED, {"routine_id": row.id})
    return RunStarted(run_id=run.id)


@capability(
    name="agent.routine.quiet",
    summary="Mark this routine run as having nothing new to tell the user.",
    description="""Only in a routine's run, when what it was asked to look at needs nothing from
the user (no change, nothing due, nothing new). The user is not notified and the conversation is
archived; it is still listed in the routine's runs. Do not use it when there is anything the user
should see or decide; answer briefly as usual after calling it.""",
    effect="write",
    expose=("agent",),
    tags=TAGS,
    agent_core=True,
)
async def routine_quiet(ctx: Ctx, inp: QuietInput) -> Quiet:
    del inp
    session_id = current.conversation.get()
    run = (
        await ctx.db.scalar(
            select(AgentRoutineRun).where(
                AgentRoutineRun.user_id == ctx.user_id,
                AgentRoutineRun.session_id == session_id,
                AgentRoutineRun.status == "running",
            )
        )
        if session_id
        else None
    )
    if run is None:
        raise AppError("agent.not_a_routine_run", 409)
    run.reason = QUIET
    return Quiet(quiet=True)


@capability(
    name="agent.preset.list",
    summary="List the ready-made routines the user can add.",
    description="""Each with its name and prompt in the user's language and its schedule or event.
Add one with agent.routine.create and its `preset`.""",
    effect="read",
    http=Http("GET", "/agent/routine-presets"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
)
async def preset_list(ctx: Ctx, inp: PresetListInput) -> PresetList:
    locale = inp.locale or (ctx.user.locale if ctx.user else None) or ctx.locale
    return PresetList(items=[preset_out(p, locale) for p in ALL_PRESETS])


# --- scheduling -----------------------------------------------------------------------------

RUN_JOB = "agent.routine.run"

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
# Set on a running run by `agent.routine.quiet`; the run ends `quiet`.
QUIET = "agent.routine_quiet"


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
    if schedule is None:
        return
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


async def _day_runs(ctx: Ctx, row: AgentRoutine) -> int:
    """How many times the event's routine started today (the Program's day), on its own."""
    zone = await _zone(ctx, row.program_id)
    local = ctx.now.astimezone(zone)
    start = datetime.combine(local.date(), datetime.min.time(), tzinfo=zone)
    return (
        await ctx.db.scalar(
            select(func.count()).where(
                AgentRoutineRun.routine_id == row.id,
                AgentRoutineRun.manual.is_(False),
                AgentRoutineRun.trigger.is_not(None),
                AgentRoutineRun.status.not_in(("queued", "skipped", "missed")),
                AgentRoutineRun.scheduled_for >= start,
            )
        )
        or 0
    )


async def _start(ctx: Ctx, run_id: str) -> None:
    """Starts an event's run once its gathering is over: skipped when the routine was turned off
    meanwhile or ran its `DAILY_RUNS` today; it waits while the routine's previous run goes."""
    run = await ctx.db.get(AgentRoutineRun, run_id)
    if run is None or run.status != "queued" or run.scheduled_for > ctx.now:
        return
    row = await ctx.db.get(AgentRoutine, run.routine_id)
    if row is None:
        return
    busy = await ctx.db.scalar(
        select(AgentRoutineRun.id).where(
            AgentRoutineRun.routine_id == row.id, AgentRoutineRun.status == "running"
        )
    )
    if row.enabled and busy is not None:
        return
    if row.enabled and run.created_at > ctx.now - FILE_WAIT and await _reading(ctx, run.trigger):
        return
    status, reason = "running", None
    if not row.enabled:
        status, reason = "skipped", "agent.routine_off"
    elif await _day_runs(ctx, row) >= DAILY_RUNS:
        status, reason = "skipped", "agent.routine_daily_limit"
    taken = await ctx.db.execute(
        update(AgentRoutineRun)
        .where(AgentRoutineRun.id == run.id, AgentRoutineRun.status == "queued")
        .values(status=status, reason=reason, scheduled_for=ctx.now)
        .returning(AgentRoutineRun.id)
        .execution_options(synchronize_session=False)
    )
    if taken.first() is None:
        return
    if status == "running":
        await enqueue(ctx, RUN_JOB, RunPayload(run_id=run.id))
    await events.publish(ctx, UPDATED, {"routine_id": row.id})


async def _reading(ctx: Ctx, trigger: list[dict[str, Any]] | None) -> bool:
    """Whether a file the run is about is still being read (M07 `pending`/`processing`)."""
    from semestra.modules.files import service as files

    ids = [str(i["ref"]) for i in trigger or [] if i.get("event") == "file"]
    if not ids:
        return False
    return any(r.doc_status in ("pending", "processing") for r in await files.find_items(ctx, ids))


async def _queued(ctx: Ctx, run_id: str) -> bool:
    """Whether the job that opens the run's conversation is still to run or running (it waits a
    minute at a time while the user's conversations are busy)."""
    job = await ctx.db.scalar(
        select(CoreJob.id).where(
            CoreJob.user_id == ctx.user_id,
            CoreJob.kind == RUN_JOB,
            CoreJob.status.in_(("pending", "running")),
            CoreJob.payload["run_id"].as_string() == run_id,
        )
    )
    return job is not None


async def _watch(ctx: Ctx, run_id: str) -> None:
    """A running run ends when its turn does (`_follow`). It was interrupted when neither its
    turn nor the job that starts it is still going (the server restarted): the same rule as a
    card left executing (`service.settle`). A turn that goes on past `RUN_TIME_LIMIT` is
    stopped, and the run is recorded as not finished."""
    run = await ctx.db.get(AgentRoutineRun, run_id)
    if run is None or run.status != "running":
        return
    rt: AgentRuntime = ctx.state.agent
    if run.session_id is None:
        if not await _queued(ctx, run.id):
            await _finish(ctx, run, "failed", "agent.interrupted")
        return
    if rt.generation(run.session_id) is None:
        await _finish(ctx, run, "failed", "agent.interrupted")
        return
    session = await ctx.db.get(AgentSession, run.session_id)
    if (
        run.reason != TIME_LIMIT
        and session is not None
        and session.created_at <= ctx.now - RUN_TIME_LIMIT
        and rt.generating(run.session_id)
    ):
        # Saved before the turn is told to stop, so `_finish` sees it however soon it ends.
        run.reason = TIME_LIMIT
        session_id = run.session_id

        async def stop() -> None:
            rt.stop(session_id)

        ctx.after_commit.append(stop)


@periodic("agent.routines.tick", every=timedelta(minutes=1), first_after=timedelta(seconds=10))
async def tick(ctx: Ctx) -> None:
    running = (
        await ctx.db.execute(
            select(AgentRoutineRun.id, AgentRoutineRun.user_id).where(
                AgentRoutineRun.status == "running"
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
    gathered = (
        await ctx.db.execute(
            select(AgentRoutineRun.id, AgentRoutineRun.user_id)
            .where(AgentRoutineRun.status == "queued", AgentRoutineRun.scheduled_for <= ctx.now)
            .order_by(AgentRoutineRun.scheduled_for)
        )
    ).all()
    await ctx.db.rollback()  # no read transaction left open while each one is taken
    for run_id, user_id in running:
        try:
            await run_as_system(ctx.state, user_id, lambda c, r=run_id: _watch(c, r))
        except Exception:
            log.exception("agent.routine.watch_failed", run_id=run_id)
    for routine_id, user_id in due:
        try:
            await run_as_system(ctx.state, user_id, lambda c, r=routine_id: _take(c, r))
        except Exception:
            log.exception("agent.routine.take_failed", routine_id=routine_id)
    for run_id, user_id in gathered:
        try:
            await run_as_system(ctx.state, user_id, lambda c, r=run_id: _start(c, r))
        except Exception:
            log.exception("agent.routine.start_failed", run_id=run_id)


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
    if run.reason == TIME_LIMIT:
        # Stopped at the time limit: whatever it said so far, it did not finish.
        status, reason = "failed", TIME_LIMIT
    if status == "done" and run.reason == QUIET and not run.skipped:
        # Nothing to tell: not notified, and kept out of the conversations (still in the runs).
        # A run that wanted to do what it may not is told, whatever Sem made of it.
        status = "quiet"
        run.seen_at = ctx.now
        if run.session_id is not None:
            session = await ctx.db.get(AgentSession, run.session_id)
            if session is not None and session.archived_at is None:
                session.archived_at = ctx.now
                await events.publish(ctx, "agent.session.updated", {"session_id": session.id})
    run.status = status
    run.reason = reason
    await events.publish(ctx, UPDATED, {"routine_id": run.routine_id})
    routine = await ctx.db.get(AgentRoutine, run.routine_id)
    if routine is None or status not in ("done", "failed"):
        return
    await events.publish(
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
            "summary": (await _answer_text(ctx, run.session_id))[:400] if run.session_id else "",
        },
    )


async def _record(state: Any, user_id: str, run_id: str, status: str, reason: str | None) -> None:
    async def write(ctx: Ctx) -> None:
        run = await ctx.db.get(AgentRoutineRun, run_id)
        # Once only: a run found interrupted is not finished again by a turn ending later.
        if run is not None and run.status == "running":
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
            "permission": routine.permission,
        },
        *skill_blocks,
        {"type": "text", "text": routine.prompt},
        *reference_blocks,
    ]
    if run.trigger is not None:
        # What happened is the run's subject; an earlier run was about other things.
        blocks.append({"type": "trigger", "items": run.trigger})
    elif (previous := await _previous(ctx, routine.id, run.id)) is not None:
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
