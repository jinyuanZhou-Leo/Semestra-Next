"""files: what OCR read on a page and what it read it from, for the file's next version

Reading a file again (its source changed, a newer reader, a backup) read every scanned page
again, though most pages are usually the same. `files_document_pages.ocr_text` keeps what OCR
added to a page and `ocr_key` names its input (engine, model, instructions, page images): the
next version takes the reading over for a page with the same key (`pipeline._earlier_ocr`).
Pages read before this have neither: the first reading after it reads them as before.

Revision ID: 0106
Revises: 0105
Create Date: 2026-12-05 19:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0106"
down_revision: str | Sequence[str] | None = "0105"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("files_document_pages") as batch:
        batch.add_column(sa.Column("ocr_key", sa.String(), nullable=True))
        batch.add_column(sa.Column("ocr_text", sa.String(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("files_document_pages") as batch:
        batch.drop_column("ocr_text")
        batch.drop_column("ocr_key")
