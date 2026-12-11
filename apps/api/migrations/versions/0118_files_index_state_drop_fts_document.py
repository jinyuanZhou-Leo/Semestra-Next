"""files: drop `files_index_state.fts_document_id`

The column was written when a document was indexed and never read: the full-text index is
keyed by chunk, and which document an item shows is `files_items.active_document_id`. Backups
never carried it (the table is rebuilt by reprocessing), so nothing else changes.

Revision ID: 0118
Revises: 0115
Create Date: 2026-12-11 21:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0118"
down_revision: str | Sequence[str] | None = "0115"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("files_index_state") as batch:
        batch.drop_column("fts_document_id")


def downgrade() -> None:
    with op.batch_alter_table("files_index_state") as batch:
        batch.add_column(sa.Column("fts_document_id", sa.String(), nullable=True))
