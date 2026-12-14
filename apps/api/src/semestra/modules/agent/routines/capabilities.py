"""The routines' capabilities (M12 自动任务): setting them up (HTTP and Sem; not MCP, whose
clients have their own), their runs (HTTP), presets, and a run's own `agent.routine.quiet`."""

from sqlalchemy import select

from semestra.core.capability import Http, capability
from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.modules.agent import current
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun
from semestra.modules.agent.routines import editing, previews, running, states, views
from semestra.modules.agent.routines.presets import PRESETS, preset_out
from semestra.modules.agent.routines.schemas import (
    Deleted,
    PresetList,
    PresetListInput,
    Quiet,
    QuietInput,
    RoutineCreateInput,
    RoutineList,
    RoutineListInput,
    RoutineOut,
    RoutineRef,
    RoutineRunList,
    RoutineRunListInput,
    RoutineUpdateInput,
    RunRef,
    RunStarted,
)

TAGS = ("agent",)
AGENT_AND_HTTP = ("agent", "http")
HTTP_ONLY = ("http",)


@capability(
    name="agent.routine.list",
    summary="List the user's routines: prompts Sem runs on its own at set times or when "
    "something happens.",
    description="""Each with its schedule (in the Program's time zone) or event, whether it is on,
when it runs next and how its last run went. Also how many routines are on across all Programs
(`enabled_count`), how many of them are in other Programs than `program_id`
(`enabled_elsewhere`), and the most that can be on (`enabled_limit`).""",
    effect="read",
    http=Http("GET", "/agent/routines"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
)
def routine_list(ctx: SyncCtx, inp: RoutineListInput) -> RoutineList:
    stmt = select(AgentRoutine).where(AgentRoutine.user_id == ctx.user_id)
    if inp.program_id:
        stmt = stmt.where(AgentRoutine.program_id == inp.program_id)
    rows = list(ctx.db.scalars(stmt.order_by(AgentRoutine.created_at)))
    count, elsewhere = editing.enabled_counts(ctx, inp.program_id)
    return RoutineList(
        items=views.routines_out(ctx, rows),
        enabled_count=count,
        enabled_limit=editing.MAX_ENABLED,
        enabled_elsewhere=elsewhere,
    )


@capability(
    name="agent.routine.get",
    summary="Get one routine.",
    description="Its prompt, schedule, next run and last run.",
    effect="read",
    http=Http("GET", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
)
def routine_get(ctx: SyncCtx, inp: RoutineRef) -> RoutineOut:
    return views.routine_out(ctx, views.get_row(ctx, inp.id))


@capability(
    name="agent.routine.create",
    summary="Create a routine: a prompt Sem runs on its own at set times or when something "
    "happens, in a new conversation; Sem notifies the user when the result needs their attention, "
    "or as the prompt says.",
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
permission. At most {editing.MAX_ENABLED} routines can be on across all Programs: leave out
`enabled` and a new one is created off once that many are on.""",
    effect="write",
    http=Http("POST", "/agent/routines"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=previews.preview_create,
    check=editing.check_create,
    always_ask=True,
)
def routine_create(ctx: SyncCtx, inp: RoutineCreateInput) -> RoutineOut:
    return views.routine_out(ctx, editing.create(ctx, inp))


@capability(
    name="agent.routine.update",
    summary="Change a routine's name, prompt, schedule, event or permission, or turn it on or off.",
    description="Only the fields sent are changed. Changes apply from its next run.",
    effect="write",
    http=Http("PATCH", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=previews.preview_update,
    check=editing.check_update,
    always_ask=True,
)
def routine_update(ctx: SyncCtx, inp: RoutineUpdateInput) -> RoutineOut:
    return views.routine_out(ctx, editing.update_routine(ctx, inp))


@capability(
    name="agent.routine.delete",
    summary="Delete a routine.",
    description="The conversations of its past runs are kept, archived.",
    effect="destructive",
    http=Http("DELETE", "/agent/routines/{id}"),
    expose=AGENT_AND_HTTP,
    tags=TAGS,
    preview=previews.preview_delete,
)
def routine_delete(ctx: SyncCtx, inp: RoutineRef) -> Deleted:
    editing.delete_routine(ctx, inp.id)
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
def run_list(ctx: SyncCtx, inp: RoutineRunListInput) -> RoutineRunList:
    views.get_row(ctx, inp.id)
    rows = list(
        ctx.db.scalars(
            select(AgentRoutineRun)
            .where(AgentRoutineRun.routine_id == inp.id)
            .order_by(AgentRoutineRun.scheduled_for.desc(), AgentRoutineRun.created_at.desc())
            .limit(inp.limit)
        )
    )
    return RoutineRunList(items=views.runs_out(ctx, rows))


@capability(
    name="agent.routine.run_now",
    summary="Run a routine now.",
    description="""Its next scheduled run stays as it was. Refused with ai.usage_limit_reached
once the month's AI cost reached the user's limit.""",
    effect="write",
    http=Http("POST", "/agent/routines/{id}:run"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def run_now(ctx: SyncCtx, inp: RoutineRef) -> RunStarted:
    row = views.get_row(ctx, inp.id)
    if row.schedule is None:  # an event's routine runs on what happened: "Run again" a run
        raise AppError("agent.routine_on_event", 409)
    run = running.start_now(ctx, row)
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
def run_again(ctx: SyncCtx, inp: RunRef) -> RunStarted:
    before = ctx.get_owned(AgentRoutineRun, inp.id)
    if before is None:
        raise not_found()
    row = views.get_row(ctx, before.routine_id)
    if before.trigger is None or before.status in states.OPEN:
        raise AppError("agent.routine_run_not_again", 409)
    run = running.start_now(ctx, row, before.trigger)
    return RunStarted(run_id=run.id)


@capability(
    name="agent.routine.quiet",
    summary="Mark this routine run as having nothing new to tell the user.",
    description="""Only in a routine's run, when what it was asked to look at needs nothing from
the user (no change, nothing due, nothing new). The user is not notified and the conversation is
archived; it is still listed in the routine's runs. Do not use it when there is anything the user
should see or decide, or after sending a notification; answer briefly as usual after calling it.""",
    effect="write",
    changes_data=False,
    expose=("agent",),
    tags=TAGS,
    agent_core=True,
)
async def routine_quiet(ctx: Ctx, inp: QuietInput) -> Quiet:
    del inp
    # The conversation the loop runs the tool in (`current`), read on the event loop.
    return await ctx.run(_quiet, current.conversation.get())


def _quiet(ctx: SyncCtx, session_id: str | None) -> Quiet:
    run = states.running_in(ctx, session_id) if session_id else None
    if run is None:
        raise AppError("agent.not_a_routine_run", 409)
    states.mark(run, states.QUIET)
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
def preset_list(ctx: SyncCtx, inp: PresetListInput) -> PresetList:
    locale = inp.locale or (ctx.user.locale if ctx.user else None) or ctx.locale
    return PresetList(items=[preset_out(p, locale) for p in PRESETS])
