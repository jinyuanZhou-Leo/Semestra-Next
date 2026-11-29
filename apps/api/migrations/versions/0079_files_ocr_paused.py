"""files: scanned pages paused at the monthly AI limit

`files_documents.ocr_paused` marks a document whose scanned pages were left unread because the
user's monthly AI limit was reached while a source's file was read (M06 §7.1): the file is read
again once the limit lifts. Existing documents were not paused.

Revision ID: 0079
Revises: 0078
Create Date: 2026-11-28 19:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0079"
down_revision: str | Sequence[str] | None = "0078"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("files_documents") as batch:
        batch.add_column(
            sa.Column("ocr_paused", sa.Boolean(), nullable=False, server_default=sa.text("0"))
        )


def downgrade() -> None:
    with op.batch_alter_table("files_documents") as batch:
        batch.drop_column("ocr_paused")
