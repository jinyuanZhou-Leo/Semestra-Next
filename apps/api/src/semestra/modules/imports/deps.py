"""What M08 needs from modules that may be absent or merged later: the target capabilities
(M02-M05, called through the registry by name, like the agent would) and the document pipeline
(M07: parsing, page rendering, moving uploads into a course).

Everything here fails with an error code instead of an ImportError, so an import that needs a
missing piece fails its item or file, not the whole app.
"""

import contextlib
import importlib
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import aclosing
from types import ModuleType
from typing import Any, cast

from pydantic import BaseModel, ValidationError

from semestra import parsing
from semestra.core.capability import Capability, registry
from semestra.core.config import Settings
from semestra.core.context import Ctx, SyncCtx, is_async, run_after_commit
from semestra.core.errors import AppError
from semestra.core.jobs import JobCtx
from semestra.modules import ai

# Files up to this many pages are read whole (M08 §4.2 step 2).
MAX_READ_PAGES = 60
LOGICAL_PAGE_CHARS = 4000
TEXT_MIMES = ("text/plain", "text/markdown", "text/csv")
IMAGE_MIMES = ("image/png", "image/jpeg", "image/webp", "image/gif", "image/heic")
# Searched with OR, so a chunk with any of the words is found (Chinese words of two characters
# are matched as substrings).
SEARCH_QUERIES = ("grading assessment weight", "schedule lecture tutorial", "成绩 评分 考核 课表")


PROCESSING = ("pending", "processing", "queued")


class NotReady(Exception):
    """A course file is still being processed (M07); the job retries later."""


def has_capability(name: str) -> bool:
    try:
        registry.get(name)
    except AppError:
        return False
    return True


def _target(name: str, args: dict[str, Any]) -> tuple[Capability, BaseModel]:
    """The capability and its input, or the error its item or file fails with."""
    try:
        cap = registry.get(name)
    except AppError:
        raise AppError("import.target_unavailable", 422, capability=name) from None
    try:
        return cap, cap.input_model.model_validate(args)
    except ValidationError as exc:
        errors = [{"loc": list(e["loc"]), "code": e["type"]} for e in exc.errors()]
        raise AppError("common.validation", 422, errors=errors) from exc


def call(ctx: SyncCtx, name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Runs a capability in the caller's transaction and returns its output as JSON data. Only
    for those that just use the database, which are synchronous (`test_deps.py` checks every
    name called here); one that may wait on something else goes through `call_from_job`."""
    cap, inp = _target(name, args)
    if is_async(cap.handler):
        raise TypeError(f"{name}: an import target is synchronous (def taking SyncCtx)")
    handler = cast(Callable[[SyncCtx, BaseModel], BaseModel], cap.handler)
    # The target runs for the import, not for whoever committed it: as the app, with full output
    # and the import's own source kinds (lms, syllabus) allowed.
    outer = ctx.surface, ctx.actor
    ctx.surface, ctx.actor = "http", "system"
    try:
        out = handler(ctx, inp)
    finally:
        ctx.surface, ctx.actor = outer
    return out.model_dump(mode="json")


async def call_from_job(ctx: JobCtx, name: str, args: dict[str, Any]) -> dict[str, Any]:
    """`call` for a capability written either way, from a job: it already runs as the app."""
    cap, inp = _target(name, args)
    return (await ctx.call(cap.handler, inp)).model_dump(mode="json")


def _files(submodule: str) -> ModuleType | None:
    try:
        return importlib.import_module(f"semestra.modules.files.{submodule}")
    except ImportError:
        return None


def _paginate(text: str) -> list[ai.PageText]:
    pages: list[ai.PageText] = []
    chunk: list[str] = []
    size = 0
    for paragraph in text.split("\n\n"):
        if chunk and size + len(paragraph) > LOGICAL_PAGE_CHARS:
            pages.append(ai.PageText(len(pages) + 1, "\n\n".join(chunk)))
            chunk, size = [], 0
        chunk.append(paragraph)
        size += len(paragraph) + 2
    if chunk:
        pages.append(ai.PageText(len(pages) + 1, "\n\n".join(chunk)))
    return [p for p in pages if p.text.strip()]


def text_pages(text: str) -> list[ai.PageText]:
    return _paginate(text.replace("\r\n", "\n"))


# Parsing and rendering run in M07's child process (time and memory limits), like the file
# pipeline and chat attachments: PyMuPDF holds the GIL, and a hostile PDF must not stall or
# exhaust the API. An import reads a few documents, so a minute each is plenty.
PARSE_TIME_LIMIT = 60.0
SCAN_PAGES = 8
TIMETABLE_PAGES = 4


def detect_mime(data: bytes, filename: str) -> str:
    """The type of an upload by its content (M07's detection), not by its name."""
    return parsing.detect(data, filename).mime


def decode_text(data: bytes) -> str:
    text = parsing.decode_text(data)
    return text if text is not None else data.decode("utf-8", errors="replace")


async def read_upload(
    settings: Settings, data: bytes, filename: str, mime: str
) -> tuple[list[ai.PageText], list[ai.Image]]:
    """Page texts of an uploaded document, plus page images of pages without a text layer
    (scans). Plain text needs nothing else; other formats use M07's parser."""
    if mime in TEXT_MIMES:
        return text_pages(decode_text(data)), []
    if mime in IMAGE_MIMES:
        return [], await _image(settings, data, filename)
    isolated = _files("isolated")
    if isolated is None:
        raise AppError("import.file_unsupported", 422, filename=filename)
    limits = _limits(settings)
    try:
        detected = parsing.detect(data, filename)
        parsed = None
        messages = isolated.parse_isolated(
            data, detected, max_pages=MAX_READ_PAGES, thumbnail_pages=0, **limits
        )
        async with aclosing(messages):
            async for message in messages:
                parsed = message.document
        if parsed is None:
            raise parsing.ParseError("files.parse_failed")
        texts = [
            ai.PageText(i + 1, p.markdown) for i, p in enumerate(parsed.pages) if p.markdown.strip()
        ]
        scans = [i for i, p in enumerate(parsed.pages) if p.kind == "image"][:SCAN_PAGES]
        pngs = (
            (
                await isolated.render_isolated(
                    data, pdf=detected.mime == "application/pdf", pages=scans, **limits
                )
            ).images
            if scans
            else {}
        )
    except parsing.ParseError as exc:
        raise _unreadable(exc, filename) from exc
    return texts, [
        ai.Image(i.data, i.media_type, page=n + 1) for n, images in pngs.items() for i in images
    ]


async def _image(settings: Settings, data: bytes, filename: str) -> list[ai.Image]:
    """A photo or screenshot as the vision model gets it: upright, at most 2400 px a side, as
    PNG (HEIC included), drawn in M07's child process."""
    isolated = _files("isolated")
    if isolated is None:
        raise AppError("import.file_unsupported", 422, filename=filename)
    try:
        rendering = await isolated.render_isolated(data, pdf=False, pages=1, **_limits(settings))
    except parsing.ParseError as exc:
        raise _unreadable(exc, filename) from exc
    return [ai.Image(i.data, i.media_type) for images in rendering.images.values() for i in images]


async def render_pages(settings: Settings, data: bytes, mime: str, filename: str) -> list[ai.Image]:
    """Images of a timetable: the image itself, or the first pages of a PDF (M07 renderer)."""
    if mime in IMAGE_MIMES:
        return await _image(settings, data, filename)
    isolated = _files("isolated")
    if isolated is None or mime != "application/pdf":
        raise AppError("import.file_unsupported", 422, filename=filename)
    try:
        rendering = await isolated.render_isolated(
            data, pdf=True, pages=TIMETABLE_PAGES, **_limits(settings)
        )
    except parsing.ParseError as exc:
        raise _unreadable(exc, filename) from exc
    return [ai.Image(i.data, i.media_type) for images in rendering.images.values() for i in images]


def _unreadable(exc: Exception, filename: str) -> AppError:
    if getattr(exc, "code", None) == "files.too_complex":  # out of time or memory
        return AppError("import.file_too_complex", 422, filename=filename)
    return AppError("import.file_unsupported", 422, filename=filename)


def _limits(settings: Settings) -> dict[str, Any]:
    return {
        "time_limit": min(settings.files_parse_timeout_seconds, PARSE_TIME_LIMIT),
        "memory_limit": settings.files_parse_memory_bytes,
    }


def course_file_ready(ctx: SyncCtx, item_id: str) -> bool:
    """False while M07 is still processing the file (a missing file is "ready": reading it
    fails that file with its own error)."""
    try:
        item = call(ctx, "files.item.get", {"item_id": item_id})
    except AppError:
        return True
    return item.get("doc_status") not in PROCESSING


async def read_unread_file(ctx: JobCtx, item_id: str) -> None:
    """Has M07 read a file added while auto-indexing was off: the import needs its text. One
    that cannot be read fails on its own in `read_course_file`."""
    with contextlib.suppress(AppError):
        item = await call_from_job(ctx, "files.item.get", {"item_id": item_id})
        if item.get("doc_status") == "none":
            await call_from_job(ctx, "files.item.reprocess", {"item_id": item_id})
            # Not held while the next file is read from storage; its job starts at once.
            await ctx.commit()
            await run_after_commit(ctx)


async def read_course_file(ctx: JobCtx, item_id: str, program_id: str) -> list[ai.PageText]:
    """Text of a course file that M07 has processed; long files only the relevant pages."""
    item = await call_from_job(ctx, "files.item.get", {"item_id": item_id})
    status = item.get("doc_status")
    if status in PROCESSING:
        raise NotReady
    if status != "ready":
        raise AppError("import.file_unsupported", 422, filename=item.get("display_name"))
    count = int(item.get("page_count") or 0)
    wanted: Sequence[tuple[int, int]] = [(1, MAX_READ_PAGES)]
    if count > MAX_READ_PAGES:
        pages: set[int] = set()
        for query in SEARCH_QUERIES:
            found = await call_from_job(
                ctx,
                "files.document.search",
                {"program_id": program_id, "query": query, "item_ids": [item_id], "top_k": 8,
                 "mode": "keyword"},
            )  # fmt: skip
            for hit in found.get("results", []):
                for page in range(int(hit["page_from"]) - 1, int(hit["page_to"]) + 2):
                    if 1 <= page <= count:
                        pages.add(page)
        wanted = _ranges(sorted(pages)[:MAX_READ_PAGES]) or [(1, MAX_READ_PAGES)]
    out: list[ai.PageText] = []
    for start, end in wanted:
        page: int | None = start
        while page is not None and page <= end:  # one read returns at most 30 pages
            read = await call_from_job(
                ctx, "files.document.read", {"item_id": item_id, "page_from": page, "page_to": end}
            )
            out += [ai.PageText(int(p["page_no"]), str(p["markdown"])) for p in read["pages"]]
            page = read.get("next_page")
    return out


def _ranges(pages: Sequence[int]) -> list[tuple[int, int]]:
    """Sorted page numbers as runs of consecutive pages, one read each."""
    runs: list[tuple[int, int]] = []
    for page in pages:
        if runs and page == runs[-1][1] + 1:
            runs[-1] = (runs[-1][0], page)
        else:
            runs.append((page, page))
    return runs


async def read_attachment(ctx: Ctx, attachment_id: str) -> tuple[str, str, bytes]:
    """(file name, type, bytes) of a file attached to an assistant conversation (M12)."""
    try:
        attachments = importlib.import_module("semestra.modules.agent.attachments")
    except ImportError:
        raise AppError("import.file_unsupported", 422) from None
    row, data = await attachments.open_original(ctx, attachment_id)
    return row.name, parsing.detect(data, row.name).mime, data


def course_has_file(ctx: SyncCtx, course_id: str, name: str, size: int, sha256: str) -> bool:
    """Whether the course's files (M07) already have this file (M07's duplicate rule)."""
    items = _files("items")
    if items is None:
        return False
    found = items.find_duplicate(ctx, course_id, name=name, size=size, sha256=sha256)
    return found is not None


async def stage_course_file(
    ctx: Ctx, *, course_id: str, filename: str, chunks: AsyncIterator[bytes], replaces: int
) -> Any | None:
    """Stores an import upload's bytes as a file for the course (M07), the quota counted without
    the `replaces` bytes the caller frees with it; `add_course_file` makes its row. None when
    M07 is not there."""
    items = _files("items")
    if items is None:
        return None
    await ctx.run(items.check_upload_target, course_id, None)
    return await items.stage_file(ctx, filename=filename, stream=chunks, replaces=replaces)


def add_course_file(ctx: SyncCtx, course_id: str, staged: Any) -> str:
    """The file row for what `stage_course_file` stored, in the caller's database work."""
    items = _files("items")
    assert items is not None  # it staged the file
    [row] = items.add_staged(ctx, course_id, None, [staged])
    return str(row.id)
