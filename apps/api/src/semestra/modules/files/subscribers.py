"""Reactions to other modules' events (M07 §5)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.core.jobs import enqueue
from semestra.modules.files import service
from semestra.modules.files.jobs import ReindexPayload


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_course_deleting(ctx: SyncCtx, event: Event) -> None:
    """The courses' files, folders and index entries go with them, in the same transaction;
    stored objects are removed after it commits."""
    service.purge_courses(ctx, event.data["course_ids"])


@events.subscribe("ai.assignment.updated")
def on_embedding_changed(ctx: SyncCtx, event: Event) -> None:
    """A new embedding model means a new vector space: rebuild the user's vectors."""
    if event.data.get("purpose") == "embedding" and event.user_id:
        enqueue(ctx, "files.reindex_vectors", ReindexPayload(), dedupe_key="reindex")
