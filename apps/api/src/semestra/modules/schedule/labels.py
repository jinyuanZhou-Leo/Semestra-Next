"""Names of sections, meetings, event types and events for the assistant's chat (`core.labels`)."""

from typing import Any

from semestra.core.context import Ctx, SyncCtx
from semestra.core.labels import each, owned_names, resolver
from semestra.modules.schedule import meetings
from semestra.modules.schedule.models import ScheduleEvent, ScheduleEventType


def _section_name(ctx: SyncCtx, id_: str) -> str:
    return meetings.section_label(ctx, meetings.section_row(ctx, id_))


@resolver("section")
async def section(ctx: Ctx, ids: list[str], args: dict[str, Any]) -> dict[str, str]:
    async def label(id_: str) -> str:
        return await ctx.run(_section_name, id_)

    return await each(ids, label)


@resolver("meeting")
async def meeting(ctx: Ctx, ids: list[str], args: dict[str, Any]) -> dict[str, str]:
    return await each(ids, lambda id_: ctx.run(meetings.meeting_label, id_))


resolver("event_type")(owned_names(ScheduleEventType, lambda row: f"{row.code} {row.name}"))
resolver("event")(owned_names(ScheduleEvent, lambda row: row.title))
