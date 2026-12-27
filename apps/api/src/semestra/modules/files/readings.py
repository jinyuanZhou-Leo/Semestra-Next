"""A file's reading in a backup (M13): the text of its pages, OCR's included, so a restored file is
searchable without being read again.

Not in the module's JSON but one archive entry per file: a library's text is far larger than its
rows. The import keeps the entry in storage next to the file (`key`); the item's processing job
(`pipeline`) then takes it in place of parsing and OCR, and makes the rest from it as from any
other reading (outline, chunks, search index, vectors), one file at a time. So a restored LMS
file, whose bytes and credentials are not in the backup, is searchable too.

Pages are what a reading costs; everything else is made from them, and stays out of the backup.
"""

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.core.storage import Storage
from semestra.modules.files import content
from semestra.modules.files.models import FilesDocument, FilesDocumentPage, FilesItem
from semestra.modules.files.parse import ParsedDocument, ParsedPage
from semestra.modules.files.parse.readers import MAX_PAGES


class ReadingPage(BaseModel):
    """As `FilesDocumentPage`."""

    markdown: str
    latex: bool = False
    visual: bool = False
    ocr_used: bool = False
    ocr_key: str | None = None
    ocr_text: str | None = None


class Reading(BaseModel):
    # The version of the file it is a reading of (`content.version`).
    version: str | None
    mime_type: str | None
    parser_fingerprint: str
    ocr_skipped_pages: int = Field(default=0, ge=0)
    ocr_paused: bool = False
    pages: list[ReadingPage] = Field(max_length=MAX_PAGES)

    def document(self) -> ParsedDocument:
        return ParsedDocument(
            [
                ParsedPage(p.markdown, kind="mixed" if p.visual else "text", latex=p.latex)
                for p in self.pages
            ]
        )

    def ocr_pages(self) -> dict[int, tuple[str | None, str | None]]:
        return {i: (p.ocr_key, p.ocr_text) for i, p in enumerate(self.pages) if p.ocr_used}


def key(user_id: str, item_id: str) -> str:
    return f"users/{user_id}/files/{item_id}/reading.json"


def export(ctx: SyncCtx, item: FilesItem) -> bytes | None:
    """The item's current reading. None when there is none, or when it is of a local copy older
    than its source's version: the restored file opens as the source's current one."""
    if item.kind != "file" or item.doc_status != "ready":
        return None
    if content.follows_source(item) and content.version(item) != item.source_version:
        return None
    document = ctx.db.get(FilesDocument, item.active_document_id or "")
    if document is None:
        return None
    pages = ctx.db.scalars(
        select(FilesDocumentPage)
        .where(FilesDocumentPage.document_id == document.id)
        .order_by(FilesDocumentPage.page_no)
    )
    reading = Reading(
        version=content.version(item),
        mime_type=item.mime_type,
        parser_fingerprint=document.parser_fingerprint,
        ocr_skipped_pages=document.ocr_skipped_pages,
        ocr_paused=document.ocr_paused,
        pages=[ReadingPage.model_validate(p, from_attributes=True) for p in pages],
    )
    return reading.model_dump_json().encode()


def parse(data: bytes) -> Reading | None:
    """None for what is not a reading (a damaged or changed backup): the file is read again."""
    try:
        return Reading.model_validate_json(data)
    except ValidationError:
        return None


async def restored(
    storage: Storage, user_id: str, item_id: str, version: str | None
) -> Reading | None:
    """The reading a restore left for the item at `version`. One of another version (its source
    changed the file since) is of no use any more; `pipeline` removes it with the new reading."""
    try:
        data = b"".join([chunk async for chunk in storage.open(key(user_id, item_id))])
    except AppError:
        return None
    reading = parse(data)
    return reading if reading is not None and reading.version == version else None
