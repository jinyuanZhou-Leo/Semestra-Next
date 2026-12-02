from sqlalchemy import func, select

from semestra.core.context import Ctx
from semestra.core.events import Event, events
from semestra.core.storage import delete_after_commit, storage_usage_provider
from semestra.modules.imports.build import pasted_into
from semestra.modules.imports.models import ImportsSession, ImportsUpload


@events.subscribe("academics.program.deleting", in_transaction=True)
async def on_program_deleting(ctx: Ctx, event: Event) -> None:
    """Sessions go with the Program (foreign key); their uploaded files are removed here."""
    rows = (
        await ctx.db.scalars(
            select(ImportsUpload)
            .join(ImportsSession, ImportsSession.id == ImportsUpload.session_id)
            .where(ImportsSession.program_id == event.data["program_id"])
        )
    ).all()
    for row in rows:
        await ctx.db.delete(row)
    delete_after_commit(ctx, [r.storage_key for r in rows])


@events.subscribe("tasks.list.deleted")
async def on_list_deleted(ctx: Ctx, event: Event) -> None:
    """Text pasted into a list that is deleted before its to-dos are added: they are added
    without a list ("Unsorted"), where that list's own to-dos go when they are kept (M05 §5.1)."""
    list_id = event.data.get("list_id")
    if not isinstance(list_id, str) or ctx.user_id is None:
        return
    rows = await ctx.db.scalars(
        select(ImportsSession).where(
            ImportsSession.user_id == ctx.user_id,
            ImportsSession.program_id == event.data["program_id"],
            ImportsSession.source_kind == "text",
            ImportsSession.status != "discarded",
        )
    )
    for row in rows:
        pasted = pasted_into(row.source_meta)
        if pasted is not None and pasted.get("list_id") == list_id:
            rest = {k: v for k, v in pasted.items() if k != "list_id"}
            row.source_meta = {**row.source_meta, "pasted": rest}


@storage_usage_provider("imports")
async def usage(ctx: Ctx) -> int:
    total = await ctx.db.scalar(
        select(func.coalesce(func.sum(ImportsUpload.size_bytes), 0)).where(
            ImportsUpload.user_id == ctx.user_id
        )
    )
    return int(total or 0)
