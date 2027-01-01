"""caldav: a device's names and UIDs are one Program's

A device moves a reminder between the accounts of two Programs by writing it into one and then
deleting it from the other, under the same UID. With names and UIDs unique over the whole user,
the write took them from the to-do in the other Program, whose deletion then found nothing.

Revision ID: 0127
Revises: 0126
Create Date: 2027-01-01 06:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0127"
down_revision: str | Sequence[str] | None = "0126"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("caldav_items", sa.Column("program_id", sa.String(), nullable=True))
    op.execute(
        "UPDATE caldav_items SET program_id = "
        "(SELECT t.program_id FROM tasks_items t WHERE t.id = caldav_items.task_id)"
    )
    # Foreign keys leave no row without its to-do; one left by other means would stop the upgrade.
    op.execute("DELETE FROM caldav_items WHERE program_id IS NULL")
    with op.batch_alter_table("caldav_items", schema=None) as batch_op:
        batch_op.alter_column("program_id", existing_type=sa.String(), nullable=False)
        batch_op.create_foreign_key(
            batch_op.f("fk_caldav_items_program_id_academics_programs"),
            "academics_programs",
            ["program_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch_op.drop_index("uq_caldav_items_uid")
        batch_op.drop_index("uq_caldav_items_name")
        batch_op.create_index("uq_caldav_items_uid", ["program_id", "uid"], unique=True)
        batch_op.create_index("uq_caldav_items_name", ["program_id", "name"], unique=True)


def downgrade() -> None:
    # Two Programs may hold the same reminder now; the older one gives its names up, as before.
    op.execute(
        "DELETE FROM caldav_items WHERE EXISTS (SELECT 1 FROM caldav_items o "
        "WHERE o.user_id = caldav_items.user_id AND o.task_id > caldav_items.task_id "
        "AND (o.uid = caldav_items.uid OR o.name = caldav_items.name))"
    )
    with op.batch_alter_table("caldav_items", schema=None) as batch_op:
        batch_op.drop_index("uq_caldav_items_uid")
        batch_op.drop_index("uq_caldav_items_name")
        batch_op.drop_constraint(
            batch_op.f("fk_caldav_items_program_id_academics_programs"), type_="foreignkey"
        )
        batch_op.drop_column("program_id")
        batch_op.create_index("uq_caldav_items_uid", ["user_id", "uid"], unique=True)
        batch_op.create_index("uq_caldav_items_name", ["user_id", "name"], unique=True)
