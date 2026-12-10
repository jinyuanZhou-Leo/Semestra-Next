"""files: the full-text index matches whole words instead of three-character pieces

`files_chunks_fts` used the `trigram` tokenizer, so `exam` matched "example" and words of one or
two characters (including most Chinese words) were not in the index at all. It now uses
`porter unicode61 remove_diacritics 2` and indexes `files.keywords.index_text` of each chunk:
compatibility-folded text with an invisible separator between adjacent CJK characters, so each
of them is a word of its own. The index is rebuilt from `files_chunks`.

Revision ID: 0112
Revises: 0111
Create Date: 2026-12-10 15:00:00

"""

import re
import unicodedata
from collections.abc import Sequence

from alembic import op

revision: str = "0112"
down_revision: str | Sequence[str] | None = "0111"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Same text as indexing.heading_text: the heading path joined with " > ".
_HEADING = "(SELECT group_concat(value, ' > ') FROM json_each(c.heading_path))"
# A copy of files.keywords.index_text as it is in this revision.
_CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯豈-﫿]")


def _index_text(text: str | None) -> str:
    out: list[str] = []
    previous = False
    for ch in text or "":
        cjk = bool(_CJK.match(ch))
        if cjk and previous:
            out.append("​")
        previous = cjk
        out.append(unicodedata.normalize("NFKC", ch))
    return "".join(out)


def _refill(create: str, transform: bool) -> None:
    op.execute("DROP TABLE IF EXISTS files_chunks_fts")
    op.execute(create)
    if transform:
        connection = op.get_bind().connection.driver_connection
        connection.create_function("files_index_text", 1, _index_text, deterministic=True)  # pyright: ignore[reportOptionalMemberAccess, reportAttributeAccessIssue]
        text, heading = "files_index_text(c.text)", f"files_index_text(coalesce({_HEADING}, ''))"
    else:
        text, heading = "c.text", f"coalesce({_HEADING}, '')"
    op.execute(
        "INSERT INTO files_chunks_fts(rowid, text, heading_path) "
        f"SELECT c.fts_rowid, {text}, {heading} FROM files_chunks c "
        "WHERE c.fts_rowid IS NOT NULL"
    )


def upgrade() -> None:
    _refill(
        "CREATE VIRTUAL TABLE files_chunks_fts USING fts5(text, heading_path, content='', "
        "contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2')",
        transform=True,
    )


def downgrade() -> None:
    _refill(
        "CREATE VIRTUAL TABLE files_chunks_fts USING fts5(text, heading_path, content='', "
        "contentless_delete=1, tokenize='trigram')",
        transform=False,
    )
