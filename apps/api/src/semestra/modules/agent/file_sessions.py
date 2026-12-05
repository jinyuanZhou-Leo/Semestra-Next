"""The conversation each course file was asked about in its preview (M12 §6.1, `FilePanel`).

The web app keeps it as UI state, `assistant.file_session.<item_id>`; a deleted file takes it
along.
"""

from semestra.core.context import Ctx
from semestra.core.events import Event, events
from semestra.modules.settings import service as settings

UI_STATE_PREFIX = "assistant.file_session."


@events.subscribe("files.item.deleted")
async def on_files_deleted(ctx: Ctx, event: Event) -> None:
    if event.user_id:
        keys = [f"{UI_STATE_PREFIX}{item_id}" for item_id in event.data["item_ids"]]
        await ctx.run(settings.forget_ui_state, event.user_id, keys)
