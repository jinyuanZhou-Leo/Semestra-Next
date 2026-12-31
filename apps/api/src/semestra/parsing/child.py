"""What the child processes of `modules/files/isolated.py` run, and the messages they answer with.

A child started afresh (Windows has no fork) imports this module and what it imports, for every
file: only the readers, never the application (`tests/test_start.py`)."""

import hashlib
import traceback
from collections.abc import Sequence
from dataclasses import dataclass
from multiprocessing.connection import Connection

from semestra.parsing import ocr_engine
from semestra.parsing.detect import Detected
from semestra.parsing.memory_limit import limit_memory
from semestra.parsing.readers import ParsedDocument, ParseError, parse
from semestra.parsing.render import OcrLine, OcrPart, PageImage, PageRenderer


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
class Failed:  # ParseError itself does not survive pickling with its params
    code: str
    params: dict[str, object]


def parse_child(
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
        conn.send(Failed(exc.code, exc.params))
    except MemoryError:
        conn.send(Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()  # the child's stderr, for whoever runs the API
        conn.send(Failed("files.parse_failed", {}))
    finally:
        conn.close()


def thumbnail_child(conn: Connection, data: bytes, pdf: bool, memory_limit: int) -> None:
    limit_memory(memory_limit)
    try:
        renderer = PageRenderer(data, pdf=pdf)
        conn.send(Thumbnail(0, 1, renderer.thumbnail(0)))
        renderer.close()
        conn.send(None)
    except Exception:
        conn.send(Failed("files.parse_failed", {}))
    finally:
        conn.close()


def render_child(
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
        conn.send(Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()
        conn.send(Failed("files.parse_failed", {}))
    finally:
        conn.close()


def ocr_child(conn: Connection, model: str, data: bytes, pdf: bool) -> None:
    """Local OCR (M06 `local_ocr`) of the document's pages it is sent, a list of indexes at a
    time, until `None`; each page is rendered and read here, answered as it is done, and each
    list is closed with `None`. A list sent with `digest_only` is rendered and answered with
    each page's `Digest` only, not read. A page that does not render is left out. The engine
    loads once here, so its memory goes when the child ends and a crash takes only the child
    down. There is no address-space limit (the engine needs gigabytes); the per-page deadline
    still applies."""
    renderer: PageRenderer | None = None
    try:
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
                    lines += _on_page(part, ocr_engine.recognize(model, part.png))
                conn.send(Recognized(index, lines, digest))
            conn.send(None)
    except EOFError:
        pass  # the parent went away
    except MemoryError:
        conn.send(Failed("files.too_complex", {}))
    except Exception:
        traceback.print_exc()
        conn.send(Failed("files.parse_failed", {}))
    finally:
        if renderer is not None:
            renderer.close()
        conn.close()


def _on_page(part: OcrPart, lines: list[ocr_engine.Line]) -> list[OcrLine]:
    """The part's lines (as `ocr_engine.recognize` reads them) placed on the page, without those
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
