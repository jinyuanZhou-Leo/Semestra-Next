"""Course files (M07 §2, §4, §5): what the rest of the module shares: storage keys, finding the
user's items and folders, an item's output, names, the processing job and removing items.

Folders are in `folders`, listing and name search in `listing`, uploads and links in `items`,
several entries at once (the file page's selection) in `entries`, the storage used in `quota`."""

import re
from collections.abc import Collection, Sequence
from typing import Any, Literal

from sqlalchemy import delete, func, select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.jobs import CoreJob, enqueue_many, withdraw
from semestra.core.storage import delete_after_commit
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.files import content, indexing, readings
from semestra.modules.files.models import (
    FilesChunk,
    FilesDocument,
    FilesFolder,
    FilesIndexState,
    FilesItem,
)
from semestra.modules.files.parse.detect import DOCX, PPTX, XLSX
from semestra.modules.files.schemas import CopyOut, FileType, ItemOut, ItemRef
from semestra.modules.files.vectors import get_vector_store

PARSEABLE = frozenset({"pdf", "docx", "pptx", "xlsx", "csv", "text", "markdown", "html", "image"})
_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f]")


def storage_key(user_id: str, item_id: str) -> str:
    return f"users/{user_id}/files/{item_id}/original"


def page_image_key(user_id: str, item_id: str, document_id: str, page_no: int) -> str:
    return f"users/{user_id}/files/{item_id}/pages/{document_id}/{page_no}.png"


def get_item(ctx: SyncCtx, item_id: str) -> FilesItem:
    row = ctx.db.scalar(
        select(FilesItem).where(FilesItem.id == item_id, FilesItem.user_id == ctx.user_id)
    )
    if row is None:
        raise not_found("item", item_id)
    return row


def get_folder(ctx: SyncCtx, folder_id: str, course_id: str | None = None) -> FilesFolder:
    stmt = select(FilesFolder).where(
        FilesFolder.id == folder_id, FilesFolder.user_id == ctx.user_id
    )
    if course_id is not None:
        stmt = stmt.where(FilesFolder.course_id == course_id)
    row = ctx.db.scalar(stmt)
    if row is None:
        raise not_found("folder", folder_id)
    return row


def find_items(ctx: SyncCtx, item_ids: Sequence[str]) -> list[FilesItem]:
    """The ctx user's items with these ids (gone ones left out)."""
    if not item_ids:
        return []
    return list(
        (
            ctx.db.scalars(
                select(FilesItem).where(
                    FilesItem.user_id == ctx.user_id, FilesItem.id.in_(list(item_ids))
                )
            )
        ).all()
    )


# Targets for the assistant's confirmation cards of deletes (M12 §3.5): what goes, by name.


def preview_item_delete(ctx: SyncCtx, inp: ItemRef) -> dict[str, Any]:
    """The file by its name and where it is: its course and folder (a link, its address)."""
    row = get_item(ctx, inp.item_id)
    course = academics.get_course_row(ctx, row.course_id)
    folder = get_folder(ctx, row.folder_id).name if row.folder_id else None
    changes: list[dict[str, Any]] = [
        {"field": "course", "after": course.code or course.title},
        {"field": "folder", "after": folder},
    ]
    if row.kind == "link" and row.url:
        changes.append({"field": "url", "after": row.url})
    return {"target": row.display_name, "changes": changes}


_OFFICE_MIMES = frozenset({DOCX, PPTX, XLSX, "application/x-ole-storage"})


def file_type(mime: str | None) -> FileType:
    if mime == "application/pdf":
        return "pdf"
    if mime in _OFFICE_MIMES:
        return "office"
    if mime and mime.startswith("image/"):
        return "image"
    if mime and mime.startswith("text/"):
        return "text"
    return "other"


def item_outs(ctx: SyncCtx, rows: Sequence[FilesItem]) -> list[ItemOut]:
    doc_ids = [r.active_document_id for r in rows if r.active_document_id]
    docs = (
        {
            d.id: d
            for d in (
                ctx.db.scalars(select(FilesDocument).where(FilesDocument.id.in_(doc_ids)))
            ).all()
        }
        if doc_ids
        else {}
    )
    keys = {process_key(r): r.id for r in rows if r.doc_status in ("pending", "processing")}
    jobs: dict[str, str] = {}
    if keys:
        for key, job_id in (
            ctx.db.execute(
                select(CoreJob.dedupe_key, CoreJob.id).where(
                    CoreJob.user_id == ctx.user_id,
                    CoreJob.kind.in_(PROCESS_KINDS),
                    CoreJob.status.in_(("pending", "running")),
                    CoreJob.dedupe_key.in_(list(keys)),
                )
            )
        ).all():
            if key is not None:
                jobs[keys[key]] = job_id
    saving = _saving(ctx, [r.id for r in rows if content.follows_source(r)])
    vectors_paused = _vectors_paused(ctx, rows)
    names = content.source_names(ctx, rows)
    out: list[ItemOut] = []
    for r in rows:
        doc = docs.get(r.active_document_id or "")
        out.append(
            ItemOut(
                id=r.id,
                course_id=r.course_id,
                folder_id=r.folder_id,
                kind=r.kind,  # pyright: ignore[reportArgumentType]
                display_name=r.display_name,
                original_name=r.original_name,
                mime_type=r.mime_type,
                size_bytes=r.size_bytes,
                sha256=r.sha256,
                url=r.url,
                stored=bool(r.storage_key),
                follows_source=content.follows_source(r),
                local_copy=_copy_out(r, r.id in saving),
                pinned=r.pinned,
                source_kind=r.source_kind,  # pyright: ignore[reportArgumentType]
                source_name=names.get(r.id),
                unseen=r.unseen,
                doc_status=r.doc_status,  # pyright: ignore[reportArgumentType]
                doc_error_code=r.doc_error_code,
                page_count=doc.page_count if doc else None,
                ocr_skipped_pages=doc.ocr_skipped_pages if doc else 0,
                ocr_paused=doc.ocr_paused if doc else False,
                vectors_paused=r.id in vectors_paused,
                job_id=jobs.get(r.id),
                created_at=r.created_at,
                updated_at=r.updated_at,
                modified_at=(r.copy_modified_at if r.storage_key else None)
                or r.source_modified_at
                or r.updated_at,
            )
        )
    return out


def _vectors_paused(ctx: SyncCtx, rows: Sequence[FilesItem]) -> set[str]:
    """Which of these read files wait for the monthly AI limit for their vectors: searchable by
    keyword until then, and `jobs.retry_vectors` adds them once it lifts. Files it would not
    retry (failed `pipeline.VECTOR_RETRIES` times) or that could get no vectors anyway (no vector
    store) are not waiting."""
    from semestra.modules.files.pipeline import VECTOR_RETRIES  # pipeline imports this module

    ready = {r.id: r.active_document_id for r in rows if r.doc_status == "ready"}
    if not ready or not ai.usage_limit.limited(ctx, ai.load_config(ctx), "embedding"):
        return set()
    indexed: dict[str, tuple[str | None, int]] = {
        item_id: (document_id, failures or 0)
        for item_id, document_id, failures in ctx.db.execute(
            select(
                FilesIndexState.item_id,
                FilesIndexState.vector_document_id,
                FilesIndexState.vector_failures,
            ).where(FilesIndexState.item_id.in_(list(ready)))
        )
    }
    with_text = set(
        ctx.db.scalars(
            select(FilesChunk.document_id)
            .where(FilesChunk.document_id.in_([d for d in ready.values() if d]))
            .distinct()
        )
    )
    waiting: set[str] = set()
    for item_id, document_id in ready.items():
        vectors_of, failures = indexed.get(item_id, (None, 0))
        if document_id in with_text and vectors_of != document_id and failures < VECTOR_RETRIES:
            waiting.add(item_id)
    # This month's spending is read only when a file is waiting: usually none is.
    if not waiting or not ai.usage_limit.paused(ctx):
        return set()
    if not get_vector_store().available(ctx.db):
        return set()
    return waiting


STORE_KINDS = ("files.store_copy", "files.store_synced_copies")


def _saving(ctx: SyncCtx, item_ids: Sequence[str]) -> set[str]:
    """Which of these items a copy job is storing or about to store."""
    if not item_ids:
        return set()
    return {
        str(i)
        for i in ctx.db.scalars(
            select(CoreJob.subject_id).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind.in_(STORE_KINDS),
                CoreJob.subject_id.in_(list(item_ids)),
                CoreJob.status.in_(("pending", "running")),
            )
        )
    }


def _copy_out(row: FilesItem, saving: bool) -> CopyOut | None:
    if not content.follows_source(row):
        return None
    if not row.storage_key:
        state = "saving" if saving else "failed" if row.copy_error_code else "online"
    elif row.copy_version != row.source_version:
        state = "outdated"
    else:
        state = "saved"
    return CopyOut(
        state=state,
        error_code=row.copy_error_code if state in ("failed", "outdated") else None,
        saved_version_at=row.copy_modified_at if row.storage_key else None,
    )


def item_out(ctx: SyncCtx, row: FilesItem) -> ItemOut:
    return (item_outs(ctx, [row]))[0]


def clean_name(name: str) -> str:
    cleaned = _UNSAFE_NAME.sub("", name).strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned:
        raise AppError("common.validation", 422, errors=[{"loc": ["name"], "code": "invalid"}])
    return cleaned


def safe_name(filename: str | None) -> str:
    """An uploaded file's name: what follows its last slash (browsers may send a path)."""
    name = _UNSAFE_NAME.sub("", (filename or "").replace("\\", "/").rsplit("/", 1)[-1]).strip()
    return name[:255] or "file"


def name_from_source(title: str, fallback: str = "") -> str:
    """A source's title as a name here (an item's or a folder's): a title, not a path, so a
    slash reads as a dash ("Week 1/2" → "Week 1-2") rather than cutting it; `fallback` when
    nothing is left."""
    name = _UNSAFE_NAME.sub("", title.replace("/", "-").replace("\\", "-")).strip()
    return name[:255] or fallback


def refuse_none(fields: list[str]) -> None:
    """A name or a pin can't be cleared: null is refused rather than ignored, so a write never
    looks like it changed something it left alone."""
    if fields:
        errors = [{"loc": [f], "code": "none_not_allowed"} for f in fields]
        raise AppError("common.validation", 422, errors=errors)


PROCESS_KINDS = ("files.process", "files.process_synced")


def process_key(row: FilesItem) -> str:
    """The processing jobs' dedupe key: one read per item and version (`content.version`)."""
    return f"{row.id}:{content.version(row)}"


# Who asks for a file to be read: the user (reprocess, retry), its upload, the source that keeps
# it in step (new, changed, new bytes stored, retried after the source failed), or a backup
# restore.
Reader = Literal["user", "upload", "source", "restore", "upgrade"]


# Items per round of `request_reads`, well under SQLite's limit on bound parameters.
_READ_BATCH = 500


def request_reads(ctx: SyncCtx, rows: Sequence[FilesItem], by: Reader) -> None:
    """The one way into `pending`: the items' text is to be read. Whether each is read now:

    - the user asked: always, in the user's queue (`files.process`), ahead of synced files,
      and afresh (`ProcessPayload.fresh`);
    - an upload or its source: as the course's `auto_index` says (else `none`, read when asked);
      a source's in the queue behind it (`files.process_synced`);
    - a backup restore: what was read when the backup was made is read again (from the backup's
      text of it, if it has one: `readings.py`), the rest as `auto_index` says;
    - a reader that changed (`upgrade`, `jobs.reread_outdated`): a file of the user's own that
      was read is read again, behind the user's own reads.

    A job queued for an older version of an item (or, for the user, behind the synced files)
    is withdrawn; one running reads again once it ends (`again`), and a result for a version the
    item no longer has is dropped (`pipeline._activate`). The caller makes sure the items can be
    read (`content.has_content`) and tells of their change (`files.item.*`). A batch takes the
    same statements as one item: each course's settings, the items' jobs and the new ones are
    read and written together."""
    for start in range(0, len(rows), _READ_BATCH):
        _request_reads(ctx, rows[start : start + _READ_BATCH], by)


def _request_reads(ctx: SyncCtx, rows: Sequence[FilesItem], by: Reader) -> None:
    from semestra.modules.files import settings
    from semestra.modules.files.jobs import ProcessPayload

    def forced(row: FilesItem) -> bool:
        """Read whatever its course says; the rest are read as their course's `auto_index` says."""
        return by == "user" or (by in ("restore", "upgrade") and row.doc_status == "ready")

    courses = {row.course_id for row in rows if not forced(row)}
    auto = settings.auto_index_many(ctx, list(courses)) if courses else {}
    wanted: list[FilesItem] = []
    for row in rows:
        row.doc_error_code, row.updated_at = None, ctx.now
        if forced(row) or auto[row.course_id]:
            row.doc_status = "pending"
            wanted.append(row)
        else:
            row.doc_status = "none"
    if not wanted:
        ctx.db.flush()
        return
    keys = {row.id: process_key(row) for row in wanted}
    fresh_keys: set[str] = set()
    if by != "user":
        # A reading the user asked for that waits for the running one (`next_payload`) stays
        # fresh: a read that happens on its own meanwhile asks for the same reading again.
        running = ctx.db.scalars(
            select(CoreJob).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.dedupe_key.in_(list(keys.values())),
                CoreJob.status == "running",
            )
        )
        fresh_keys = {
            job.dedupe_key
            for job in running
            if job.dedupe_key and (job.next_payload or {}).get("fresh")
        }

    def synced(row: FilesItem) -> bool:
        return by in ("source", "upgrade") or (by == "restore" and content.follows_source(row))

    def fresh(row: FilesItem) -> bool:
        return by == "user" or keys[row.id] in fresh_keys

    by_id = {row.id: row for row in wanted}
    pending = ctx.db.scalars(
        select(CoreJob).where(
            CoreJob.user_id == ctx.user_id,
            CoreJob.kind.in_(PROCESS_KINDS),
            CoreJob.subject_id.in_(list(by_id)),
            CoreJob.status == "pending",
        )
    )
    stale = []
    for job in pending:
        row = by_id[job.subject_id or ""]
        kind = PROCESS_KINDS[1] if synced(row) else PROCESS_KINDS[0]
        if (
            job.dedupe_key != keys[row.id]
            or (job.kind != kind and kind == PROCESS_KINDS[0])
            or (fresh(row) and not job.payload.get("fresh"))
        ):
            stale.append(job.id)
    withdraw(ctx, stale)
    ctx.db.flush()
    for kind in PROCESS_KINDS:
        batch = [
            (
                ProcessPayload(item_id=row.id, version=content.version(row), fresh=fresh(row)),
                keys[row.id],
            )
            for row in wanted
            if (PROCESS_KINDS[1] if synced(row) else PROCESS_KINDS[0]) == kind
        ]
        if batch:
            enqueue_many(ctx, kind, batch, again=True)


def delete_item(ctx: SyncCtx, item_id: str) -> None:
    row = get_item(ctx, item_id)
    purge_items(ctx, [row])


def purge_items(ctx: SyncCtx, rows: Sequence[FilesItem]) -> None:
    """Deletes items with their documents, index entries and stored objects.

    The objects are removed after the transaction commits, so a rollback never loses a file.
    The module keeping an item (its `source_kind`) is told in this transaction first
    (`files.item.deleting`, once per keeping module with the ids), so its own records never
    name an item that is gone. One `files.item.deleted` names them all after the commit.
    """
    if not rows:
        return
    kept: dict[str, list[str]] = {}
    for row in rows:
        if row.source_kind:
            kept.setdefault(row.source_kind, []).append(row.id)
    for source_kind, item_ids in kept.items():
        events.publish_in_transaction(
            ctx,
            "files.item.deleting",
            {"item_ids": item_ids, "source_kind": source_kind},
        )
    ids = [r.id for r in rows]
    doc_ids = list(
        (ctx.db.scalars(select(FilesDocument.id).where(FilesDocument.item_id.in_(ids)))).all()
    )
    keys = indexing.delete_documents(ctx.db, get_vector_store(), doc_ids)
    keys += [r.storage_key for r in rows if r.storage_key]
    # A restored file's text, until it is processed.
    keys += [readings.key(r.user_id, r.id) for r in rows if r.kind == "file"]
    ctx.db.execute(delete(FilesIndexState).where(FilesIndexState.item_id.in_(ids)))
    ctx.db.execute(delete(FilesItem).where(FilesItem.id.in_(ids)))
    delete_after_commit(ctx, keys)
    events.publish(
        ctx,
        "files.item.deleted",
        {"item_ids": ids, "course_ids": sorted({r.course_id for r in rows}), "sourced": bool(kept)},
    )


def items_created(ctx: SyncCtx, course_id: str, rows: Sequence[FilesItem], **extra: object) -> None:
    """One `files.item.created` for files added to a course together, with `sourced` as in
    `item_updated`."""
    events.publish(
        ctx,
        "files.item.created",
        {
            "item_ids": [row.id for row in rows],
            "course_id": course_id,
            "sourced": any(row.source_kind is not None for row in rows),
        }
        | extra,
    )


# What the user's own edits and a new read change (`files.item.updated`'s `fields`).
READ_FIELDS = ("doc_status", "doc_error_code", "job_id")


def item_updated(
    ctx: SyncCtx,
    row: FilesItem,
    *,
    fields: Collection[str] | None,
    sourced: bool | None = None,
) -> None:
    """`files.item.updated` for one file. `fields` names what changed, as `ItemOut` fields, so a
    page refetches only what they show (a rename or pin does not change the storage used, M00
    §4.7); None for a change that may touch anything (its source's new version, its copy), and
    the event then has no `fields`. `sourced` says whether a source keeps it (or kept it until
    this change: `sources.detach_from_source` passes True), so a module counting a source's files
    (M09's materials) refetches for those only, not for the user's own. Timestamps
    (`updated_at`, `modified_at`) are never listed: they change with any edit. Keeping or
    letting go of a copy passes None."""
    assert fields is None or set(fields) <= ItemOut.model_fields.keys(), fields
    data: dict[str, Any] = {
        "item_id": row.id,
        "course_id": row.course_id,
        "sourced": row.source_kind is not None if sourced is None else sourced,
    }
    if fields is not None:
        data["fields"] = sorted(fields)
    events.publish(ctx, "files.item.updated", data)


def course_usage(ctx: SyncCtx, course_ids: list[str]) -> dict[str, int]:
    """What `purge_courses` deletes that a person counts: the courses' files."""
    count = ctx.db.scalar(
        select(func.count())
        .select_from(FilesItem)
        .where(FilesItem.user_id == ctx.user_id, FilesItem.course_id.in_(course_ids))
    )
    return {"items": count or 0}


def purge_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    rows = list(
        (
            ctx.db.scalars(
                select(FilesItem).where(
                    FilesItem.user_id == ctx.user_id, FilesItem.course_id.in_(course_ids)
                )
            )
        ).all()
    )
    purge_items(ctx, rows)
    ctx.db.execute(
        delete(FilesFolder).where(
            FilesFolder.user_id == ctx.user_id, FilesFolder.course_id.in_(course_ids)
        )
    )
