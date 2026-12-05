"""Cleanup driven by other modules' events (M11 §3)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.modules.settings import service


def _target(event: Event, key: str) -> tuple[str, str] | None:
    """(user_id, entity id) of an event that names one of the user's entities."""
    value = event.data.get(key)
    return (event.user_id, value) if event.user_id and isinstance(value, str) else None


@events.subscribe("academics.program.deleted")
def on_program_deleted(ctx: SyncCtx, event: Event) -> None:
    if target := _target(event, "program_id"):
        service.purge_scope(ctx, target[0], "program", [target[1]])
        service.forget_active_program(ctx, *target)


@events.subscribe("academics.term.deleted")
def on_terms_deleted(ctx: SyncCtx, event: Event) -> None:
    if event.user_id:
        service.purge_scope(ctx, event.user_id, "term", event.data["term_ids"])


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_courses_deleting(ctx: SyncCtx, event: Event) -> None:
    """With the courses, in their transaction, like the other modules' course data (all of a
    Program's courses at once)."""
    if ctx.user_id:
        service.purge_scope(ctx, ctx.user_id, "course", event.data["course_ids"])


@events.subscribe("plugins.purge", in_transaction=True)
def on_plugin_purged(ctx: SyncCtx, event: Event) -> None:
    if target := _target(event, "plugin_id"):
        service.purge_plugin(ctx, *target)
