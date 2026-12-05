"""Cleanup driven by other modules' events (M11 §3)."""

from semestra.core.context import Ctx
from semestra.core.events import Event, events
from semestra.modules.settings import service


def _target(event: Event, key: str) -> tuple[str, str] | None:
    """(user_id, entity id) of an event that names one of the user's entities."""
    value = event.data.get(key)
    return (event.user_id, value) if event.user_id and isinstance(value, str) else None


@events.subscribe("academics.program.deleted")
async def on_program_deleted(ctx: Ctx, event: Event) -> None:
    if target := _target(event, "program_id"):
        await service.purge_scope(ctx, target[0], "program", [target[1]])
        await service.forget_active_program(ctx, *target)


@events.subscribe("academics.term.deleted")
async def on_term_deleted(ctx: Ctx, event: Event) -> None:
    if target := _target(event, "term_id"):
        await service.purge_scope(ctx, target[0], "term", [target[1]])


@events.subscribe("academics.course.deleting", in_transaction=True)
async def on_courses_deleting(ctx: Ctx, event: Event) -> None:
    """With the courses, in their transaction, like the other modules' course data (all of a
    Program's courses at once)."""
    if ctx.user_id:
        await service.purge_scope(ctx, ctx.user_id, "course", event.data["course_ids"])


@events.subscribe("plugins.purge", in_transaction=True)
async def on_plugin_purged(ctx: Ctx, event: Event) -> None:
    if target := _target(event, "plugin_id"):
        await service.purge_plugin(ctx, *target)
