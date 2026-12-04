"""tasks: three priority levels; `urgent` (API only) becomes `high`

Revision ID: 0099
Revises: 0098
Create Date: 2026-12-04 22:30:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0099"
down_revision: str | Sequence[str] | None = "0098"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("UPDATE tasks_items SET priority = 'high' WHERE priority = 'urgent'")
    op.execute(
        "UPDATE settings_values SET data = json_set(data, '$.default_priority', 'high') "
        "WHERE namespace = 'tasks' AND json_extract(data, '$.default_priority') = 'urgent'"
    )


def downgrade() -> None:
    # Which high tasks were urgent is not kept; high is a level of the older schema too.
    pass
