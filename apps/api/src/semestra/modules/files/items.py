"""Adding and changing course files (M07 §2): uploads (staged before any database write),
files other modules save, links, renaming and moving one item, reading it again."""

import re
from collections.abc import AsyncIterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import anyio
from sqlalchemy import ColumnElement, func, select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError
from semestra.core.storage import (
    StorageUsage,
    StoredObject,
    charge,
    discard_on_error,
    get_storage,
    stage,
)
from semestra.core.urls import split_url
from semestra.modules.academics import service as academics
from semestra.modules.files import content, folders, service
from semestra.modules.files.models import FilesItem
from semestra.modules.files.schemas import (
    DuplicateFile,
    ItemOut,
    ItemRef,
    ItemUpdateInput,
    SourceKind,
)
from semestra.parsing import detect
from semestra.parsing.detect import Detected


def check_upload_target(ctx: SyncCtx, course_id: str, folder_id: str | None) -> None:
    academics.get_course_row(ctx, course_id)
    folders.check_in_course(ctx, course_id, folder_id)


@dataclass(frozen=True)
class StagedFile:
    """Bytes already in storage, not yet in the database (see `stage_file`)."""

    item_id: str
    name: str
    stored: StoredObject
    mime: str
    supported: bool


async def stage_file(
    ctx: Ctx,
    *,
    filename: str | None,
    stream: AsyncIterable[bytes],
    reserved: int = 0,
    replaces: int = 0,
    usage: StorageUsage | None = None,
) -> StagedFile:
    """Writes one upload to storage, cut off above the per-file limit or the quota left after
    `reserved` bytes this request already staged (`usage`: the storage used, read once for the
    request's files; `replaces`: bytes of a stored object the caller removes with the rows). No
    database write happens here, so no write lock is held while the bytes arrive;
    `add_staged_files` makes the rows."""
    cap = ctx.settings.files_max_upload_bytes
    item_id = new_id()
    staged = await stage(
        ctx,
        service.storage_key(ctx.user_id, item_id),
        stream,
        cap=cap,
        too_large=AppError("files.too_large", 413, max=cap),
        reserved=reserved,
        replaces=replaces,
        keep=True,
        current=usage,
    )
    name = service.safe_name(filename)
    async with discard_on_error(ctx, [staged.key]):
        detected = await anyio.to_thread.run_sync(detect, staged.data, name)
    return StagedFile(
        item_id, name, staged.stored, detected.mime, detected.kind in service.PARSEABLE
    )


async def add_staged_files(
    ctx: Ctx,
    course_id: str,
    folder_id: str | None,
    staged: Sequence[StagedFile],
    source_kind: SourceKind | None = None,
    uploaded: bool = False,
) -> list[FilesItem]:
    """Creates the rows for staged files and checks the quota again with them counted
    (`charge`). Nothing is committed here; on error the staged bytes are deleted. `uploaded`:
    the user put them here themselves (what a routine on new course files runs on, M12)."""
    async with discard_on_error(ctx, [file.stored.key for file in staged]):
        rows = await ctx.run(_insert, course_id, folder_id, staged, source_kind)
    await ctx.run(_announce_staged, rows, course_id, uploaded)
    return rows


def add_staged(
    ctx: SyncCtx, course_id: str, folder_id: str | None, staged: Sequence[StagedFile]
) -> list[FilesItem]:
    """`add_staged_files` in the caller's database work (inside its savepoint, say), for a
    caller that deletes the staged bytes itself when this raises."""
    rows = _insert(ctx, course_id, folder_id, staged, None)
    _announce_staged(ctx, rows, course_id, False)
    return rows


def _insert(
    ctx: SyncCtx,
    course_id: str,
    folder_id: str | None,
    staged: Sequence[StagedFile],
    source_kind: SourceKind | None,
) -> list[FilesItem]:
    rows = [
        FilesItem(
            id=file.item_id,
            user_id=ctx.user_id,
            course_id=course_id,
            folder_id=folder_id,
            kind="file",
            display_name=file.name,
            original_name=file.name,
            mime_type=file.mime,
            size_bytes=file.stored.size,
            sha256=file.stored.sha256,
            storage_key=file.stored.key,
            source_kind=source_kind,
            doc_status="none" if file.supported else "unsupported",
            doc_error_code=None if file.supported else "files.unsupported_type",
            created_at=ctx.now,
            updated_at=ctx.now,
        )
        for file in staged
    ]
    ctx.db.add_all(rows)
    charge(ctx)
    return rows


def _announce_staged(
    ctx: SyncCtx, rows: Sequence[FilesItem], course_id: str, uploaded: bool
) -> None:
    service.request_reads(ctx, [row for row in rows if row.doc_status != "unsupported"], "upload")
    service.items_created(
        ctx,
        course_id,
        rows,
        **({"uploaded": True, "names": [row.display_name for row in rows]} if uploaded else {}),
    )


def find_duplicate(
    ctx: SyncCtx,
    course_id: str,
    *,
    name: str,
    size: int,
    sha256: str | None = None,
    own_only: bool = False,
) -> FilesItem | None:
    """A file of the course that is most likely the same file (`same_file`). `own_only`: only
    files that follow no source (what the user put there)."""
    stmt = select(FilesItem).where(
        FilesItem.user_id == ctx.user_id,
        FilesItem.course_id == course_id,
        FilesItem.kind == "file",
        _same_as(name, size, sha256),
    )
    if own_only:
        stmt = stmt.where(FilesItem.source_kind.is_(None))
    return ctx.db.scalar(stmt.limit(1))


def own_files(ctx: SyncCtx, course_id: str) -> list[tuple[str, int, str | None]]:
    """The course's files that follow no source (what the user put there), as `same_file`
    compares them: for checking a batch of incoming files with one query."""
    rows = ctx.db.execute(
        select(FilesItem.display_name, FilesItem.size_bytes, FilesItem.sha256).where(
            FilesItem.user_id == ctx.user_id,
            FilesItem.course_id == course_id,
            FilesItem.kind == "file",
            FilesItem.source_kind.is_(None),
        )
    )
    return [(name, size or 0, sha) for name, size, sha in rows]


def same_file(a: tuple[str, int, str | None], b: tuple[str, int, str | None]) -> bool:
    """The one rule for “the same file” (name, size, sha256): the same bytes, or the same name
    (any case) and size. A file read from its source has no hash of its bytes here, so it
    matches by name and size only. `_same_as` is the same rule as a query."""
    return bool(a[2] and a[2] == b[2]) or (a[0].lower() == b[0].lower() and a[1] == b[1])


def _same_as(name: str, size: int, sha256: str | None) -> ColumnElement[bool]:
    same = (func.lower(FilesItem.display_name) == name.lower()) & (FilesItem.size_bytes == size)
    return same | (FilesItem.sha256 == sha256) if sha256 else same


def check_duplicates(
    ctx: SyncCtx, course_id: str, files: Sequence[DuplicateFile], pending: Sequence[DuplicateFile]
) -> list[int]:
    """Which of the files about to be uploaded look already there (`same_file`), in the course
    or among `pending` (picked before, still on their way); an upload also counts a file of the
    same name (any case) in the folder it goes into. The course's files are read once."""
    found = ctx.db.execute(
        select(
            FilesItem.display_name, FilesItem.size_bytes, FilesItem.sha256, FilesItem.folder_id
        ).where(
            FilesItem.user_id == ctx.user_id,
            FilesItem.course_id == course_id,
            FilesItem.kind == "file",
        )
    )
    there = [(name, -1 if size is None else size, sha, folder) for name, size, sha, folder in found]
    there += [(p.name, p.size, p.sha256, p.folder_id) for p in pending]
    return [
        i
        for i, f in enumerate(files)
        if any(_looks_like((f.name, f.size, f.sha256, f.folder_id), other) for other in there)
    ]


_Seen = tuple[str, int, str | None, str | None]  # name, size, sha256, folder


def _looks_like(f: _Seen, other: _Seen) -> bool:
    """`f` is the same file as `other` (`same_file`), or has its name in the same folder."""
    return same_file(f[:3], other[:3]) or (f[3] == other[3] and f[0].lower() == other[0].lower())


async def store_file(
    ctx: Ctx,
    *,
    course_id: str,
    filename: str | None,
    stream: AsyncIterable[bytes],
    folder_id: str | None = None,
    source_kind: SourceKind | None = None,
) -> FilesItem:
    """Saves one file into a course and queues its processing. A file above the per-file limit
    or the user's remaining quota is refused, and nothing is left behind. Nothing is committed
    here."""
    await ctx.run(check_upload_target, course_id, folder_id)
    staged = await stage_file(ctx, filename=filename, stream=stream)
    [row] = await add_staged_files(ctx, course_id, folder_id, [staged], source_kind)
    return row


async def save_bytes_as_file(
    ctx: Ctx,
    course_id: str,
    name: str,
    stream: AsyncIterable[bytes],
    source_kind: SourceKind | None = None,
    folder_id: str | None = None,
    *,
    keep_copy: bool | None = None,
    modified_at: datetime | None = None,
    version: str | None = None,
) -> ItemOut:
    """For other modules (M09 saves Canvas files, M12 files the agent generates). With a
    `source_kind` whose module keeps its items (`content.py`) the file follows that source with
    this local copy of its `version` (`keep_copy`: the user asked for one); without, it is the
    user's own."""
    row = await store_file(
        ctx,
        course_id=course_id,
        filename=name,
        stream=stream,
        folder_id=folder_id,
        source_kind=source_kind,
    )
    return await ctx.run(_follow_saved, row, keep_copy, modified_at, version)


def _follow_saved(
    ctx: SyncCtx,
    row: FilesItem,
    keep_copy: bool | None,
    modified_at: datetime | None,
    version: str | None,
) -> ItemOut:
    if content.follows_source(row):
        row.keep_copy = keep_copy
        row.source_version = content.version_hash(version) if version else row.sha256
        row.source_mime, row.source_size = row.mime_type, row.size_bytes
        row.copy_version = row.source_version
        row.source_modified_at = row.copy_modified_at = modified_at
        if row.doc_status == "pending":  # queued under its own hash: again under this version
            service.request_reads(ctx, [row], "upload")
        ctx.db.flush()
    return service.item_out(ctx, row)


def normalize_url(url: str) -> str:
    candidate = url.strip()
    if re.search(r"[\s\\]", candidate):  # browsers rewrite these, so what is shown != opened
        raise AppError("files.invalid_url", 422)
    if "://" not in candidate and not re.match(r"^[a-z][a-z0-9+.-]*:(?!\d)", candidate, re.I):
        candidate = f"https://{candidate}"
    parts = split_url(candidate)
    if parts is None or parts.scheme not in ("http", "https") or not parts.hostname:
        raise AppError("files.invalid_url", 422)
    return urlunsplit(parts)


def create_link(
    ctx: SyncCtx, course_id: str, url: str, display_name: str | None, folder_id: str | None
) -> ItemOut:
    """A link the user saves."""
    row = add_link(ctx, course_id, url, display_name, folder_id)
    service.items_created(ctx, course_id, [row])
    return service.item_out(ctx, row)


def add_link(
    ctx: SyncCtx,
    course_id: str,
    url: str,
    display_name: str | None,
    folder_id: str | None,
    *,
    source_kind: SourceKind | None = None,
    version: str | None = None,
) -> FilesItem:
    """A link's row, told of by the caller (`files.item.created`); with a `source_kind`, one
    its source keeps in step (`version`: the source's version of it, `sources.update_link`)."""
    academics.get_course_row(ctx, course_id)
    folders.check_in_course(ctx, course_id, folder_id)
    clean = normalize_url(url)
    host = urlsplit(clean).hostname or clean
    row = FilesItem(
        user_id=ctx.user_id,
        course_id=course_id,
        folder_id=folder_id,
        kind="link",
        display_name=(
            service.name_from_source(display_name, host)
            if source_kind
            else service.clean_name(display_name)
        )
        if display_name
        else host,
        url=clean,
        source_kind=source_kind,
        source_version=content.version_hash(version) if source_kind and version else None,
        doc_status="none",
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    ctx.db.flush()
    return row


def check_item_update(ctx: SyncCtx, inp: ItemUpdateInput) -> None:
    sent = inp.model_fields_set
    service.refuse_none(
        [f for f in ("display_name", "pinned") if f in sent and getattr(inp, f) is None]
    )


def check_follows_source(ctx: SyncCtx, inp: ItemRef) -> None:
    """Saving in Semestra is a choice about a file its source keeps in step: the user's own
    files (also those handed over by their source) are stored here already."""
    row = service.get_item(ctx, inp.item_id)
    if not content.follows_source(row):
        raise AppError("files.not_from_source", 409)


def update_item(ctx: SyncCtx, inp: ItemUpdateInput) -> ItemOut:
    check_item_update(ctx, inp)
    sent = inp.model_fields_set
    row = service.get_item(ctx, inp.item_id)
    values: dict[str, Any] = {}
    if "display_name" in sent and inp.display_name is not None:
        values["display_name"] = service.clean_name(inp.display_name)
    if "folder_id" in sent:
        folders.check_in_course(ctx, row.course_id, inp.folder_id)
        values["folder_id"] = inp.folder_id
    if "pinned" in sent and inp.pinned is not None:
        values["pinned"] = inp.pinned
    changed = [field for field, value in values.items() if getattr(row, field) != value]
    if changed:
        for field in changed:
            setattr(row, field, values[field])
        row.updated_at = ctx.now
        ctx.db.flush()
        service.item_updated(ctx, row, fields=changed)
    return service.item_out(ctx, row)


def _begin_reprocess(ctx: SyncCtx, item_id: str) -> tuple[FilesItem, ItemOut | None]:
    row = service.get_item(ctx, item_id)
    if not content.has_content(row):
        raise AppError("files.unsupported_type", 422)
    if not row.storage_key:
        # Read from its source when the job runs, which also tells what it is.
        service.request_reads(ctx, [row], "user")
        service.item_updated(ctx, row, fields=service.READ_FIELDS)
        return row, service.item_out(ctx, row)
    return row, None


def _finish_reprocess(ctx: SyncCtx, row: FilesItem, detected: Detected) -> ItemOut:
    row.mime_type = detected.mime
    if detected.kind not in service.PARSEABLE:
        row.doc_status, row.doc_error_code = "unsupported", "files.unsupported_type"
    else:
        service.request_reads(ctx, [row], "user")
    row.updated_at = ctx.now
    ctx.db.flush()
    service.item_updated(ctx, row, fields=(*service.READ_FIELDS, "mime_type"))
    return service.item_out(ctx, row)


async def reprocess(ctx: Ctx, item_id: str) -> ItemOut:
    row, out = await ctx.run(_begin_reprocess, item_id)
    if out is not None:
        return out
    assert row.storage_key
    data = b"".join([chunk async for chunk in get_storage(ctx).open(row.storage_key)])
    detected = await anyio.to_thread.run_sync(detect, data, row.original_name)
    return await ctx.run(_finish_reprocess, row, detected)
