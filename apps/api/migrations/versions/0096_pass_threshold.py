"""grading: a pass/fail course's pass line

A pass/fail course can keep a gradebook; its percentage passes from `pass_threshold`, or from
where the Program's scale starts giving grade points while it is null.

Revision ID: 0096
Revises: 0095
Create Date: 2026-12-04 17:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0096"
down_revision: str | Sequence[str] | None = "0095"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("grading_course_results") as batch:
        batch.add_column(sa.Column("pass_threshold", sa.Float(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("grading_course_results") as batch:
        batch.drop_column("pass_threshold")
