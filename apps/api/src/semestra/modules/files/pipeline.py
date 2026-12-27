"""The document pipeline (M07 §3.1): detect → parse → OCR → chunk → full-text → vectors → switch.

Each step that writes uses its own short transaction, so no SQLite write lock is held while the
file is parsed or a model is called. A new document stays invisible to search until the last
step makes it the item's active document and removes the previous one.
"""

import hashlib
from collections.abc import Sequence
from contextlib import AsyncExitStack, aclosing
from dataclasses import dataclass, field
from typing import Any

import anyio.to_thread
import structlog
from sqlalchemy import ColumnElement, func, select, update
from sqlalchemy.orm.attributes import flag_modified

from semestra.core.context import Ctx, SyncCtx, run_as_system, system_ctx
from semestra.core.db import new_id
from semestra.core.errors import AppError
from semestra.core.events import Event, events
from semestra.core.jobs import CoreJob, JobCancelled, JobCtx, enqueue
from semestra.core.storage import Storage
from semestra.modules import ai
from semestra.modules.files import (
    chunking,
    content,
    documents,
    indexing,
    readings,
    service,
    transcribe,
)
from semestra.modules.files.embeddings import BATCH_SIZE, embed_texts, embedding_text
from semestra.modules.files.models import (
    FilesChunk,
    FilesDocument,
    FilesDocumentPage,
    FilesIndexState,
    FilesItem,
)
from semestra.modules.files.parse import ParsedDocument, ParsedPage, ParseError, detect
from semestra.modules.files.parse.isolated import (
    OcrSession,
    Parsed,
    ocr_session,
    parse_isolated,
    parts_digest,
    render_isolated,
    thumbnail_isolated,
)
from semestra.modules.files.parse.readers import (
    MAX_PAGES,
    OCR_KIND_OF_MIME,
    fingerprint_reader,
    guess_language,
)
from semestra.modules.files.parse.render import PageImage
from semestra.modules.files.schemas import ItemOut
from semestra.modules.files.vectors import VectorRow, fingerprint, get_vector_store

log = structlog.get_logger()

# The file list shows the first page only; OCR renders its own, larger images.
THUMBNAIL_PAGES = 1
# Scanned pages are rendered (in the child process) this many at a time, and this many are with
# the OCR model at once (local OCR reads one page at a time).
OCR_BATCH = 8
# Local OCR loads its engine once per batch (a few seconds), so it takes bigger ones.
LOCAL_OCR_BATCH = 32
# Time to start the OCR child and load its model, on top of the per-page deadline.
LOCAL_OCR_LOAD_SECONDS = 120
OCR_CONCURRENCY = 4
# By page index: what OCR read on it, and from what (`_ocr_key`; both None for a page read before
# they were kept).
type OcrPages = dict[int, tuple[str | None, str | None]]
# Errors that would be the same for every page or document: OCR stops and the rest are
# skipped, a reindex stops. `ai.rate_limited` only comes after the request has waited the limit
# out for minutes (M06 `adapters.limits`): a daily quota, not a per-minute one. A provider that
# answered with an error (`ai.provider_error`, 5xx after its retries) fails only that page: such
# errors often come from the page itself (an image the model chokes on), and the provider was
# reached, so the next page may well go through. One that cannot be reached at all would fail
# every page alike.
OCR_STOP_CODES = frozenset({
    "ai.invalid_key", "ai.model_not_found", "ai.not_configured", "ai.capability_unsupported",
    "ai.provider_unreachable", "ai.rate_limited", "ai.cancelled", "ai.usage_limit_reached",
})  # fmt: skip


@dataclass
class _Work:
    """What one run has produced so far, so a failure can clean it up."""

    item_id: str
    user_id: str
    course_id: str
    # Where the bytes are: stored here, or read from the item's source (`content.py`).
    storage_key: str | None
    source_kind: str | None
    original_name: str | None
    # The item's version this run reads (`content.version`); None for a job queued before
    # versions were kept.
    version: str | None
    document_id: str = field(default_factory=new_id)
    thumbnail_keys: list[str] = field(default_factory=lambda: [])
    document_written: bool = False
    # OCR stopped at that limit: the document says so (`FilesDocument.ocr_paused`), and the file
    # is read again once the limit lifts.
    ocr_paused: bool = False
    # The user asked for this reading: nothing is taken over from the earlier one
    # (`ProcessPayload.fresh`).
    fresh: bool = False


async def _announce(ctx: Ctx, *kinds: tuple[str, dict[str, object]]) -> None:
    for kind, data in kinds:
        await events.dispatch(ctx.state, Event(kind, data, ctx.user_id))


STATUS = "files.document.status"


def _status_data(row: FilesItem, out: ItemOut) -> dict[str, object]:
    """`files.document.status`: reading the file started or ended, with the file as lists show
    it, so a tab puts it in its lists instead of fetching them again. `files.item.updated` is
    left for changes to the file itself (a new name, folder, copy or source)."""
    return {"item_id": row.id, "course_id": row.course_id, "item": out.model_dump(mode="json")}


def _status_of(ctx: SyncCtx, item_id: str) -> dict[str, object] | None:
    row = ctx.db.get(FilesItem, item_id)
    if row is None:
        return None
    return _status_data(row, service.item_out(ctx, row))


async def _announce_status(ctx: Ctx, item_id: str) -> None:
    """`files.document.status` for a change already committed, read in a session of its own."""
    async with system_ctx(ctx.state, ctx.user_id) as fresh:
        data = await fresh.run(_status_of, item_id)
        if data is None:
            return
    await _announce(ctx, (STATUS, data))


def _start(
    ctx: SyncCtx, user_id: str, item_id: str, version: str | None
) -> tuple[_Work, list[str]] | None:
    store = get_vector_store()
    item = ctx.db.get(FilesItem, item_id)
    if item is None or item.user_id != user_id or not content.has_content(item):
        return None
    if version is not None and content.version(item) != version:
        return None
    stale = list(
        (
            ctx.db.scalars(
                select(FilesDocument.id).where(
                    FilesDocument.item_id == item.id,
                    FilesDocument.id != (item.active_document_id or ""),
                )
            )
        ).all()
    )
    keys = indexing.delete_documents(ctx.db, store, stale)
    item.doc_status, item.doc_error_code = "processing", None
    item.updated_at = ctx.state.now()
    work = _Work(
        item.id,
        user_id,
        item.course_id,
        item.storage_key,
        item.source_kind,
        item.original_name,
        version,
    )
    return work, keys


async def _begin(ctx: JobCtx, item_id: str, version: str | None) -> _Work | None:
    """Marks the item as processing and clears leftovers of an interrupted earlier run. None
    when there is nothing to read: the item is gone, or has a newer version than the job was
    queued for (the job for that one reads it)."""
    async with system_ctx(ctx.state) as own:
        started = await own.run(_start, ctx.user_id, item_id, version)
        if started is None:
            return None
        work, keys = started
        await own.commit()
    await _remove_objects(ctx.state.storage, keys)
    await _announce_status(ctx, item_id)
    return work


async def _remove_objects(storage: Storage, keys: Sequence[str]) -> None:
    for key in keys:
        try:
            await storage.delete(key)
        except OSError:
            log.warning("files_object_delete_failed")


def _delete_document(ctx: SyncCtx, document_id: str) -> list[str]:
    return indexing.delete_documents(ctx.db, get_vector_store(), [document_id])


async def _discard(ctx: JobCtx, work: _Work) -> None:
    """Removes what a failed run wrote. The item's status is set by `mark_failed`."""
    keys = list(work.thumbnail_keys)
    if work.document_written:
        async with system_ctx(ctx.state) as own:
            keys += await own.run(_delete_document, work.document_id)
            await own.commit()
    await _remove_objects(ctx.state.storage, keys)


def mark_failed(ctx: SyncCtx, item_id: str, job: CoreJob) -> None:
    """`files.process` ended failed or cancelled (in its handler, cancelled before it ran, or its
    worker died): the item says why, instead of staying pending or processing for ever. Left
    alone when the item has been queued again since."""
    item = ctx.db.get(FilesItem, item_id)
    if item is None or item.doc_status not in ("pending", "processing"):
        return
    queued_again = ctx.db.scalar(
        select(CoreJob.id).where(
            CoreJob.user_id == item.user_id,
            CoreJob.dedupe_key == service.process_key(item),
            CoreJob.status.in_(("pending", "running")),
        )
    )
    if queued_again is not None:
        return
    code = (
        "files.cancelled" if job.status == "cancelled" else job.error_code or "files.parse_failed"
    )
    quiet = code == "files.unsupported_type" or (code == "files.too_large" and content.remote(item))
    item.doc_status = "unsupported" if quiet else "failed"
    item.doc_error_code = code
    # When it failed (the source's sync times its retry from it), even if a write at this same
    # moment set it already: an unchanged value would let the column's own `onupdate` stamp it.
    item.updated_at = ctx.now
    flag_modified(item, "updated_at")
    status = _status_data(item, service.item_out(ctx, item))
    events.publish(ctx, STATUS, status, user_id=item.user_id)
    events.publish(
        ctx,
        "files.document.failed",
        {
            "item_id": item.id,
            "course_id": item.course_id,
            "code": code,
            "params": job.error_params or {},
        },
        user_id=item.user_id,
    )


async def run(ctx: JobCtx, item_id: str, version: str | None = None, *, fresh: bool = False) -> int:
    """Processes one item at `version` (`service.request_reads`); returns its page count. A
    failure ends the job with the reason as its error code, which `mark_failed` records on the
    item. At the user's monthly AI limit (`ai.usage_limit`) the pages for OCR are left unread
    (`_Work.ocr_paused`) and the vectors for later (`jobs.retry_vectors`)."""
    work = await _begin(ctx, item_id, version)
    if work is None:
        return 0
    work.fresh = fresh
    try:
        return await _run(ctx, work)
    except JobCancelled:
        await _discard(ctx, work)
        raise
    except ParseError as exc:
        await _discard(ctx, work)
        raise AppError(exc.code, 422, **exc.params) from exc
    except AppError:
        await _discard(ctx, work)
        raise
    except Exception as exc:
        log.exception("files_process_failed")
        await _discard(ctx, work)
        raise AppError("files.parse_failed", 500) from exc


async def _run(ctx: JobCtx, work: _Work) -> int:
    storage: Storage = ctx.state.storage
    # Asked for by the user (`_Work.fresh`): the file itself is read, or the reading fails.
    if not work.fresh:
        restored = await readings.restored(storage, work.user_id, work.item_id, work.version)
        if restored is not None:
            return await _run_restored(ctx, work, restored)
    await ctx.stage("detecting")
    source = FilesItem(
        id=work.item_id,
        user_id=work.user_id,
        course_id=work.course_id,
        kind="file",
        storage_key=work.storage_key,
        source_kind=work.source_kind,
    )
    data = await content.read_all(
        ctx.state, work.user_id, source, ctx.settings.files_max_upload_bytes
    )
    detected = detect(data, work.original_name)
    if detected.kind not in service.PARSEABLE:
        raise ParseError("files.unsupported_type")
    await ctx.check_cancelled()

    # --- parsing, with a preview image per page (in a child process) ---------------------
    await ctx.stage("parsing", current=0, total=1)
    parsed: ParsedDocument | None = None
    images: list[str | None] = []
    messages = parse_isolated(
        data,
        detected,
        max_pages=MAX_PAGES,
        thumbnail_pages=THUMBNAIL_PAGES,
        time_limit=ctx.settings.files_parse_timeout_seconds,
        memory_limit=ctx.settings.files_parse_memory_bytes,
    )
    # Closed here when a step below fails or the job is cancelled: the child ends now.
    async with aclosing(messages):
        async for message in messages:
            if isinstance(message, Parsed):
                parsed = message.document
                continue
            await ctx.stage("parsing", current=message.index + 1, total=message.total)
            if message.index % 10 == 0:
                await ctx.check_cancelled()
            key = service.page_image_key(
                work.user_id, work.item_id, work.document_id, message.index + 1
            )
            await storage.put(key, _once(message.png), "image/png")
            work.thumbnail_keys.append(key)
            images.append(key)
    assert parsed is not None
    images += [None] * (len(parsed.pages) - len(images))

    # --- OCR; page images are rendered in the child process, bounded in size --------------
    ocr_model, ocr_skipped, ocr_pages = await _ocr(ctx, work, parsed, data, detected.kind)
    await ctx.check_cancelled()

    fingerprint = hashlib.sha256(
        f"{ocr_model or ''}|{chunking.CHUNKER_VERSION}".encode()
    ).hexdigest()[:16]
    # The reader and its version stay readable: `jobs.reread_outdated` compares them.
    fingerprint = f"{fingerprint_reader(detected.kind)}{fingerprint}"
    return await _index(
        ctx, work, parsed, fingerprint, detected.mime, ocr_skipped, ocr_pages, images
    )


async def _run_restored(ctx: JobCtx, work: _Work, reading: readings.Reading) -> int:
    """Makes the document from the text a backup had of this version of the file, without its
    bytes: only a stored PDF or image is opened, for its first page's preview."""
    for stage in ("detecting", "parsing", "ocr_model", "ocr"):
        await ctx.skip_stage(stage)
    parsed = reading.document()
    images: list[str | None] = [None] * len(parsed.pages)
    if parsed.pages and work.storage_key and (reading.mime_type in OCR_KIND_OF_MIME):
        data = b"".join([chunk async for chunk in ctx.state.storage.open(work.storage_key)])
        png = await thumbnail_isolated(
            data,
            pdf=OCR_KIND_OF_MIME[reading.mime_type] == "pdf",
            time_limit=ctx.settings.files_parse_timeout_seconds,
            memory_limit=ctx.settings.files_parse_memory_bytes,
        )
        if png is not None:
            key = service.page_image_key(work.user_id, work.item_id, work.document_id, 1)
            await ctx.state.storage.put(key, _once(png), "image/png")
            work.thumbnail_keys.append(key)
            images[0] = key
    work.ocr_paused = reading.ocr_paused
    return await _index(
        ctx,
        work,
        parsed,
        reading.parser_fingerprint,
        reading.mime_type,
        reading.ocr_skipped_pages,
        reading.ocr_pages(),
        images,
    )


async def _index(
    ctx: JobCtx,
    work: _Work,
    parsed: ParsedDocument,
    fingerprint: str,
    mime: str | None,
    ocr_skipped: int,
    ocr_pages: OcrPages,
    images: list[str | None],
) -> int:
    """Stores what was read as a document, searchable once it is the item's active one."""
    # --- chunking and full-text index ----------------------------------------------------
    await ctx.stage("chunking")
    pages = [(i + 1, p.markdown) for i, p in enumerate(parsed.pages)]
    chunks = chunking.chunk_pages(pages)
    await ctx.stage("indexing")
    text_sample = "\n".join(p.markdown for p in parsed.pages[:20])
    async with system_ctx(ctx.state) as own:
        rows = await own.run(
            _write_document,
            work,
            parsed,
            fingerprint,
            text_sample,
            pages,
            ocr_skipped,
            ocr_pages,
            images,
            chunks,
        )
        await own.commit()
    work.document_written = True
    await ctx.check_cancelled()

    # --- vectors -------------------------------------------------------------------------
    embedded = await _embed(ctx, work, rows)
    space = embedded[0] if embedded else None
    await ctx.check_cancelled()

    # --- switch to the new document ------------------------------------------------------
    await _activate(ctx, work, space, mime, len(parsed.pages))
    if embedded is not None:
        await _rebuild_if_model_changed(ctx, *embedded)
    return len(parsed.pages)


def _write_document(
    ctx: SyncCtx,
    work: _Work,
    parsed: ParsedDocument,
    fingerprint: str,
    text_sample: str,
    pages: list[tuple[int, str]],
    ocr_skipped: int,
    ocr_pages: OcrPages,
    images: list[str | None],
    chunks: Sequence[chunking.Chunk],
) -> list[FilesChunk]:
    db = ctx.db
    db.add(
        FilesDocument(
            id=work.document_id,
            user_id=work.user_id,
            item_id=work.item_id,
            parser_fingerprint=fingerprint,
            page_count=len(parsed.pages),
            char_count=parsed.char_count,
            outline=[e.model_dump() for e in documents.outline_of(pages)],
            language=guess_language(text_sample),
            status="building",
            ocr_skipped_pages=ocr_skipped,
            ocr_paused=work.ocr_paused and ocr_skipped > 0,
            created_at=ctx.state.now(),
        )
    )
    db.flush()
    for index, page in enumerate(parsed.pages):
        db.add(
            FilesDocumentPage(
                user_id=work.user_id,
                document_id=work.document_id,
                page_no=index + 1,
                markdown=page.markdown,
                ocr_used=index in ocr_pages,
                ocr_key=ocr_pages[index][0] if index in ocr_pages else None,
                ocr_text=ocr_pages[index][1] if index in ocr_pages else None,
                visual=page.needs_ocr,
                latex=page.latex,
                image_storage_key=images[index],
            )
        )
    return indexing.insert_chunks(
        db,
        user_id=work.user_id,
        document_id=work.document_id,
        item_id=work.item_id,
        course_id=work.course_id,
        chunks=chunks,
    )


async def _rebuild_if_model_changed(ctx: JobCtx, space: str, dim: int) -> None:
    """The user changed their embedding model while this document was embedded: the rebuild that
    the change started skipped it (it was not active yet), so it is rebuilt now."""
    try:
        kind, model = await ctx.run(ai.embedding_model)
    except AppError:
        return  # no model any more: nothing to rebuild with
    if fingerprint(kind, model, dim) == space:
        return
    from semestra.modules.files.jobs import ReindexPayload  # the jobs import this module

    def rebuild(user_ctx: SyncCtx) -> None:
        payload = ReindexPayload(retry=True)
        enqueue(user_ctx, "files.reindex_vectors", payload, dedupe_key="reindex")

    await run_as_system(ctx.state, ctx.user_id, rebuild)


async def _once(data: bytes):
    yield data


async def _skip_ocr(ctx: JobCtx) -> None:
    await ctx.skip_stage("ocr_model")
    await ctx.skip_stage("ocr")


def _ocr_before(ctx: SyncCtx, item_id: str) -> str | None:
    return ctx.db.scalar(
        select(FilesDocumentPage.id)
        .join(FilesItem, FilesItem.active_document_id == FilesDocumentPage.document_id)
        .where(FilesItem.id == item_id, FilesDocumentPage.ocr_used.is_(True))
        .limit(1)
    )


async def _unread(ctx: JobCtx, work: _Work) -> None:
    """No OCR engine can read the pages that need it. A file read before with OCR fails instead
    of being read without it: its earlier reading, with the text OCR gave, stays the active one
    (reading again now would only lose that text); the item says why."""
    async with system_ctx(ctx.state) as own:
        before = await own.run(_ocr_before, work.item_id)
    if before is not None:
        raise AppError("files.ocr_unavailable", 409)
    await _skip_ocr(ctx)


async def _ocr(
    ctx: JobCtx, work: _Work, parsed: ParsedDocument, data: bytes, kind: str
) -> tuple[str | None, int, OcrPages]:
    """Reads the pages that need OCR (`ParsedPage.kind`) with the user's OCR engine; returns
    the model used, how many pages were not read (no engine or model, or it failed on that page:
    the rest of the file is still read) and which were, with what OCR gave each (`_ocr_key`,
    text). The engine is the one the user's OCR purpose names (`ai.local_ocr.choice`): the local
    one on this server, or the user's vision model; when it cannot read, the pages stay unread,
    never read by the other. Unless the user asked for this reading (`_Work.fresh`), a page
    whose OCR input is the same as when the file's current version was read (the same page
    images, engine, model and instructions) takes that reading instead (`_earlier_ocr`)."""
    needed = [i for i, p in enumerate(parsed.pages) if p.needs_ocr]
    done: OcrPages = {}
    if not needed or kind not in ("pdf", "image"):
        await _skip_ocr(ctx)
        return None, 0, done
    config = await ctx.run(ai.load_config)
    local = ai.local_ocr.choice(ctx.settings, config)

    if local is None and ai.resolve(ctx.settings, config, "ocr", with_key=False) is None:
        await _unread(ctx, work)
        return None, len(needed), done
    if local is not None and not ai.local_ocr.downloaded(local):
        # Fetched before the OCR deadline starts; the job shows megabytes received.
        try:
            await ai.local_jobs.download_with_progress(ctx, "ocr", local, "ocr_model")
        except AppError as exc:
            log.warning("files_local_ocr_download_failed", code=exc.code, model=local)
            await _unread(ctx, work)
            return None, len(needed), done
    else:
        await ctx.skip_stage("ocr_model")
    resolved = None if local is not None else await ctx.run(ai.resolve_provider, "ocr")
    if resolved is not None:
        engine = f"{resolved.endpoint.kind}:{resolved.model}"
    else:
        engine = f"local:{ai.local_ocr.model_tag(local or '')}"
    earlier = {} if work.fresh else await _earlier_ocr(ctx, work)
    limiter = anyio.CapacityLimiter(OCR_CONCURRENCY)
    stopped = False

    def take(index: int, key: str, added: str, *, latex: bool) -> None:
        transcribe.apply(parsed.pages[index], added, latex=latex)
        done[index] = (key, added)

    async def read(index: int, images: list[PageImage]) -> None:
        nonlocal stopped
        page = parsed.pages[index]
        prompt = transcribe.model_prompt(page)
        key = _ocr_key(engine, prompt, parts_digest([image.data for image in images]))
        if (kept := earlier.get(key)) is not None:
            take(index, key, kept, latex=True)
            return
        answers: list[str] = []
        async with limiter:
            for image in images:  # a tall page's parts, top to bottom
                if stopped or resolved is None:
                    return
                try:
                    completion = await ai.complete_with(
                        ctx,
                        resolved,
                        [
                            ai.Message.user(
                                prompt,
                                ai.Image(image.data, image.media_type),
                            )
                        ],
                        source_module="files",
                        source_ref=work.item_id,
                        transcribe=True,
                    )
                except AppError as exc:
                    log.warning("files_ocr_page_failed", code=exc.code, page=index + 1)
                    # The key, the model or the provider failing would fail every page alike.
                    stopped = stopped or exc.code in OCR_STOP_CODES
                    if exc.code == "ai.usage_limit_reached":
                        work.ocr_paused = True
                    return
                assert isinstance(completion, ai.Completion)
                answers.append(transcribe.model_answer(completion.text))
        added = "\n\n".join(a for a in answers if a)
        if not added and page.kind == "image":
            return  # nothing read: the page stays unread
        take(index, key, added, latex=True)  # written to the prompt's math rule

    async def read_locally(session: OcrSession, batch: list[int], start: int) -> None:
        nonlocal stopped
        page_limit = ctx.settings.local_ocr_page_timeout_seconds
        try:
            async with aclosing(session.read(batch, page_limit=page_limit)) as pages:
                async for recognized in pages:
                    index = batch[recognized.index]
                    page = parsed.pages[index]
                    added = transcribe.local_text(page, recognized.lines)
                    if added or page.kind == "mixed":
                        key = _ocr_key(engine, _local_input(page), recognized.digest)
                        take(index, key, added, latex=False)
                    # A page can take seconds: keep the bar moving and stop the child on cancel.
                    current = start + recognized.index + 1
                    await ctx.stage("ocr", current=current, total=len(needed))
                    await ctx.check_cancelled()
        except ParseError as exc:
            # A broken install, a missing model or running out of time fails every batch alike.
            log.warning("files_local_ocr_failed", code=exc.code, model=local)
            stopped = True

    async def take_earlier_locally(session: OcrSession, batch: list[int]) -> list[int]:
        """Takes the earlier reading of the pages whose images are unchanged; returns the rest.
        Their images are rendered only to name them, and only when there is an earlier reading
        to take from."""
        page_limit = ctx.settings.local_ocr_page_timeout_seconds
        digests = await session.digests(batch, page_limit=page_limit)
        rest: list[int] = []
        for position, index in enumerate(batch):
            page = parsed.pages[index]
            digest = digests.get(position)
            key = _ocr_key(engine, _local_input(page), digest) if digest else None
            if key is not None and (kept := earlier.get(key)) is not None:
                take(index, key, kept, latex=False)
            else:
                rest.append(index)
        return rest

    size = OCR_BATCH if local is None else LOCAL_OCR_BATCH
    # Local OCR keeps one child, which renders the pages and keeps its engine loaded, for the
    # whole document.
    async with AsyncExitStack() as children:

        async def start_child(model: str) -> OcrSession:
            child = ocr_session(model, data, pdf=kind == "pdf", load_limit=LOCAL_OCR_LOAD_SECONDS)
            return await children.enter_async_context(child)

        session = await start_child(local) if local is not None else None
        for start in range(0, len(needed), size):
            if stopped:
                break
            await ctx.check_cancelled()
            await ctx.stage("ocr", current=start, total=len(needed))
            batch = needed[start : start + size]
            if session is not None and local is not None:
                if earlier:
                    try:
                        batch = await take_earlier_locally(session, batch)
                    except ParseError as exc:
                        # The child crashed or a page ran out of time while being named: read
                        # the rest as if there were no earlier reading, in a new child (this
                        # one cannot be asked again), so the file is still read.
                        log.warning("files_local_ocr_naming_failed", code=exc.code, model=local)
                        earlier = {}
                        await children.aclose()
                        session = await start_child(local)
                await read_locally(session, batch, start)
                continue
            try:
                rendering = await render_isolated(
                    data,
                    pdf=kind == "pdf",
                    pages=batch,
                    parts=True,
                    time_limit=ctx.settings.files_parse_timeout_seconds,
                    memory_limit=ctx.settings.files_parse_memory_bytes,
                )
            except ParseError as exc:
                log.warning("files_ocr_render_failed", code=exc.code)
                continue
            async with anyio.create_task_group() as group:
                for index, images in rendering.images.items():
                    group.start_soon(read, index, images)
    await ctx.stage("ocr", current=len(needed), total=len(needed))
    model = (
        ai.local_ocr.model_tag(local) if local is not None else resolved.model if resolved else ""
    )
    return model, len(needed) - len(done), done


# What a page's OCR reading is kept under (`_ocr_key`) changes with this: raise it when the same
# input would now give another reading (how answers are cleaned up, `transcribe.local_text`).
# `test_changing_how_ocr_output_is_cleaned_up_needs_a_new_reading_version` fails until it is.
OCR_READING_VERSION = "1"


def _ocr_key(engine: str, instructions: str, digest: str) -> str:
    """Names a page's OCR input: the engine and model, what it was told about the page and the
    page's images (`parts_digest`). Equal keys, equal readings."""
    parts = (OCR_READING_VERSION, engine, instructions, digest)
    return hashlib.sha256("\0".join(parts).encode()).hexdigest()


def _local_input(page: ParsedPage) -> str:
    """What local OCR's text depends on besides the images: which lines `transcribe.local_text`
    keeps (on a mixed page, those outside its text layer)."""
    return f"{page.kind}|{page.text_rects!r}"


def _earlier_ocr_pages(ctx: SyncCtx, item_id: str) -> dict[str, str]:
    rows = ctx.db.execute(
        select(FilesDocumentPage.ocr_key, FilesDocumentPage.ocr_text)
        .join(FilesItem, FilesItem.active_document_id == FilesDocumentPage.document_id)
        .where(FilesItem.id == item_id, FilesDocumentPage.ocr_key.is_not(None))
    )
    return {key: text for key, text in rows.all() if key is not None and text is not None}


async def _earlier_ocr(ctx: JobCtx, work: _Work) -> dict[str, str]:
    """What OCR read on the pages of the item's current version, by `_ocr_key`."""
    async with system_ctx(ctx.state) as own:
        return await own.run(_earlier_ocr_pages, work.item_id)


async def _can_embed(ctx: JobCtx, work: _Work, has_chunks: bool) -> bool:
    if has_chunks and await ctx.run(ai.available, "embedding"):
        return True
    # A local model still to download: fetched in its own job, which then adds the vectors.
    # Queued and committed in a session of its own: a write in the job's transaction would hold
    # the database's write lock until the job ends, and `_activate` commits before that.
    await run_as_system(ctx.state, work.user_id, ai.local_jobs.prepare_embedding)
    return False


def _vectors_available(ctx: SyncCtx) -> bool:
    return get_vector_store().available(ctx.db)


def _delete_vectors(ctx: SyncCtx, chunk_ids: Sequence[str], space: str | None) -> None:
    get_vector_store().delete(ctx.db, chunk_ids, space)


async def _embed(ctx: JobCtx, work: _Work, chunks: Sequence[FilesChunk]) -> tuple[str, int] | None:
    """Embeds the new chunks; returns their space and dimensions. Unless the user asked for this
    reading (`_Work.fresh`), a chunk with the same text and section titles as one of the version
    being replaced takes that chunk's vector, if it is in the space the user's model writes now
    (`_reusable`): reading a file again on its own costs only its changed chunks. Without an
    embedding model, or if it fails, the document is still searchable by keyword and a later
    reindex adds the vectors."""
    if not await _can_embed(ctx, work, bool(chunks)):
        await ctx.skip_stage("embedding")
        return None
    async with system_ctx(ctx.state) as own:
        if not await own.run(_vectors_available):
            await ctx.skip_stage("embedding")
            return None
    space: str | None = None
    dim = 0
    try:
        if not work.fresh and (reusable := await _reusable(ctx, work, chunks)):
            space, dim, reused = reusable
            await _store_vectors(ctx, work, space, dim, list(reused.items()))
        else:
            reused = {}
        rest = [c for c in chunks if c.id not in reused]
        batches = [rest[i : i + BATCH_SIZE] for i in range(0, len(rest), BATCH_SIZE)]
        if not batches:
            await ctx.skip_stage("embedding")
        for number, batch in enumerate(batches):
            await ctx.check_cancelled()
            await ctx.stage("embedding", current=number + 1, total=len(batches))
            batch_space, dim, vectors = await embed_texts(
                ctx, [embedding_text(c.heading_path, c.text) for c in batch]
            )
            if space is not None and batch_space != space:
                raise AppError("ai.embedding_changed", 409)
            space = batch_space
            pairs = zip((c.id for c in batch), vectors, strict=True)
            await _store_vectors(ctx, work, space, dim, list(pairs))
    except AppError as exc:
        log.warning("files_embedding_failed", code=exc.code)
        if space is not None:  # batches already stored would never be found nor removed
            async with system_ctx(ctx.state) as own:
                await own.run(_delete_vectors, [c.id for c in chunks], space)
                await own.commit()
        return None
    return (space, dim) if space is not None else None


def _taken_vectors(
    ctx: SyncCtx, work: _Work, chunks: Sequence[FilesChunk]
) -> tuple[str, dict[str, str], dict[str, list[float]]] | None:
    store = get_vector_store()
    state = ctx.db.get(FilesIndexState, work.item_id)
    if state is None or not state.vector_document_id or not state.vector_fingerprint:
        return None
    space = state.vector_fingerprint
    old = (
        ctx.db.execute(
            select(FilesChunk.id, FilesChunk.content_hash, FilesChunk.heading_path).where(
                FilesChunk.document_id == state.vector_document_id
            )
        )
    ).all()
    by_text = {(h, tuple(path)): chunk_id for chunk_id, h, path in old}
    taken = {
        c.id: by_text[key]
        for c in chunks
        if (key := (c.content_hash, tuple(c.heading_path))) in by_text
    }
    found = store.vectors(ctx.db, space, sorted(set(taken.values())))
    return space, taken, found


async def _reusable(
    ctx: JobCtx, work: _Work, chunks: Sequence[FilesChunk]
) -> tuple[str, int, dict[str, list[float]]] | None:
    """`(space, dim, vectors by new chunk id)` taken from the item's indexed version: for each
    new chunk with the same text (`content_hash`) and section titles as one of its chunks, that
    chunk's vector. Only when those vectors are in the space of the user's current model (its
    provider, model and size, `vectors.fingerprint`): after a model change every chunk is
    embedded again. None when nothing can be taken."""
    async with system_ctx(ctx.state) as own:
        looked = await own.run(_taken_vectors, work, chunks)
    if looked is None:
        return None
    space, taken, found = looked
    if not found:
        return None
    dim = len(next(iter(found.values())))
    try:
        kind, model = await ctx.run(ai.embedding_model)
    except AppError:
        return None  # the model is told apart by embedding: `_embed` finds out
    if fingerprint(kind, model, dim) != space:
        return None
    return space, dim, {new: found[old] for new, old in taken.items() if old in found}


def _upsert_vectors(
    ctx: SyncCtx,
    work: _Work,
    space: str,
    dim: int,
    vectors: Sequence[tuple[str, Sequence[float]]],
) -> None:
    get_vector_store().upsert(
        ctx.db,
        space,
        dim,
        [VectorRow(chunk_id, work.user_id, work.course_id, v) for chunk_id, v in vectors],
    )


async def _store_vectors(
    ctx: Ctx,
    work: _Work,
    space: str,
    dim: int,
    vectors: Sequence[tuple[str, Sequence[float]]],
) -> None:
    """Stores (chunk id, vector) pairs of the work's item in `space`."""
    async with system_ctx(ctx.state) as own:
        await own.run(_upsert_vectors, work, space, dim, vectors)
        await own.commit()


def _switch(
    ctx: SyncCtx, work: _Work, space: str | None, mime: str | None
) -> tuple[bool, list[str]]:
    store = get_vector_store()
    keys: list[str] = []
    item = ctx.db.get(FilesItem, work.item_id)
    document = ctx.db.get(FilesDocument, work.document_id)
    stale = item is not None and work.version is not None and content.version(item) != work.version
    if item is None or document is None or stale:  # deleted or changed while processing
        keys += indexing.delete_documents(ctx.db, store, [work.document_id])
        return False, keys
    previous = item.active_document_id
    document.status = "ready"
    item.active_document_id = document.id
    item.doc_status, item.doc_error_code = "ready", None
    item.mime_type = mime
    item.updated_at = ctx.state.now()
    state = ctx.db.get(FilesIndexState, item.id)
    if state is None:
        state = FilesIndexState(item_id=item.id, user_id=item.user_id)
        ctx.db.add(state)
    state.vector_document_id = document.id if space else None
    state.vector_fingerprint = space
    state.vector_failures = 0  # a new document gets its own retries
    state.updated_at = ctx.state.now()
    if previous and previous != document.id:
        keys += indexing.delete_documents(ctx.db, store, [previous])
    return True, keys


async def _activate(
    ctx: JobCtx, work: _Work, space: str | None, mime: str | None, page_count: int
) -> None:
    """The one step that changes what search sees: new document in, old document out. Not for
    a version the item no longer has: the job for its new one reads it (`request_reads`)."""
    async with system_ctx(ctx.state) as own:
        activated, keys = await own.run(_switch, work, space, mime)
        await own.commit()
    if not activated:
        keys += work.thumbnail_keys
        await _remove_objects(ctx.state.storage, keys)
        return
    # What a backup had of the file, used or superseded.
    keys.append(readings.key(work.user_id, work.item_id))
    await _remove_objects(ctx.state.storage, keys)
    await _announce_status(ctx, work.item_id)
    await _announce(
        ctx,
        (
            "files.document.ready",
            {"item_id": work.item_id, "course_id": work.course_id, "page_count": page_count},
        ),
    )


# --- rebuilding vectors after the embedding model changed -----------------------------------


class _SpaceChanged(Exception):
    """The embedding model changed while a reindex was running."""


REINDEX_RESTARTS = 3
# Periodic retries per document before only the user can start another one.
VECTOR_RETRIES = 3


async def reindex_vectors(ctx: JobCtx, *, retry: bool = False) -> int:
    """Embeds every ready document of the user in the current embedding space; returns how many
    items were rebuilt. Documents already in that space cost nothing. If the model changes
    while this runs, it starts over in the new space. Old spaces are dropped once empty.
    `retry` (the periodic retry) leaves out documents that already failed VECTOR_RETRIES times."""
    if not await ctx.run(_can_reindex):
        await ctx.skip_stage("embedding")
        return 0
    async with system_ctx(ctx.state) as own:
        if not await own.run(_vectors_available):
            return 0
    done = 0
    for _ in range(REINDEX_RESTARTS):
        try:
            # One short text tells which space the current model writes to.
            space, _, _ = await embed_texts(ctx, ["semestra"])
            done += await _reindex_into(ctx, space, retry=retry)
            break
        except _SpaceChanged:
            continue
        except AppError as exc:
            if exc.code != "ai.usage_limit_reached":
                raise
            # The monthly limit: the rest waits for the periodic retry (`jobs.retry_vectors`).
            break
    async with system_ctx(ctx.state) as own:
        await own.run(_drop_empty_spaces)
        await own.commit()
    return done


def _can_reindex(ctx: SyncCtx) -> bool:
    if not ai.available(ctx, "embedding"):
        # A local model is fetched only once there is something to embed with it.
        has_text = ctx.db.scalar(
            select(FilesChunk.id).where(FilesChunk.user_id == ctx.user_id).limit(1)
        )
        if has_text is not None:
            ai.local_jobs.prepare_embedding(ctx)
        return False
    return True


def _drop_empty_spaces(ctx: SyncCtx) -> None:
    store = get_vector_store()
    for old in store.spaces(ctx.db):
        if store.count(ctx.db, old) == 0:
            store.drop(ctx.db, old)


def retries_left() -> ColumnElement[bool]:
    """Documents whose vectors have not failed `VECTOR_RETRIES` times yet."""
    return func.coalesce(FilesIndexState.vector_failures, 0) < VECTOR_RETRIES


def _add_failure(ctx: SyncCtx, item_id: str) -> None:
    ctx.db.execute(
        update(FilesIndexState)
        .where(FilesIndexState.item_id == item_id)
        .values(vector_failures=FilesIndexState.vector_failures + 1)
    )


async def _count_failure(ctx: JobCtx, item_id: str) -> None:
    async with system_ctx(ctx.state) as own:
        await own.run(_add_failure, item_id)
        await own.commit()


def _stale_candidates(ctx: SyncCtx, user_id: str, retry: bool) -> list[tuple[Any, ...]]:
    return [
        tuple(row)
        for row in ctx.db.execute(
            select(
                FilesItem.id,
                FilesItem.course_id,
                FilesItem.active_document_id,
                FilesIndexState.vector_fingerprint,
                FilesIndexState.vector_document_id,
            )
            .outerjoin(FilesIndexState, FilesIndexState.item_id == FilesItem.id)
            .where(
                FilesItem.user_id == user_id,
                FilesItem.active_document_id.is_not(None),
                *([retries_left()] if retry else []),
            )
            .order_by(FilesItem.id)
        ).all()
    ]


async def _stale(ctx: JobCtx, space: str, *, retry: bool) -> list[tuple[str, str, str]]:
    """(item, course, active document) of the user's documents without vectors in `space`."""
    async with system_ctx(ctx.state) as own:
        candidates = await own.run(_stale_candidates, ctx.user_id, retry)
    return [
        (item_id, course_id, document_id)
        for item_id, course_id, document_id, old_space, old_document in candidates
        if not (old_space == space and old_document == document_id)
    ]


async def _reindex_into(ctx: JobCtx, space: str, *, retry: bool) -> int:
    """Embeds the stale documents, then looks again until none is left: a document that became
    active meanwhile (its own embedding raced a model change, and enqueueing the rebuild joined
    this job) is not left in the old space. Each document is tried once per run."""
    done = 0
    tried: set[tuple[str, str]] = set()
    while stale := [s for s in await _stale(ctx, space, retry=retry) if (s[0], s[2]) not in tried]:
        tried.update((item_id, document_id) for item_id, _, document_id in stale)
        done += await _embed_stale(ctx, space, stale)
    return done


def _chunk_texts(ctx: SyncCtx, document_id: str) -> list[Any]:
    return list(
        ctx.db.execute(
            select(FilesChunk.id, FilesChunk.heading_path, FilesChunk.text)
            .where(FilesChunk.document_id == document_id)
            .order_by(FilesChunk.chunk_no)
        ).all()
    )


def _take_vectors(
    ctx: SyncCtx, user_id: str, item_id: str, document_id: str, space: str, chunk_ids: list[str]
) -> bool:
    store = get_vector_store()
    state = ctx.db.get(FilesIndexState, item_id)
    item = ctx.db.get(FilesItem, item_id)
    if item is None or item.active_document_id != document_id:
        store.delete(ctx.db, chunk_ids, space)
        return False
    if state is None:
        state = FilesIndexState(item_id=item_id, user_id=user_id)
        ctx.db.add(state)
    if state.vector_fingerprint and state.vector_fingerprint != space:
        store.delete(ctx.db, chunk_ids, state.vector_fingerprint)
    state.vector_document_id, state.vector_fingerprint = document_id, space
    state.vector_failures = 0
    state.updated_at = ctx.state.now()
    return True


async def _embed_stale(ctx: JobCtx, space: str, stale: list[tuple[str, str, str]]) -> int:
    done = 0
    for number, (item_id, course_id, document_id) in enumerate(stale):
        await ctx.check_cancelled()
        await ctx.stage("embedding", current=number + 1, total=len(stale))
        async with system_ctx(ctx.state) as own:
            chunks = await own.run(_chunk_texts, document_id)
        if not chunks:
            continue
        refs = [(c[0], list(c[1]), c[2]) for c in chunks]
        work = _Work(item_id, ctx.user_id, course_id, None, None, None, None)
        try:
            for start in range(0, len(refs), BATCH_SIZE):
                batch = refs[start : start + BATCH_SIZE]
                batch_space, dim, vectors = await embed_texts(
                    ctx, [embedding_text(h, t) for _, h, t in batch]
                )
                if batch_space != space:
                    raise _SpaceChanged
                pairs = zip((r[0] for r in batch), vectors, strict=True)
                await _store_vectors(ctx, work, space, dim, list(pairs))
        except _SpaceChanged:
            async with system_ctx(ctx.state) as own:
                await own.run(_delete_vectors, [r[0] for r in refs], space)
                await own.commit()
            raise
        except AppError as exc:
            if exc.code == "ai.usage_limit_reached":
                raise  # not this document's failure
            await _count_failure(ctx, item_id)
            if exc.code in OCR_STOP_CODES:  # every other document would fail the same way
                raise
            log.warning("files_reindex_item_failed", code=exc.code, item_id=item_id)
            continue  # only this document (e.g. a chunk the provider refuses): go on
        async with system_ctx(ctx.state) as own:
            taken = await own.run(
                _take_vectors, ctx.user_id, item_id, document_id, space, [r[0] for r in refs]
            )
            await own.commit()
        if not taken:
            continue
        done += 1
    return done
