"""Parsing and page previews in a child process (M07 §3.1).

The readers and pdf.js-like renderers run third-party C code over untrusted bytes. In a child
process they get a memory limit (`memory_limit.py`) and a deadline, and a stuck or exploding file
is killed instead of tying up a job worker or the API's memory. macOS enforces no memory limit:
there only the deadline applies.

At most `MAX_CHILDREN` children run at once (per event loop). Background jobs together use at
most one of them, leaving room for uploads, imports and chat attachments. Callers close the
generators here with `contextlib.aclosing`, so a child ends when the caller stops reading.
"""

import asyncio
import contextlib
import hashlib
import multiprocessing
import time
import traceback
import weakref
from collections.abc import AsyncGenerator, Callable, Sequence
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass
from multiprocessing.connection import Connection
from multiprocessing.process import BaseProcess
from typing import TYPE_CHECKING

import anyio
import anyio.lowlevel
import anyio.to_thread

from semestra.core import jobs
from semestra.modules.files.parse.detect import Detected
from semestra.modules.files.parse.memory_limit import limit_memory, was_killed
from semestra.modules.files.parse.readers import ParsedDocument, ParseError, parse
from semestra.modules.files.parse.render import OcrLine, OcrPart, PageImage, PageRenderer

if TYPE_CHECKING:  # Windows has no ForkServerContext to import
    from multiprocessing.context import ForkServerContext, SpawnContext

_POLL_SECONDS = 0.25
MAX_CHILDREN = 3


class _Limiters:
    def __init__(self) -> None:
        self.background = anyio.CapacityLimiter(1)
        self.ocr = anyio.CapacityLimiter(1)
        self.total = anyio.CapacityLimiter(MAX_CHILDREN)


_limiters: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, _Limiters] = (
    weakref.WeakKeyDictionary()
)


@dataclass(frozen=True)
class Parsed:
    document: ParsedDocument


@dataclass(frozen=True)
class Thumbnail:
    index: int
    total: int
    png: bytes


@dataclass(frozen=True)
class Rendered:
    index: int
    images: list[PageImage]


@dataclass(frozen=True)
class PageCount:
    count: int


@dataclass(frozen=True)
class Rendering:
    """What `render_isolated` gives: how many pages the document has, and the images of each
    rendered page by its index (pages past the end are left out): one, or with `parts` a tall
    page's parts, top to bottom."""

    page_count: int
    images: dict[int, list[PageImage]]


@dataclass(frozen=True)
class Recognized:
    """The lines local OCR read on a page, top to bottom, with their boxes in page points, and
    the digest of the images it read them from (`parts_digest`)."""

    index: int
    lines: list[OcrLine]
    digest: str


@dataclass(frozen=True)
class Digest:
    """The digest of the images local OCR would read a page from (`parts_digest`), without
    reading it: a page whose images are the same as when it was read before is not read again."""

    index: int
    digest: str


def parts_digest(images: Sequence[bytes]) -> str:
    """Names a page's rendered images: equal digests, equal images."""
    digest = hashlib.sha256()
    for data in images:
        digest.update(hashlib.sha256(data).digest())
    return digest.hexdigest()


@dataclass(frozen=True)
class _Failed:  # ParseError itself does not survive pickling with its params
    code: str
    params: dict[str, object]


def _context() -> ForkServerContext | SpawnContext:
    # The forkserver forks children from a clean process that has these modules imported, so a
    # child starts quickly and inherits none of the API's threads or open connections.
    if "forkserver" in multiprocessing.get_all_start_methods():
        forkserver = multiprocessing.get_context("forkserver")
        # PyMuPDF is imported only where it is used, so the API process never loads it; the
        # forkserver loads it once for all children.
        forkserver.set_forkserver_preload([__name__, "pymupdf", "pymupdf4llm"])
        return forkserver
    return multiprocessing.get_context("spawn")


def _child(
    conn: Connection,
    data: bytes,
    detected: Detected,
    max_pages: int,
    thumbnail_pages: int,
    memory_limit: int,
) -> None:
    limit_memory(memory_limit)
    try:
        document = parse(data, detected, max_pages=max_pages)
        conn.send(Parsed(document))
        if thumbnail_pages and detected.kind in ("pdf", "image"):
            renderer = PageRenderer(data, pdf=detected.kind == "pdf")
            total = min(len(document.pages), thumbnail_pages)
            for index in range(total):
                conn.send(Thumbnail(index, total, renderer.thumbnail(index)))
            renderer.close()
        conn.send(None)
    except ParseError as exc:
        conn.send(_Failed(exc.code, exc.params))
    except MemoryError:
        conn.send(_Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()  # the child's stderr, for whoever runs the API
        conn.send(_Failed("files.parse_failed", {}))
    finally:
        conn.close()


def _thumbnail_child(conn: Connection, data: bytes, pdf: bool, memory_limit: int) -> None:
    limit_memory(memory_limit)
    try:
        renderer = PageRenderer(data, pdf=pdf)
        conn.send(Thumbnail(0, 1, renderer.thumbnail(0)))
        renderer.close()
        conn.send(None)
    except Exception:
        conn.send(_Failed("files.parse_failed", {}))
    finally:
        conn.close()


def _render_child(
    conn: Connection,
    data: bytes,
    pdf: bool,
    pages: Sequence[int] | int,
    split_tall: bool,
    parts: bool,
    memory_limit: int,
) -> None:
    """Page images for a vision model: the given pages that exist, or the first `pages`."""
    limit_memory(memory_limit)
    try:
        renderer = PageRenderer(data, pdf=pdf, split_tall=split_tall)
        count = renderer.page_count
        conn.send(PageCount(count))
        indexes = range(min(count, pages)) if isinstance(pages, int) else pages
        for index in indexes:
            if 0 <= index < count:
                images = renderer.model_parts(index) if parts else [renderer.model_image(index)]
                conn.send(Rendered(index, images))
        renderer.close()
        conn.send(None)
    except MemoryError:
        conn.send(_Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()
        conn.send(_Failed("files.parse_failed", {}))
    finally:
        conn.close()


def _ocr_child(conn: Connection, model: str, data: bytes, pdf: bool) -> None:
    """Local OCR (M06 `local_ocr`) of the document's pages it is sent, a list of indexes at a
    time, until `None`; each page is rendered and read here, answered as it is done, and each
    list is closed with `None`. A list sent with `digest_only` is rendered and answered with
    each page's `Digest` only, not read. A page that does not render is left out. The engine
    loads once here, so its memory goes when the child ends and a crash takes only the child
    down. There is no address-space limit (the engine needs gigabytes); the per-page deadline
    still applies."""
    renderer: PageRenderer | None = None
    try:
        from semestra.modules.ai import local_ocr

        renderer = PageRenderer(data, pdf=pdf)
        while (request := conn.recv()) is not None:
            digest_only, pages = request
            for index, page in enumerate(pages):
                try:
                    parts = renderer.local_ocr_parts(page)
                except Exception:
                    traceback.print_exc()
                    continue
                digest = parts_digest([part.png for part in parts])
                if digest_only:
                    conn.send(Digest(index, digest))
                    continue
                lines: list[OcrLine] = []
                for part in parts:
                    lines += _on_page(part, local_ocr.recognize(model, part.png))
                conn.send(Recognized(index, lines, digest))
            conn.send(None)
    except EOFError:
        pass  # the parent went away
    except MemoryError:
        conn.send(_Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()
        conn.send(_Failed("files.parse_failed", {}))
    finally:
        if renderer is not None:
            renderer.close()
        conn.close()


def _on_page(
    part: OcrPart, lines: list[tuple[str, float, tuple[float, float, float, float]]]
) -> list[OcrLine]:
    """The part's lines (as `local_ocr.recognize` reads them) placed on the page, without those
    whose middle is in a neighbour's band (read there too, where the parts overlap)."""
    out: list[OcrLine] = []
    for text, score, (x0, y0, x1, y1) in lines:
        box = (
            part.left + x0 / part.zoom,
            part.top + y0 / part.zoom,
            part.left + x1 / part.zoom,
            part.top + y1 / part.zoom,
        )
        if part.owns[0] <= (box[1] + box[3]) / 2 < part.owns[1]:
            out.append(OcrLine(text, score, box))
    return out


class OcrSession:
    """One local OCR child for a whole document (`ocr_session`): it renders the pages itself
    and loads the engine once; the parent asks for pages in batches."""

    def __init__(self, conn: Connection, process: BaseProcess, load_limit: float) -> None:
        self._conn = conn
        self._process = process
        # What the first page read may take on top of `page_limit`: the engine loads then.
        # Naming pages (`digests`) loads nothing, so it leaves this for the first `read`.
        self._first_limit = load_limit

    async def digests(self, pages: Sequence[int], *, page_limit: float) -> dict[int, str]:
        """The `Digest` of each page, by its position in `pages` (a page that did not render is
        missing), without reading them. Raises like `read`."""
        found: dict[int, str] = {}
        async with aclosing(self._ask(True, pages, page_limit)) as messages:
            async for message in messages:
                if isinstance(message, Digest):
                    found[message.index] = message.digest
        return found

    async def read(self, pages: Sequence[int], *, page_limit: float) -> AsyncGenerator[Recognized]:
        """Text of the pages, in order; `Recognized.index` is the position in `pages`, and a
        page that did not render is missing. Raises `ParseError` when the child fails or a page
        runs out of time (the session cannot be used after that)."""
        async with aclosing(self._ask(False, pages, page_limit)) as messages:
            async for message in messages:
                if isinstance(message, Recognized):
                    yield message

    async def _ask(
        self, digest_only: bool, pages: Sequence[int], page_limit: float
    ) -> AsyncGenerator[Recognized | Digest]:
        try:
            await anyio.to_thread.run_sync(self._conn.send, (digest_only, list(pages)))
        except OSError:
            raise await _ended(self._process) from None
        extra = 0 if digest_only else self._first_limit
        if not digest_only:
            self._first_limit = 0
        deadline = time.monotonic() + extra + page_limit
        while True:
            message = await _receive(self._conn, self._process, deadline)
            if message is None:
                return
            if isinstance(message, _Failed):
                raise ParseError(message.code, **message.params)
            deadline = time.monotonic() + page_limit
            if isinstance(message, Recognized | Digest):
                yield message


@asynccontextmanager
async def ocr_session(
    model: str, data: bytes, *, pdf: bool, load_limit: float
) -> AsyncGenerator[OcrSession]:
    """A local OCR child for one document (a PDF, or an image when not `pdf`); one at a time on
    the server (each holds a gigabyte or more), and it counts as one of the `MAX_CHILDREN`. The
    first page read gets `load_limit` more to load the model."""
    async with _process(_ocr_child, (model, data, pdf), ocr=True) as (conn, process):
        yield OcrSession(conn, process, load_limit)


async def render_isolated(
    data: bytes,
    *,
    pdf: bool,
    pages: Sequence[int] | int,
    time_limit: float,
    memory_limit: int,
    split_tall: bool = False,
    parts: bool = False,
) -> Rendering:
    """Images of the pages (`model_image`), rendered in a child process like `parse_isolated`.
    With `split_tall`, a long image's pages are its parts (`PageRenderer`); with `parts`, a tall
    page comes in parts (`model_parts`), otherwise each page is one image."""
    wanted = pages if isinstance(pages, int) else list(pages)
    out = Rendering(0, {})
    args = (data, pdf, wanted, split_tall, parts, memory_limit)
    async with aclosing(_run(_render_child, args, time_limit)) as m:
        async for message in m:
            if isinstance(message, PageCount):
                out = Rendering(message.count, out.images)
            elif isinstance(message, Rendered):
                out.images[message.index] = message.images
    return out


async def parse_isolated(
    data: bytes,
    detected: Detected,
    *,
    max_pages: int,
    thumbnail_pages: int,
    time_limit: float,
    memory_limit: int,
) -> AsyncGenerator[Parsed | Thumbnail]:
    """Yields the parsed document, then a preview per page (PDFs and images). Raises
    `ParseError("files.too_complex")` when the child runs out of time or memory while parsing;
    once the document is out, previews are best effort: a failure or the deadline only ends
    them."""
    args = (data, detected, max_pages, thumbnail_pages, memory_limit)
    parsed = False
    # Closed with this generator, so a caller that stops early still ends the child.
    async with aclosing(_run(_child, args, time_limit)) as messages:
        try:
            async for message in messages:
                if isinstance(message, Parsed | Thumbnail):
                    parsed = parsed or isinstance(message, Parsed)
                    yield message
        except ParseError:
            if not parsed:
                raise


async def thumbnail_isolated(
    data: bytes, *, pdf: bool, time_limit: float, memory_limit: int
) -> bytes | None:
    """The first page's preview alone, for a file whose text is known (`readings.py`); None when
    it cannot be rendered."""
    try:
        async with aclosing(_run(_thumbnail_child, (data, pdf, memory_limit), time_limit)) as m:
            async for message in m:
                if isinstance(message, Thumbnail):
                    return message.png
    except ParseError:
        pass
    return None


@asynccontextmanager
async def _child_slot(*, ocr: bool) -> AsyncGenerator[None]:
    """Queue for the background slot before reserving OCR or a general slot, and always take
    the general slot last. Report one wait even if several limits are reached in turn."""
    loop = asyncio.get_running_loop()
    if (limits := _limiters.get(loop)) is None:
        limits = _limiters[loop] = _Limiters()
    needed: list[anyio.CapacityLimiter] = []
    if jobs.in_background():
        needed.append(limits.background)
    if ocr:
        needed.append(limits.ocr)
    needed.append(limits.total)

    # A second request by the holder of an exclusive slot must fail rather than wait for
    # itself. Capture the borrower here: another task may close the generator and release it.
    task = asyncio.current_task()
    owner = weakref.ref(task) if task is not None else object()
    with contextlib.ExitStack() as held:
        async with contextlib.AsyncExitStack() as queue:
            waiting = False
            for limiter in needed:
                borrower = object() if limiter is limits.total else owner
                try:
                    limiter.acquire_on_behalf_of_nowait(borrower)
                except anyio.WouldBlock:
                    if not waiting:
                        await queue.enter_async_context(jobs.waiting("files.parse_slot"))
                        waiting = True
                    await limiter.acquire_on_behalf_of(borrower)
                # Including cancellation while notifying the job that the wait ended.
                held.callback(limiter.release_on_behalf_of, borrower)
        yield


async def _finish_in_thread(fn: Callable[[], None]) -> None:
    """Neither a cancelled scope nor a direct Task.cancel() may leave a thread starting or
    reaping a child after we have handed its slot to someone else."""
    with anyio.CancelScope(shield=True):
        work = asyncio.create_task(anyio.to_thread.run_sync(fn))
        cancelled = None
        while not work.done():
            try:
                await asyncio.shield(work)
            except asyncio.CancelledError as exc:
                cancelled = exc
        work.result()
        if cancelled is not None:
            raise cancelled


@asynccontextmanager
async def _process(
    target: Callable[..., None], args: tuple[object, ...], *, ocr: bool = False
) -> AsyncGenerator[tuple[Connection, BaseProcess]]:
    async with _child_slot(ocr=ocr):
        # The uncontended path takes its slots without yielding. Honor cancellation before
        # shielding the actual start, and again if the scope was cancelled during the start.
        await anyio.lowlevel.checkpoint()
        ours, theirs = multiprocessing.Pipe(duplex=ocr)
        process = _context().Process(target=target, args=(theirs, *args), daemon=True)

        def stop() -> None:
            if ocr:
                with contextlib.suppress(OSError, ValueError):
                    ours.send(None)
            ours.close()
            if process.pid is None:  # start failed
                return
            if ocr:
                process.join(2)
            if process.is_alive():
                process.kill()
            process.join(5)

        try:
            with theirs:
                await _finish_in_thread(process.start)
            await anyio.lowlevel.checkpoint_if_cancelled()
            yield ours, process
        finally:
            await _finish_in_thread(stop)


async def _ended(process: BaseProcess) -> ParseError:
    """Why a child ended without a word: the memory limit, or a crash in C code."""
    await anyio.to_thread.run_sync(process.join, 5)
    return ParseError("files.too_complex" if was_killed(process.exitcode) else "files.parse_failed")


async def _receive(conn: Connection, process: BaseProcess, deadline: float) -> object:
    """The child's next message. Raises `ParseError` when it has ended or the deadline passed."""
    try:
        while True:
            ready = await anyio.to_thread.run_sync(conn.poll, _POLL_SECONDS)
            if time.monotonic() > deadline:
                raise ParseError("files.too_complex")
            if ready:
                return await anyio.to_thread.run_sync(conn.recv)
    except EOFError, OSError:  # it ended; on Windows already `poll` can raise
        raise await _ended(process) from None


async def _run(
    target: Callable[..., None],
    args: tuple[object, ...],
    time_limit: float,
    *,
    step_limit: float | None = None,
) -> AsyncGenerator[object]:
    """Runs `target(conn, *args)` in a child process and yields what it sends until `None`.
    With `step_limit`, each message moves the deadline to that long after it."""
    async with _process(target, args) as (receiver, process):
        deadline = time.monotonic() + time_limit
        while True:
            message = await _receive(receiver, process, deadline)
            if message is None:
                return
            if isinstance(message, _Failed):
                raise ParseError(message.code, **message.params)
            if step_limit is not None:
                deadline = time.monotonic() + step_limit
            yield message
