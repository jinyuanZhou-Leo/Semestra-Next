"""core: look up a user's running jobs when choosing the next job

Revision ID: 0122
Revises: 0121
Create Date: 2026-12-18 16:35:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0122"
down_revision: str | Sequence[str] | None = "0121"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index("ix_core_jobs_status_user", "core_jobs", ["status", "user_id"])


def downgrade() -> None:
    op.drop_index("ix_core_jobs_status_user", table_name="core_jobs")
