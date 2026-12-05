"""core: a job's subject (`subject_id`), indexed with its user and kind

Revision ID: 0100
Revises: 0099
Create Date: 2026-12-05 17:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0100"
down_revision: str | Sequence[str] | None = "0099"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("core_jobs", sa.Column("subject_id", sa.String(), nullable=True))
    # The jobs about one file name it in their payload; the processing list reads a week of them.
    op.execute(
        "UPDATE core_jobs SET subject_id = json_extract(payload, '$.item_id') "
        "WHERE kind IN ('files.process', 'files.process_synced')"
    )
    # A copy job stores one file; its payload named it in a list of one.
    op.execute(
        "UPDATE core_jobs SET subject_id = json_extract(payload, '$.item_ids[0]'), "
        "payload = json_object('item_id', json_extract(payload, '$.item_ids[0]')) "
        "WHERE kind IN ('files.store_copy', 'files.store_synced_copies')"
    )
    # A copy job asked for again while it ran keeps the next run's payload in the same shape.
    op.execute(
        "UPDATE core_jobs SET "
        "next_payload = json_object('item_id', json_extract(next_payload, '$.item_ids[0]')) "
        "WHERE kind IN ('files.store_copy', 'files.store_synced_copies') "
        "AND next_payload IS NOT NULL"
    )
    op.create_index(
        "ix_core_jobs_user_kind_subject", "core_jobs", ["user_id", "kind", "subject_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_core_jobs_user_kind_subject", table_name="core_jobs")
    with op.batch_alter_table("core_jobs") as batch:
        batch.drop_column("subject_id")
