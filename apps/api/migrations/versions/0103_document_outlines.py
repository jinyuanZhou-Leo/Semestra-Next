"""files, agent: a document's outline (and an attachment's characters) found once when read

`files.document.outline` and the assistant's attachments read every page to find the headings on
each request (two copies of one scan). Pages do not change once read, so the outline is now
found when a document or an attachment is stored (`files/documents.outline_of`) and kept on
`files_documents.outline`, `agent_attachments.outline` and `agent_attachments.char_count`. Rows
stored before this get theirs here, from their pages.

Revision ID: 0103
Revises: 0102
Create Date: 2026-12-05 18:00:00

"""

import json
import re
from collections.abc import Iterable, Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0103"
down_revision: str | Sequence[str] | None = "0102"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# A markdown heading and inline marks (`files/chunking.py` at 0103).
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_INLINE = re.compile(r"\*\*(.+?)\*\*|\*([^*\s][^*]*?)\*|(?<!\w)_([^_\s][^_]*?)_(?!\w)|`([^`]+)`")


def _outline(pages: Iterable[tuple[int, str]]) -> list[dict[str, object]]:
    """`files/documents.outline_of` at 0103."""
    entries: list[dict[str, object]] = []
    for page_no, markdown in pages:
        fenced = False
        for line in markdown.split("\n"):
            if line.lstrip().startswith("```"):
                fenced = not fenced
            elif not fenced and (match := _HEADING.match(line)):
                title = _INLINE.sub(
                    lambda m: next(g for g in m.groups() if g is not None), match[2]
                ).strip()
                entries.append({"level": len(match[1]), "title": title, "page": page_no})
    return entries


def _fill(conn: sa.Connection, pages_sql: str, update_sql: str, *, chars: bool) -> None:
    owner: str | None = None
    pages: list[tuple[int, str]] = []

    def flush() -> None:
        if owner is None:
            return
        params: dict[str, object] = {"id": owner, "outline": json.dumps(_outline(pages))}
        if chars:
            params["chars"] = sum(len(markdown) for _, markdown in pages)
        conn.execute(sa.text(update_sql), params)

    for row_id, page_no, markdown in conn.execute(sa.text(pages_sql)):
        if row_id != owner:
            flush()
            owner, pages = row_id, []
        pages.append((page_no, markdown or ""))
    flush()


def upgrade() -> None:
    with op.batch_alter_table("files_documents") as batch:
        batch.add_column(sa.Column("outline", sa.JSON(), nullable=False, server_default="[]"))
    with op.batch_alter_table("agent_attachments") as batch:
        batch.add_column(sa.Column("char_count", sa.Integer(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("outline", sa.JSON(), nullable=False, server_default="[]"))
    conn = op.get_bind()
    _fill(
        conn,
        "SELECT document_id, page_no, markdown FROM files_document_pages"
        " ORDER BY document_id, page_no",
        "UPDATE files_documents SET outline = :outline WHERE id = :id",
        chars=False,
    )
    _fill(
        conn,
        "SELECT attachment_id, page_no, markdown FROM agent_attachment_pages"
        " ORDER BY attachment_id, page_no",
        "UPDATE agent_attachments SET outline = :outline, char_count = :chars WHERE id = :id",
        chars=True,
    )


def downgrade() -> None:
    with op.batch_alter_table("agent_attachments") as batch:
        batch.drop_column("outline")
        batch.drop_column("char_count")
    with op.batch_alter_table("files_documents") as batch:
        batch.drop_column("outline")
