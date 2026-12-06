from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.plugins_builtin import instances
from semestra.modules.plugins_builtin.sticky_note.schemas import (
    CARD_IDS,
    MAX_CONTENT,
    Note,
    NoteList,
    NoteUpdateInput,
)


def _note(instance: instances.CardInstance) -> Note:
    content = instance.settings.get("content")
    color = instance.settings.get("color")
    return Note(
        instance_id=instance.instance_id,
        content=content if isinstance(content, str) else "",
        color=color if isinstance(color, str) else None,
    )


def list_notes(ctx: SyncCtx, scope_type: str, scope_id: str) -> NoteList:
    found = instances.list_card_instances(
        ctx, card_id=CARD_IDS[0], scope_type=scope_type, scope_id=scope_id
    )
    return NoteList(items=[_note(i) for i in found])


async def note_record(ctx: Ctx, instance_id: str) -> Note | None:
    """The note as stored, for the agent's card (`content` before → after). A `record` loader
    is awaited by the registry, so it enters the synchronous code itself."""
    return await ctx.run(_stored_note, instance_id)


def _stored_note(ctx: SyncCtx, instance_id: str) -> Note | None:
    try:
        return _note(instances.get_card_instance(ctx, instance_id, card_ids=CARD_IDS))
    except AppError:
        return None


def _new_content(ctx: SyncCtx, instance_id: str, content: str, mode: str) -> str:
    current = _note(instances.get_card_instance(ctx, instance_id, card_ids=CARD_IDS))
    if mode == "append" and current.content:
        # A blank line keeps the new text its own block: Markdown would join a line written
        # right under a list item to that item.
        content = f"{current.content.rstrip(chr(10))}\n\n{content}"
    if len(content) > MAX_CONTENT:
        raise AppError("common.validation", 422, errors=[{"loc": ["content"], "code": "too_long"}])
    return content


def check_update(ctx: SyncCtx, inp: NoteUpdateInput) -> None:
    """An append that would make the note too long is refused before the agent's card."""
    _new_content(ctx, inp.instance_id, inp.content, inp.mode)


def update_note(ctx: SyncCtx, instance_id: str, content: str, mode: str) -> Note:
    content = _new_content(ctx, instance_id, content, mode)
    instances.update_card_settings(ctx, instance_id, {"content": content})
    instance = instances.get_card_instance(ctx, instance_id, card_ids=CARD_IDS)
    return _note(instance)
