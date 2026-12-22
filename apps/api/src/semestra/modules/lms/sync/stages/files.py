"""The `files` stage of the course sync (M09 §4.2): the course's files, pages and links on the
platform become items of the course's files (M07), in the folders they are in on the platform
(`material_reads` reads them and tells what left).

Every item keeps following the platform: a changed file is read again, a renamed one renamed.
By default nothing is copied: an item follows the platform (`source_kind` `lms`; which file or
page it is, its `LmsMaterial.item_id` says, M09 §4.6) and M07 reads the bytes from the platform
when they are needed (`material_items.open_source`, its content source), so the materials take
none of the user's storage. With the course's `store`
setting at `local` (M11 namespace `lms.materials`, Program and course) a local copy is kept too,
so they open after the platform course closes (`sources.apply_copies`; the user may choose
otherwise for one file). Their text is read and indexed like any file's (M07's `auto_index`),
for search and Sem.

Each platform item has a row in `lms_materials` (`LmsMaterial`, whose states are explained
there) with its item and what was last applied (platform title, content version, name, place).
The user's changes always win: a moved item stays where they put it (an item is placed once,
when it comes in; one the sync put somewhere else than its place now is offered to move back by
the course's "Organize", `material_items.homes`), a renamed one keeps their name, a deleted one
is not brought back until they restore it (`dismissed`). A folder of a place the user deleted is
not made again: its new items go to the folder above.

An item gone from the platform (table 3c) becomes `absent`: one saved in Semestra stays as the
user's own file (`handed_over`), one read online is removed (`gone`); either comes in again if
the platform shows it again. One locked on the platform is still there: it stays as it was.
What left, and what came in or changed, shows in the status panel's recent updates (`change`);
new ones are marked unseen in the files and told by notification. Not until the course has
settled (`materials_settled_at`, the first run that brought everything in): linking a course is
quiet.

A run reads the platform first, then, under the write lock (a batch of new items at a time,
each in a transaction of its own: `_write`), takes what happened to each material to
`materials.enter` its next state (table 4a).
"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import select

from semestra.core.context import AnyCtx, Ctx, SyncCtx
from semestra.modules.files import sources
from semestra.modules.files.models import FilesItem
from semestra.modules.files.source_folders import SourceFolders
from semestra.modules.lms import material_reads
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.material_reads import Found, Key, Material
from semestra.modules.lms.materials import Impossible, enter, has_copy, note
from semestra.modules.lms.models import LmsCourseLink, LmsMaterial
from semestra.modules.lms.providers import Call
from semestra.modules.lms.rules import Presence
from semestra.modules.lms.settings import MaterialSettings
from semestra.modules.lms.settings import materials as material_settings
from semestra.modules.lms.sync.round import SyncRound
from semestra.modules.lms.sync.stage import (
    Notice,
    Part,
    Shared,
    StageResult,
    SyncStage,
    hold,
    one_item,
)

# New items written in one transaction: a run brings in all it found, a batch at a time, so the
# write lock is let go between them.
BATCH = 100

# A file the platform failed to give is read again after this; a copy it refused to give (the
# file unpublished, or not there) is asked for again after it too.
RETRY_AFTER = timedelta(hours=1)

REFUSED = frozenset(("lms.not_found", "lms.forbidden"))


def _create(
    ctx: SyncCtx,
    link: LmsCourseLink,
    b: Bound,
    m: Material,
    folder_id: str | None,
    *,
    unseen: bool,
) -> FilesItem:
    if m.kind == "link":
        return sources.add_remote_link(
            ctx, link.course_id, folder_id, url=m.url or "", title=m.title, version=m.version
        )
    return sources.add_remote_file(
        ctx,
        link.course_id,
        folder_id,
        name=m.title,
        mime=m.mime,
        size=m.size,
        version=m.version,
        url=m.web_url,
        modified_at=m.modified_at,
        unseen=unseen,
    )


def _title(m: Material, mat: LmsMaterial, row: FilesItem) -> tuple[str | None, bool]:
    """The platform's title for the item while its name here is the one the sync gave (None once
    the user renamed it), and whether the item is named anew: when its name here would change
    (not on every new spelling of the title), which also mends a name an older sync cut at a
    slash."""
    title = None if row.display_name != mat.name else m.title
    return title, title is not None and sources.name_from_source(title) not in ("", mat.name)


def _follow(ctx: SyncCtx, m: Material, mat: LmsMaterial, row: FilesItem, reread: set[str]) -> bool:
    """The item follows the platform's, except where the user changed it: a new name unless
    they renamed it, new contents (read again only when the bytes changed, not on a rename; a
    local copy is let go until stored again). True when the contents changed. `mat.name` is
    what the sync named it: the user's own name never takes its place, so it stays theirs."""
    title, retitled = _title(m, mat, row)
    changed = sources.source_changed(row, m.version)
    if m.kind == "link":
        if changed or retitled:
            sources.update_link(ctx, row, url=m.url or row.url or "", name=title, version=m.version)
    elif changed:
        sources.update_remote_file(
            ctx,
            row,
            name=title,
            mime=m.mime,
            size=m.size,
            version=m.version,
            url=m.web_url,
            modified_at=m.modified_at,
        )
    elif retitled and title is not None:
        sources.rename_synced(ctx, row, title)
    if not changed and row.id in reread:
        # Read again when M07's reader changed since (a page's formulas) or its scanned pages
        # waited out the monthly AI limit (`Found.reread` had the platform read it this round);
        # not a change of the platform's, so not told as one.
        sources.retry_synced(ctx, row)
    if title is not None:
        mat.name = row.display_name  # as named now (made unique in its folder)
    sources.note_source_modified(row, m.modified_at)  # read the first time, or a rename moved it
    return changed


def _seen(mat: LmsMaterial, m: Material) -> None:
    """What this run saw of the platform's item; what it did not read again stays. Its version
    only while it has no followed item, whose own version it is then (M09 §4.6)."""
    mat.title = m.title
    if m.path is not None:  # else this run found it only by a way in that is no place: as it was
        mat.path = [list(level) for level in m.path]
    mat.version = m.version if mat.state != "synced" else None
    if m.links is not None:
        mat.links = m.links
    if m.attached is not None:  # else this run did not read every way in whole: as it was
        mat.attached = m.attached
    if m.kind == "file":
        # As this round gave it: none when it came only as an attachment (opened by the
        # announcement's own address).
        mat.download_url = m.download_url


def _retry_due(row: FilesItem, now: datetime) -> bool:
    """A file the platform did not give (it was down, the credentials were missing) is read
    again: at once when it never was, else after `RETRY_AFTER`."""
    if row.doc_status != "failed" or not sources.remote(row):
        return False
    code = row.doc_error_code or ""
    if code == sources.SOURCE_UNREAD:
        return True
    return code.startswith("lms.") and now - row.updated_at >= RETRY_AFTER


def _copy_due(row: FilesItem, now: datetime) -> bool:
    """A local copy the platform refused to give is asked for again after `RETRY_AFTER`, not on
    every run."""
    return row.copy_error_code not in REFUSED or now - row.updated_at >= RETRY_AFTER


def _material(ctx: SyncCtx, link: LmsCourseLink, m: Material) -> LmsMaterial:
    mat = LmsMaterial(user_id=ctx.user_id, link_id=link.id, kind=m.kind, external_id=m.external_id)
    ctx.db.add(mat)
    return mat


@dataclass
class _Run:
    link: LmsCourseLink
    b: Bound
    sync_round: SyncRound
    found: Found
    verdicts: dict[Key, Presence]
    result: StageResult = field(default_factory=StageResult)
    # Materials written by an earlier batch of this run.
    applied: set[Key] = field(default_factory=lambda: set[Key]())
    # Materials whose write failed this run (M09 table 5b, row 7): left as they were.
    failed: set[Key] = field(default_factory=lambda: set[Key]())


def _known(ctx: SyncCtx, link: LmsCourseLink) -> dict[Key, LmsMaterial]:
    query = select(LmsMaterial).where(LmsMaterial.link_id == link.id)
    return {(r.kind, r.external_id): r for r in ctx.db.scalars(query)}


async def run(ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> StageResult:
    known, cfg = await ctx.run(_known_and_settings, link)
    found = await material_reads.read(ctx, link, b, sync_round, known, cfg)
    verdicts = await material_reads.judge(ctx, link, b, sync_round, found)
    r = _Run(link, b, sync_round, found, verdicts)
    # Written a batch at a time, each in a transaction of its own: a large course comes in whole
    # in one run without holding the write lock all the while.
    while await ctx.run(_write, r):
        await ctx.commit()
    return r.result


def _known_and_settings(
    ctx: SyncCtx, link: LmsCourseLink
) -> tuple[dict[Key, LmsMaterial], MaterialSettings]:
    return _known(ctx, link), material_settings(ctx, link.course_id)


@dataclass
class _Batch:
    """What one batch of `_write` works with, shared by its materials."""

    r: _Run
    cfg: MaterialSettings
    known: dict[Key, LmsMaterial]
    rows: dict[str, FilesItem]  # the followed items, by id
    keys: dict[str | None, Key]  # which material each followed item is
    # The followed items the platform itself gave this round: only theirs is a copy let go.
    there: set[str | None]
    places: SourceFolders
    # The user's own files of the course, to tell a duplicate: worked out once, for the
    # materials that need them (table 5b, row 6).
    own: Shared[list[tuple[str, int, str | None]]]
    settled: bool
    now: datetime
    # The followed items to read again this round (`Found.reread`), checked again under the lock.
    reread: set[str]
    # Items no longer followed: gone, or the page became a list.
    left: set[str] = field(default_factory=lambda: set[str]())
    more: bool = False  # new items are left for another batch


def _write(ctx: SyncCtx, r: _Run) -> bool:
    """Applies what the run found, under the write lock: up to `BATCH` new items, then (once every
    one is in) what left the platform and the local copies. Each material on its own
    (`one_item`): one that fails is left as it was and skipped for the rest of the run. True
    when items are left for another batch."""
    w = _batch(ctx, r)
    if w is None:
        return False
    _bring(ctx, w)
    if w.more:
        return True
    _leave(ctx, w)
    _copies(ctx, w)
    if not w.settled and not r.sync_round.out_of_budget:
        r.link.materials_settled_at = w.now
    ctx.db.flush()
    return False


def _leave(ctx: SyncCtx, w: _Batch) -> None:
    """What left the platform (table 3c): one saved in Semestra stays as the user's own file, one
    read online goes. Either comes in again if the platform shows it again."""
    r = w.r
    for key, mat in w.known.items():
        if r.verdicts.get(key) != "gone" or key in r.failed:
            continue
        restored_at = mat.state_at if mat.state == "absent" and mat.quiet else None
        if restored_at is not None and restored_at > (r.sync_round.started or w.now):
            continue  # restored after this run read: left to the run after it
        row = w.rows.get(mat.item_id or "") if mat.state == "synced" else None
        with one_item(ctx, r.link, r.result, mat.kind, mat.external_id, mat.title) as item:
            _gone(ctx, w, mat, row)
        _done(ctx, w, key, item.ok)
        if item.ok and row is not None:
            w.left.add(row.id)


def _copies(ctx: SyncCtx, w: _Batch) -> None:
    """Files read again, and local copies as the setting asks: each with its material."""
    r = w.r
    store = w.cfg.store == "local"
    room = sources.room(ctx)
    in_line: list[FilesItem] = []
    for item_id, row in w.rows.items():
        key = w.keys[item_id]
        if item_id in w.left or key in r.failed:  # a failed one's objects went back expired
            continue
        retry = _retry_due(row, w.now)
        copy = _copy_due(row, w.now)
        if copy and sources.copy_in_line(row, store, release=row.id in w.there):
            in_line.append(row)  # its queued copies are dropped with the others below
            copy = False
        if not retry and not copy:
            continue
        before = room.left
        with one_item(ctx, r.link, r.result, *key, row.display_name) as item:
            if retry:
                sources.retry_synced(ctx, row)
            if copy:
                sources.apply_copies(ctx, [row], store, release=row.id in w.there, room=room)
        if not item.ok:
            r.failed.add(key)
            room.left = before  # its copy went back: so does the room it took
    # The rest are in line with the setting: only copies queued before for them are dropped.
    sources.drop_queued_copies(ctx, in_line, store)


def _batch(ctx: SyncCtx, r: _Run) -> _Batch | None:
    """Takes the write lock and reads what the batch works with. None when the sync was turned
    off meanwhile."""
    link, b, found = r.link, r.b, r.found
    hold(ctx, link, b.row)
    r.sync_round.save(ctx, link, material_reads.READABLE)
    # Under the lock: the user may have turned the sync off (and removed what it left) while the
    # platform was read; bringing it all back now would undo that.
    cfg = material_settings(ctx, link.course_id)
    if not cfg.sync:
        return None
    # Read again under the write lock: the user may have answered (deleted, moved) meanwhile.
    known = _known(ctx, link)
    rows = {
        x.id: x
        for x in sources.find_items(
            ctx, [x.item_id for x in known.values() if x.state == "synced" and x.item_id]
        )
    }
    course_id = link.course_id
    keys = {mat.item_id: key for key, mat in known.items() if mat.state == "synced"}
    return _Batch(
        r,
        cfg,
        known,
        rows,
        keys,
        # A copy is let go only when the platform gave the item itself this round (table 3c,
        # note): in a list of its own area, or read on its own. One only a module lists may be
        # refused when read (its area closed), and its copy may be the only one left.
        there={
            item_id
            for item_id, key in keys.items()
            if key in found.given and key not in found.locked
        },
        places=SourceFolders(course_id, "lms", b.provider.display_name),
        own=Shared(lambda c: sources.own_files(c, course_id)),
        # What came in before the course settled is not news.
        settled=link.materials_settled_at is not None,
        now=ctx.now,
        reread=sources.items_to_read_again(
            ctx, [row for item_id, row in rows.items() if item_id in found.reread]
        ),
    )


def _bring(ctx: SyncCtx, w: _Batch) -> None:
    """The materials the round found, up to `BATCH` new ones (`w.more`: some are left)."""
    r, found = w.r, w.r.found
    # A locked file has no download address on the platform: nor here (it stays as it was).
    for key in found.locked:
        if (mat := w.known.get(key)) is not None:
            mat.download_url = None

    added = 0
    brought: list[FilesItem] = []  # the items this batch brought in, told of together
    for key, m in found.materials.items():
        if key in r.applied or key in r.failed:
            continue
        mat = w.known.get(key)
        new = not m.is_list and (mat is None or mat.state in ("list", "absent"))
        if new:
            # New, back on the platform, restored, or a list page that has become a page.
            if added == BATCH:
                w.more = True
                break
            added += 1
        if mat is not None and _unchanged(ctx, w, m, mat):
            # `_found` would only note what the run saw (`_keep`): it cannot fail, so it needs
            # no savepoint of its own.
            _keep(w, m, mat)
            _done(ctx, w, key, True)
            continue
        created = dropped = notice = None
        with one_item(ctx, r.link, r.result, m.kind, m.external_id, m.title) as item:
            created, dropped, notice = _found(ctx, w, m, mat)
        _done(ctx, w, key, item.ok)
        if not item.ok:
            continue  # what it made went back with it, its notice too
        if created is not None:
            w.rows[created.id], w.keys[created.id] = created, key
            brought.append(created)
        if dropped is not None:
            w.left.add(dropped.id)
        if notice is not None:
            r.result.notices.append(notice)
    sources.added(ctx, brought)


def _done(ctx: AnyCtx, w: _Batch, key: Key, ok: bool) -> None:
    if ok:
        w.r.applied.add(key)
        return
    w.r.failed.add(key)
    # The folders it made went back with it: read again for the materials after it.
    w.places = SourceFolders(w.r.link.course_id, "lms", w.r.b.provider.display_name)


def _unchanged(ctx: SyncCtx, w: _Batch, m: Material, mat: LmsMaterial) -> bool:
    """A material whose `_found` would only note what the run saw (`_keep`), so it needs no
    savepoint: a dismissed one, a list page still a list, or a followed item the platform has as
    before (the same version and title, not to be read again, its folders' names as followed)."""
    if mat.state == "dismissed" or (m.is_list and mat.state == "list"):
        return True
    if m.is_list or mat.state != "synced":
        return False
    row = w.rows.get(mat.item_id or "")
    return (
        row is not None
        and not sources.source_changed(row, m.version)
        and not _title(m, mat, row)[1]
        and row.id not in w.reread
        and w.places.names_followed(ctx, m.start)
    )


def _keep(w: _Batch, m: Material, mat: LmsMaterial) -> None:
    """What `_found` does for a material `_unchanged` lets through."""
    enter(mat, "list" if m.is_list else "appeared", w.now)  # kept
    if mat.state == "synced":
        sources.note_source_modified(w.rows[mat.item_id or ""], m.modified_at)
    _seen(mat, m)


def _found(
    ctx: SyncCtx, w: _Batch, m: Material, mat: LmsMaterial | None
) -> tuple[FilesItem | None, FilesItem | None, Notice | None]:
    """A material the platform has this round: table 4a's `appeared` or `list`. The item it
    brought in, the one it no longer follows, and its notice for the user: the caller keeps
    them once the material is written."""
    link, now = w.r.link, w.now
    row = None
    if mat is not None and mat.state == "synced":
        row = w.rows.get(mat.item_id or "")
        if row is None:
            raise Impossible(f"lms material {mat.id}: synced, its item not found")
    if m.is_list:
        if mat is None:
            mat = _material(ctx, link, m)
        enter(mat, "list", now)
        _seen(mat, m)
        if row is not None:  # a page that has become a list of links
            sources.purge_items(ctx, [row])
        return None, row, None
    if mat is not None and _unchanged(ctx, w, m, mat):
        _keep(w, m, mat)
        return None, None, None
    if mat is not None and mat.state in ("synced", "dismissed"):
        enter(mat, "appeared", now)  # kept
        if row is not None:
            if _follow(ctx, m, mat, row, w.reread) and w.settled:
                note(mat, "updated", now)
            w.places.follow_names(ctx, m.start)
        _seen(mat, m)  # a dismissed one: what it links to is known without reading it every run
        return None, None, None
    news = w.settled and not (mat is not None and mat.quiet)
    folder_id = w.places.folder_at(ctx, m.start)
    row = _create(ctx, link, w.r.b, m, folder_id, unseen=news)
    if mat is None:
        mat = _material(ctx, link, m)
    enter(mat, "appeared", now, item_id=row.id)
    _seen(mat, m)
    mat.name, mat.placed_folder_id = row.display_name, folder_id
    # Most likely one of the user's own files: listed, so they can keep just one.
    if m.kind == "file" and any(
        sources.same_file((row.display_name, m.size, None), f) for f in w.own.get(ctx)
    ):
        note(mat, "duplicate", now)
    elif news:
        note(mat, "added", now)
    notice = Notice("material", m.external_id, m.title, item_id=row.id) if news else None
    return row, None, notice


def _gone(ctx: SyncCtx, w: _Batch, mat: LmsMaterial, row: FilesItem | None) -> None:
    """A known material gone from the platform (table 3c): table 4a's `gone`."""
    now = w.now
    if mat.state == "synced":
        if row is None:
            raise Impossible(f"lms material {mat.id}: synced, its item not found")
        if has_copy(row):
            enter(mat, "gone", now, item_id=row.id)
            note(mat, "handed_over", now)
            sources.detach_from_source(ctx, [row])
        else:
            enter(mat, "gone", now)
            note(mat, "gone", now)
            sources.purge_items(ctx, [row])
        return
    if mat.state == "absent":  # restored, but the platform no longer has it: told, not left waiting
        enter(mat, "gone", now)
        note(mat, "gone", now)
        return
    enter(mat, "gone", now)  # a list page


def _enabled(ctx: SyncCtx, link: LmsCourseLink, b: Bound) -> bool:
    if not {"modules", "pages", "folders", "syllabus"} & b.provider.features:
        return False
    return (material_settings(ctx, link.course_id)).sync


def _reads(link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> list[Call]:
    """The lists `material_reads.read` reads of every course (the syllabus comes with the
    course itself)."""
    del sync_round
    ext = link.external_course_id
    features = b.provider.features
    wanted = {"modules": "modules", "pages": "pages", "folders": "course_files"}
    return [Call(method, (ext,)) for feature, method in wanted.items() if feature in features]


def _names(
    ctx: SyncCtx, link: LmsCourseLink, kind: str, ids: Sequence[str]
) -> dict[str, str | None]:
    rows = ctx.db.scalars(
        select(LmsMaterial).where(
            LmsMaterial.link_id == link.id,
            LmsMaterial.kind == kind,
            LmsMaterial.external_id.in_(ids),
        )
    )
    return {m.external_id: m.title or m.name for m in rows}


FILES = SyncStage(
    "files",
    run,
    parts=(
        Part("files"),
        Part("pages"),
        Part("modules", closable=True),
        Part(material_reads.SYLLABUS_AREA, closable=True),
        Part("front_page", optional=True),
    ),
    enabled=_enabled,
    reads=_reads,
    names=_names,
)
