"""What the course files ask of the materials the sync keeps there (M09 §4.2, M07's hooks):
the items that follow the platform, their places for "Organize", their bytes (M07's content
source), the user deleting, restoring or handing one over, the courses' settings changing, and
what turning the sync off left behind.

States change only through `materials.enter` (table 4a).
"""

from collections.abc import AsyncIterator, Mapping, Sequence
from html import escape

from sqlalchemy import select

from semestra.core import jobs
from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import not_found
from semestra.core.events import Event, events
from semestra.modules.academics import service as academics
from semestra.modules.files import register_content_source, sources
from semestra.modules.files.models import FilesItem
from semestra.modules.files.source_folders import SourceFolders
from semestra.modules.lms import announcements, reads, service, sync_state
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.html import with_math
from semestra.modules.lms.materials import enter
from semestra.modules.lms.models import LmsConnection, LmsCourseLink, LmsMaterial
from semestra.modules.lms.providers.base import get_provider
from semestra.modules.lms.schemas.dto import FileMeta
from semestra.modules.lms.schemas.io import HeldMaterials, MaterialsScope
from semestra.modules.lms.settings import materials as material_settings
from semestra.modules.lms.settings import materials_of
from semestra.modules.lms.sync import UPDATED, hold
from semestra.modules.lms.sync import queue as sync_queue
from semestra.modules.settings import service as settings_service


def synced_items(ctx: SyncCtx, link_id: str) -> list[FilesItem]:
    """The items of the course's files that follow its materials."""
    ids = ctx.db.scalars(
        select(LmsMaterial.item_id).where(
            LmsMaterial.link_id == link_id,
            LmsMaterial.state == "synced",
            LmsMaterial.item_id.is_not(None),
        )
    )
    return list(sources.find_items(ctx, [i for i in ids if i]))


def has_copy(row: FilesItem) -> bool:
    """A material that would become the user's own file if it left the platform or the course
    were unlinked: one with a local copy."""
    return row.kind == "file" and bool(row.storage_key)


def homes(ctx: SyncCtx, course_id: str) -> list[sources.Home]:
    """The course's materials still where the sync put them but away from their place on the
    platform now (filed by type before places were kept, or moved on the platform since): for
    the course's "Organize" to offer moving back."""
    link = service.link_row(ctx, course_id)
    if link is None:
        return []
    mats = [
        m
        for m in ctx.db.scalars(
            select(LmsMaterial).where(
                LmsMaterial.link_id == link.id,
                LmsMaterial.state == "synced",
                LmsMaterial.item_id.is_not(None),
                LmsMaterial.path.is_not(None),
            )
        )
    ]
    rows = {r.id: r for r in sources.find_items(ctx, [m.item_id for m in mats if m.item_id])}
    name = (source_names(ctx, [course_id])).get(course_id, "LMS")
    places: SourceFolders | None = None
    found: list[sources.Home] = []
    for mat in mats:
        row = rows.get(mat.item_id or "")
        if row is None or row.source_kind is None or row.folder_id != mat.placed_folder_id:
            continue  # the user moved it, or it is theirs now
        if places is None:
            places = SourceFolders(course_id, "lms", name)
        folder_id, complete = places.existing(ctx, mat.path or [])
        if complete and folder_id == row.folder_id:
            continue
        place = tuple((str(key), str(n)) for key, n in mat.path or [])
        found.append(sources.Home(row.id, place, "lms", name))
    return found


def moved_back(ctx: SyncCtx, placed: Mapping[str, str | None]) -> None:
    """Items "Organize" moved back to their platform folder: that is where the sync put them now,
    so a later move on the platform is offered again."""
    for mat in ctx.db.scalars(
        select(LmsMaterial).where(
            LmsMaterial.user_id == ctx.user_id,
            LmsMaterial.state == "synced",
            LmsMaterial.item_id.in_(list(placed)),
        )
    ):
        mat.placed_folder_id = placed[mat.item_id or ""]


sources.register_homes("lms", homes, moved_back)


# --- reading the bytes (M07's content source) -----------------------------------------------


def _material_of(ctx: SyncCtx, item: FilesItem) -> tuple[LmsMaterial, LmsCourseLink]:
    found = (
        ctx.db.execute(
            select(LmsMaterial, LmsCourseLink)
            .join(LmsCourseLink, LmsCourseLink.id == LmsMaterial.link_id)
            .where(
                LmsMaterial.user_id == ctx.user_id,
                LmsMaterial.item_id == item.id,
                LmsMaterial.state == "synced",
                LmsCourseLink.course_id == item.course_id,
            )
        )
    ).one_or_none()  # one at most (`uq_lms_materials_followed`)
    if found is None:
        raise lms_error("lms.not_found")
    mat, link = found
    return mat, link


def _source_of(ctx: SyncCtx, item: FilesItem) -> tuple[LmsMaterial, LmsCourseLink, FileMeta | None]:
    mat, link = _material_of(ctx, item)
    meta = None
    if mat.kind == "file":
        # An announcement carrying it gives the way that opens it where the files are hidden
        # (M09 §4.6, "公告附件"); else it is read by its id.
        meta = announcements.attachment_meta(ctx, link.course_id, mat.external_id)
    return mat, link, meta


async def _once(data: bytes) -> AsyncIterator[bytes]:
    yield data


def page_document(title: str, html: str | None) -> bytes:
    head = f'<!doctype html><html><head><meta charset="utf-8"><title>{escape(title)}</title>'
    body = with_math(html) if html else ""
    return f"{head}</head><body><h1>{escape(title)}</h1>{body}</body></html>".encode()


async def open_source(ctx: Ctx, item: FilesItem) -> AsyncIterator[bytes]:
    """The bytes of an item the sync made: the platform's file, or its page as an HTML
    document (read fresh, so a changed page is read as it is now)."""
    mat, link, meta = await ctx.run(_source_of, item)
    if mat.kind == "file":
        if meta is None and mat.download_url and jobs.in_background():
            # The sync's own downloads, right after this round listed it: by the address the
            # listing gave, not read on its own again first. What the user opens is read first
            # (the platform may have locked it since), as before.
            meta = FileMeta(
                external_id=mat.external_id,
                name=mat.name or mat.title or "",
                download_url=mat.download_url,
            )
        _, stream = await reads.open_file(ctx, link.course_id, mat.external_id, meta=meta)
        return stream
    if mat.kind == "page":
        page = await reads.page(ctx, link.course_id, mat.external_id, refresh=True)
        return _once(page_document(page.title, page.html))
    if mat.kind == "syllabus":
        text = await reads.syllabus(ctx, link.course_id, refresh=True)
        return _once(page_document(mat.title or item.display_name, text.html))
    raise lms_error("lms.not_found")


def source_names(ctx: SyncCtx, course_ids: Sequence[str]) -> dict[str, str]:
    """The platform each course is linked to, by name: what its synced items are shown as
    coming from (`ItemOut.source_name`)."""
    found = ctx.db.execute(
        select(LmsCourseLink.course_id, LmsConnection.provider)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id.in_(course_ids))
    )
    return {course_id: get_provider(kind).display_name for course_id, kind in found.all()}


register_content_source("lms", open_source, source_names)


@events.subscribe("lms.course.unlinking", in_transaction=True)
def on_unlinking(ctx: SyncCtx, event: Event) -> None:
    """The course is no longer linked to this platform course: its materials with a local copy
    become the user's own files, those read online go. Its type folders stay: they are the
    user's."""
    link_id = event.data.get("link_id")
    if not isinstance(link_id, str):
        return
    sources.detach_from_source(ctx, _unlink(ctx, link_id))


def _unlink(ctx: SyncCtx, link_id: str) -> list[FilesItem]:
    """`on_unlinking` but for the files with a local copy, which it returns."""
    mats = list(
        ctx.db.scalars(
            select(LmsMaterial).where(LmsMaterial.link_id == link_id, LmsMaterial.state == "synced")
        )
    )
    rows = sources.find_items(ctx, [m.item_id for m in mats if m.item_id])
    # Moved on before the items go, so `on_item_deleting` does not take them as the user's
    # deletes; the rows go with the link right after.
    for mat in mats:
        enter(mat, "unlinked", ctx.now)
    sources.purge_items(ctx, [r for r in rows if not has_copy(r)])
    return [r for r in rows if has_copy(r)]


@events.subscribe("files.item.deleting", in_transaction=True)
def on_item_deleting(ctx: SyncCtx, event: Event) -> None:
    """Followed items are being deleted, in this transaction. The sync's own deletes move the
    material on first, so one still `synced` is the user's: it is not brought back
    (`dismissed`), and the status panel lists it under the removed materials at once, where it
    can be restored."""
    if event.data.get("source_kind") != "lms":
        return
    found = (
        ctx.db.execute(
            select(LmsMaterial, LmsCourseLink.program_id)
            .join(LmsCourseLink, LmsCourseLink.id == LmsMaterial.link_id)
            .where(
                LmsMaterial.user_id == ctx.user_id,
                LmsMaterial.item_id.in_(event.data["item_ids"]),
                LmsMaterial.state == "synced",
            )
        )
    ).all()
    for mat, _ in found:
        enter(mat, "deleted", ctx.now)
    for program_id in {program_id for _, program_id in found}:
        events.publish(ctx, UPDATED, {"program_id": program_id})


def _restorable(ctx: SyncCtx, link: LmsCourseLink) -> bool:
    """Only where the materials sync: elsewhere nothing would bring a removed one back."""
    return link.sync_enabled and (material_settings(ctx, link.course_id)).sync


def restore(ctx: SyncCtx, material_id: str) -> str:
    """A material the user deleted comes in again, quietly, with a sync queued now. Returns its
    Program."""
    mat = ctx.db.get(LmsMaterial, material_id)
    if mat is None or mat.user_id != ctx.user_id:
        raise not_found("lms_material", material_id)
    link = ctx.db.get(LmsCourseLink, mat.link_id)
    assert link is not None
    hold(ctx, link)
    ctx.db.refresh(mat)
    if mat.state != "dismissed" or not _restorable(ctx, link):
        raise lms_error("lms.sync_nothing_to_resolve")
    enter(mat, "restored", ctx.now)
    sync_queue(ctx, [link], manual=True)
    return link.program_id


def restore_all(ctx: SyncCtx, program_id: str) -> None:
    """Every material the user deleted in the Program's syncing courses comes in again, as with
    `restore`: all in this transaction, one sync queued per course."""
    academics.get_program_row(ctx, program_id)  # owned, or not found
    links = [li for li in service.program_links(ctx, program_id) if _restorable(ctx, li)]
    if not links:
        return
    hold(ctx, links[0])  # the database's write lock: one for every course
    by_id = {li.id: li for li in links}
    restored: dict[str, LmsCourseLink] = {}
    for mat in ctx.db.scalars(
        select(LmsMaterial)
        .where(
            LmsMaterial.user_id == ctx.user_id,
            LmsMaterial.link_id.in_(list(by_id)),
            LmsMaterial.state == "dismissed",
        )
        .execution_options(populate_existing=True)
    ):
        enter(mat, "restored", ctx.now)
        restored[mat.link_id] = by_id[mat.link_id]
    if restored:
        sync_queue(ctx, list(restored.values()), manual=True)


def removable(ctx: SyncCtx, links: list[LmsCourseLink]) -> list[tuple[LmsMaterial, FilesItem]]:
    """The materials "Not syncing for now" offers to remove (M09 表 5c, row 9): followed, read
    from the platform (no copy), refused or hidden by it (`sync_state.Item.removable`)."""
    syncs = sync_state.course_syncs(ctx, links)
    return [
        (i.material, i.file)
        for c in syncs.values()
        for i in c.items
        if i.removable and i.material is not None and i.file is not None
    ]


def _remove(ctx: SyncCtx, mat: LmsMaterial, row: FilesItem) -> None:
    """Table 4a, "remove in Not syncing for now": dismissed first, so `on_item_deleting` finds
    nothing left to dismiss; then the course file goes."""
    enter(mat, "removed", ctx.now)
    sources.purge_items(ctx, [row])


def remove_unreadable(ctx: SyncCtx, material_id: str) -> str:
    """Removes one material listed under "Not syncing for now" that has no local copy. Returns
    its Program."""
    mat = ctx.db.get(LmsMaterial, material_id)
    if mat is None or mat.user_id != ctx.user_id:
        raise not_found("lms_material", material_id)
    link = ctx.db.get(LmsCourseLink, mat.link_id)
    assert link is not None
    hold(ctx, link)
    row = dict((m.id, row) for m, row in removable(ctx, [link])).get(mat.id)
    if row is None:
        raise lms_error("lms.sync_nothing_to_resolve")
    _remove(ctx, mat, row)
    events.publish(ctx, UPDATED, {"program_id": link.program_id})
    return link.program_id


def remove_all_unreadable(ctx: SyncCtx, program_id: str) -> None:
    """Removes every such material of the Program, in one transaction."""
    academics.get_program_row(ctx, program_id)  # owned, or not found
    links = service.program_links(ctx, program_id)
    if links:
        hold(ctx, links[0])  # the database's write lock: one for every course
    found = removable(ctx, links)
    if not found:
        raise lms_error("lms.sync_nothing_to_resolve")
    for mat, row in found:
        _remove(ctx, mat, row)
    events.publish(ctx, UPDATED, {"program_id": program_id})


def _scope_links(ctx: SyncCtx, scope: MaterialsScope) -> list[LmsCourseLink]:
    """The links where the setting was changed: a Program's, like its settings, or one course's."""
    if scope.program_id is not None:
        academics.get_program_row(ctx, scope.program_id)  # owned, or not found
        return service.program_links(ctx, scope.program_id)
    course_id = scope.course_id or ""
    academics.get_course_row(ctx, course_id)  # owned, or not found
    link = service.link_row(ctx, course_id)
    if link is None:
        raise lms_error("lms.course_not_linked")
    return [link]


def _held_links(links: list[LmsCourseLink], ctx: SyncCtx) -> list[LmsCourseLink]:
    """Of `links`, the courses whose materials no longer sync."""
    settings = materials_of(ctx, [li.course_id for li in links])
    return [li for li in links if not settings[li.course_id].sync]


def _left(ctx: SyncCtx, link: LmsCourseLink) -> tuple[list[LmsMaterial], list[FilesItem]]:
    """The materials the sync left in the course files and their items, without the ones the
    user chose to keep for themselves (saved from the Canvas tab, or "Save in Semestra" on the
    file): those are the user's own decision, and are neither counted nor removed."""
    mats = [
        m
        for m in ctx.db.scalars(
            select(LmsMaterial)
            .where(LmsMaterial.link_id == link.id, LmsMaterial.state == "synced")
            .execution_options(populate_existing=True)
        )
        if m.item_id
    ]
    rows = {
        r.id: r
        for r in sources.find_items(ctx, [m.item_id for m in mats if m.item_id])
        if r.keep_copy is not True
    }
    mats = [m for m in mats if m.item_id in rows]
    return mats, [rows[m.item_id] for m in mats if m.item_id]


def held(ctx: SyncCtx, scope: MaterialsScope) -> HeldMaterials:
    """What turning the materials sync off left in the course files (they stay, no longer
    updated), so the user can take it out (`remove_held`)."""
    out = HeldMaterials(courses=0, local=0, online=0)
    for link in _held_links(_scope_links(ctx, scope), ctx):
        _, rows = _left(ctx, link)
        if not rows:
            continue
        local = sum(1 for r in rows if has_copy(r))
        out.courses += 1
        out.local += local
        out.online += len(rows) - local
    return out


def remove_held(ctx: SyncCtx, scope: MaterialsScope) -> HeldMaterials:
    """Deletes the materials left in the course files after their sync was turned off, local
    copies too, except the ones the user kept for themselves (`_left`). They are not dismissed:
    turning the sync on again brings them back (`absent`), unlike a material the user deleted by
    hand."""
    scoped = _scope_links(ctx, scope)
    if not scoped:
        raise lms_error("lms.sync_nothing_to_resolve")
    hold(ctx, scoped[0])  # the database's write lock: one for every course
    # The settings are read under the lock, like a sync stage does (`run`).
    links = _held_links(scoped, ctx)
    if not links:
        raise lms_error("lms.sync_nothing_to_resolve")
    for link in links:
        mats, rows = _left(ctx, link)
        if not mats:
            continue
        # Before the items go, so `on_item_deleting` does not take them as the user's deletes.
        for mat in mats:
            enter(mat, "released", ctx.now)
        sources.purge_items(ctx, rows)
        events.publish(ctx, UPDATED, {"program_id": link.program_id})
    return held(ctx, scope)


@events.subscribe("settings.values.updated", in_transaction=True)
def on_store_changing(ctx: SyncCtx, event: Event) -> None:
    """The way a course keeps its materials changed (its own value, or its Program's it
    follows): the choices made for single files there are cleared, so every file follows the
    new setting (owner 2026-11-19: the last change the user made wins). In the settings'
    transaction, before the change is applied after it commits (`on_settings_changed`)."""
    data = event.data
    scope = data.get("scope")
    if (
        data.get("namespace") != "lms.materials"
        or "store" not in (data.get("changed") or [])
        or not isinstance(scope, dict)
    ):
        return
    if scope.get("type") == "program" and isinstance(program_id := scope.get("id"), str):
        every = service.program_links(ctx, program_id)
        resolved = settings_service.get_values_many(
            ctx, "lms.materials", "course", [li.course_id for li in every]
        )
        links = [li for li in every if resolved[li.course_id].sources.get("store") != "course"]
    elif scope.get("type") == "course" and isinstance(scope_id := scope.get("id"), str):
        link = service.link_row(ctx, scope_id)
        links = [link] if link is not None else []
    else:
        return
    for link in links:
        sources.reset_copy_choices(ctx, synced_items(ctx, link.id))


# The settings that change what the course's materials bring in (M09 §4.6, "设置").
WAYS_IN = frozenset({"announcement_attachments", "entry_folders", "calendar_links"})
# Those of them that bring materials in when turned on.
BRINGING = frozenset({"announcement_attachments", "calendar_links"})


@events.subscribe("settings.values.updated")
def on_settings_changed(ctx: SyncCtx, event: Event) -> None:
    """The materials settings of a Program or a course changed: turned on, the courses sync
    now and quietly, as at first (what came meanwhile is not told as new); a new way of keeping
    them applies at once (local copies let go, or stored). A course with its own value is left
    alone by a change to its Program's (`material_settings` reads what applies)."""
    data = event.data
    scope = data.get("scope")
    changed = set(data.get("changed") or [])
    if data.get("namespace") != "lms.materials" or not isinstance(scope, dict):
        return
    if scope.get("type") == "program" and isinstance(program_id := scope.get("id"), str):
        links = service.program_links(ctx, program_id)
    elif scope.get("type") == "course" and isinstance(scope_id := scope.get("id"), str):
        link = service.link_row(ctx, scope_id)
        links = [link] if link is not None else []
    else:
        return
    turned_on: list[LmsCourseLink] = []
    again: list[LmsCourseLink] = []
    for link in links:
        if not link.sync_enabled:
            continue
        cfg = material_settings(ctx, link.course_id)
        if "sync" in changed and cfg.sync:
            # What the platform added while off is not news: the next run is quiet again.
            link.materials_settled_at = None
            turned_on.append(link)
        if changed & WAYS_IN and cfg.sync and link not in turned_on:
            # What the course's materials bring in changed: the course syncs now, so what it
            # turns on is there this round (M09 §4.6, "设置"). What a way in turned on brings is
            # what the platform had all along, not news: that run is quiet, as at first.
            if any(getattr(cfg, name) for name in changed & BRINGING):
                link.materials_settled_at = None
            again.append(link)
        if "store" in changed and cfg.store == "local":
            sources.apply_copies(ctx, synced_items(ctx, link.id), True)
        elif "store" in changed and cfg.sync:
            # Read from the platform again: the copies go with the next run, once it has read
            # the course whole (they may be the only ones left of a course closed there).
            again.append(link)
    sync_queue(ctx, [*turned_on, *(li for li in again if li not in turned_on)])
