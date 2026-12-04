"""grading: every course has a gradebook; a known final grade is its final_override

A course could switch its gradebook off and keep a hand-entered `manual_percentage`. That grade
becomes the course's final grade (`final_override_percentage`, which wins over the gradebook) and
both columns go.

Revision ID: 0097
Revises: 0096
Create Date: 2026-12-04 21:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0097"
down_revision: str | Sequence[str] | None = "0096"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE grading_course_results SET final_override_percentage = manual_percentage "
        "WHERE gradebook_enabled = 0 AND manual_percentage IS NOT NULL "
        "AND basis = 'percentage'"
    )
    with op.batch_alter_table("grading_course_results") as batch:
        batch.drop_column("manual_percentage")
        batch.drop_column("gradebook_enabled")


def downgrade() -> None:
    with op.batch_alter_table("grading_course_results") as batch:
        batch.add_column(sa.Column("manual_percentage", sa.Float(), nullable=True))
        batch.add_column(
            sa.Column("gradebook_enabled", sa.Boolean(), nullable=False, server_default=sa.true())
        )
