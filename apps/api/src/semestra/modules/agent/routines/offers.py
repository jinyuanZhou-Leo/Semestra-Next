"""The announcement routine a Program gets on its own when it is bound to a learning platform
(M12 自动任务 · 预设)."""

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.core.errors import AppError
from semestra.core.events import Event, events
from semestra.modules.agent.models import AgentPresetOff, AgentPresetOffer
from semestra.modules.agent.routines import editing
from semestra.modules.agent.routines.presets import ANNOUNCEMENT_PRESET, BY_ID, preset_out
from semestra.modules.agent.routines.schemas import RoutineCreateInput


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
    enabled = turned_off is None and await ctx.run(ai.available, "chat")
    if enabled:
        try:
            await editing.check_limit(ctx, program_id)
        except AppError:
            enabled = False
    await editing.create(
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
