"""Reactions to other modules' events (M07 §5)."""

from semestra.core.context import Ctx
from semestra.core.events import Event, events
from semestra.core.jobs import enqueue
from semestra.modules.files import service
from semestra.modules.files.jobs import ReindexPayload


@events.subscribe("academics.course.deleting", in_transaction=True)
async def on_course_deleting(ctx: Ctx, event: Event) -> None:
    """The courses' files, folders and index entries go with them, in the same transaction;
    stored objects are removed after it commits."""
    await service.purge_courses(ctx, event.data["course_ids"])


@events.subscribe("ai.assignment.updated")
async def on_embedding_changed(ctx: Ctx, event: Event) -> None:
    """A new embedding model means a new vector space: rebuild the user's vectors."""
    if event.data.get("purpose") == "embedding" and event.user_id:
        await ctx.run(enqueue, "files.reindex_vectors", ReindexPayload(), dedupe_key="reindex")
