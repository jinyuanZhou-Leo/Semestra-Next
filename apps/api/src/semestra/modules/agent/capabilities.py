"""Session, preference and catalog capabilities (M12 §4). HTTP only: the assistant does not
manage its own sessions, and the auto-approve list must not be widened by a model."""

from pydantic import BaseModel

from semestra.core.capability import Http, NoInput, capability, registry
from semestra.core.context import Ctx, SyncCtx
from semestra.modules import ai
from semestra.modules.agent import service, skills, suggestions
from semestra.modules.agent.schemas import (
    AgentPreferencesOut,
    AgentPreferenceUpdateInput,
    AgentScope,
    AgentSeenResult,
    AgentSessionCreateInput,
    AgentSessionDetail,
    AgentSessionList,
    AgentSessionListInput,
    AgentSessionOut,
    AgentSessionUpdateInput,
    AgentSkillInfo,
    AgentSkillList,
    AgentStopResult,
    AgentToolCatalog,
    AgentToolInfo,
    AttachmentIdInput,
    SessionIdInput,
    SuggestionList,
)

HTTP_ONLY = ("http",)
TAGS = ("agent",)


class Deleted(BaseModel):
    deleted: bool


@capability(
    name="agent.session.list",
    summary="List the user's assistant conversations.",
    description="""Newest first; pinned ones are sorted by the client. Not the conversations of
routine runs: those are listed with the routine's runs.""",
    effect="read",
    http=Http("GET", "/agent/sessions"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def session_list(ctx: SyncCtx, inp: AgentSessionListInput) -> AgentSessionList:
    return AgentSessionList(items=service.list_sessions(ctx, inp))


@capability(
    name="agent.session.get",
    summary="Get a conversation with its messages and tool calls.",
    description="Cards pending for longer than 24 hours are reported as expired.",
    effect="read",
    http=Http("GET", "/agent/sessions/{id}"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def session_get(ctx: SyncCtx, inp: SessionIdInput) -> AgentSessionDetail:
    return service.detail(ctx, inp.id)


@capability(
    name="agent.session.mark_seen",
    summary="Mark a routine run's conversation as read.",
    description="The chat calls it when it shows a conversation whose `routine.unread` is true.",
    effect="write",
    http=Http("POST", "/agent/sessions/{id}:seen"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def session_mark_seen(ctx: SyncCtx, inp: SessionIdInput) -> AgentSeenResult:
    from semestra.modules.agent.routines.views import mark_seen

    service.get_session_row(ctx, inp.id)
    return AgentSeenResult(seen=mark_seen(ctx, inp.id))


@capability(
    name="agent.session.create",
    summary="Start a new conversation.",
    description="""Where the assistant works: a Program or one of its terms. Idempotent per
`client_key`.""",
    effect="write",
    http=Http("POST", "/agent/sessions"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def session_create(ctx: Ctx, inp: AgentSessionCreateInput) -> AgentSessionOut:
    if inp.model is not None:
        await ai.check_model_choice(ctx, "chat", inp.model.provider_id, inp.model.model)

    def create(ctx: SyncCtx) -> AgentSessionOut:
        return service.session_out(
            service.create_session(
                ctx, inp.scope, inp.client_key, temporary=inp.temporary, model=inp.model
            )
        )

    return await ctx.run(create)


@capability(
    name="agent.session.update",
    summary="Rename, pin, archive a conversation or change the model it answers with.",
    description="Only the fields sent are changed.",
    effect="write",
    http=Http("PATCH", "/agent/sessions/{id}"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def session_update(ctx: Ctx, inp: AgentSessionUpdateInput) -> AgentSessionOut:
    if inp.model is not None:
        await ai.check_model_choice(ctx, "chat", inp.model.provider_id, inp.model.model)

    def update(ctx: SyncCtx) -> AgentSessionOut:
        return service.session_out_with_routine(ctx, service.update_session(ctx, inp))

    return await ctx.run(update)


@capability(
    name="agent.session.delete",
    summary="Delete a conversation with its messages and attachments.",
    description="Cannot be undone.",
    effect="destructive",
    http=Http("DELETE", "/agent/sessions/{id}"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def session_delete(ctx: SyncCtx, inp: SessionIdInput) -> Deleted:
    service.delete_session(ctx, inp.id)
    return Deleted(deleted=True)


@capability(
    name="agent.attachment.delete",
    summary="Remove an uploaded attachment that has not been sent.",
    description="Attachments already part of a message stay until the conversation is deleted.",
    effect="destructive",
    http=Http("DELETE", "/agent/attachments/{id}"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def attachment_delete(ctx: SyncCtx, inp: AttachmentIdInput) -> Deleted:
    service.delete_attachment(ctx, inp.id)
    return Deleted(deleted=True)


@capability(
    name="agent.session.stop",
    summary="Stop the answer being generated.",
    description="What was written so far is kept.",
    effect="write",
    http=Http("POST", "/agent/sessions/{id}:stop"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def session_stop(ctx: Ctx, inp: SessionIdInput) -> AgentStopResult:
    row = await ctx.run(service.get_session_row, inp.id)
    return AgentStopResult(stopped=ctx.state.agent.stop(row.id))


@capability(
    name="agent.preference.get",
    summary="Get the assistant preferences.",
    description="Which write actions run without a confirmation card; MCP delete permission.",
    effect="read",
    http=Http("GET", "/agent/preferences"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def preferences_get(ctx: SyncCtx, inp: NoInput) -> AgentPreferencesOut:
    return service.get_preferences(ctx)


@capability(
    name="agent.preference.update",
    summary="Change the assistant preferences.",
    description="Only write actions can be auto-approved; delete actions always ask.",
    effect="write",
    http=Http("PATCH", "/agent/preferences"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def preferences_update(ctx: SyncCtx, inp: AgentPreferenceUpdateInput) -> AgentPreferencesOut:
    return service.update_preferences(ctx, inp)


@capability(
    name="agent.tool.list",
    summary="List every tool the assistant can use for this user.",
    description="Plugin tools appear once the plugin is installed.",
    effect="read",
    http=Http("GET", "/agent/tools"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def tools_catalog(ctx: Ctx, inp: NoInput) -> AgentToolCatalog:
    available = await registry.available(ctx, "agent")
    return AgentToolCatalog(
        items=[
            AgentToolInfo(
                name=c.name,
                module=c.name.split(".")[0],
                summary=c.summary,
                effect=c.effect,
                plugin_id=c.plugin_id,
                core=c.agent_core,
                mcp="mcp" in c.expose,
                confirm=c.effect != "read" and c.changes_data,
                always_ask=c.always_ask,
            )
            for c in available
        ]
    )


@capability(
    name="agent.skill.list",
    summary="List the skills the user can run as slash commands.",
    description="Titles are in both interface languages.",
    effect="read",
    http=Http("GET", "/agent/skills"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def skills_list(ctx: Ctx, inp: NoInput) -> AgentSkillList:
    visible = skills.visible_skills(await registry.available(ctx, "agent"))
    return AgentSkillList(
        items=[
            AgentSkillInfo(
                name=s.name,
                title=s.title,
                command=s.command,
                description=s.description,
                module=s.module,
            )
            for s in visible
        ]
    )


@capability(
    name="agent.suggestion.list",
    summary="Suggested questions for a new conversation.",
    description="""Up to three, from what is due, today's classes and the gradebook of the scope; in
the small model's words when the account allows it (rewritten at most twice a day).""",
    effect="read",
    http=Http("GET", "/agent/suggestions"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def suggestion_list(ctx: Ctx, inp: AgentScope) -> SuggestionList:
    return await suggestions.list_suggestions(ctx, inp)
