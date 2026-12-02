"""lms: announcement flags kept by course

A flag (0090) was a column of the stored announcement, which goes when the course is unlinked
or linked to another platform course: linking it again lost the flags. Flags now have their own
table, by the announcement's id in its course, like a to-do made from an announcement.

Revision ID: 0092
Revises: 0091
Create Date: 2026-12-02 06:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

import semestra.core.db

revision: str = "0092"
down_revision: str | Sequence[str] | None = "0091"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "lms_announcement_flags",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("course_id", sa.String(), nullable=False),
        sa.Column("external_id", sa.String(), nullable=False),
        sa.Column("flagged_at", semestra.core.db.UTCDateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(), nullable=False),
        sa.ForeignKeyConstraint(["course_id"], ["academics_courses.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["auth_users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("course_id", "external_id", name="uq_lms_announcement_flags_item"),
    )
    with op.batch_alter_table("lms_announcement_flags") as batch:
        batch.create_index("ix_lms_announcement_flags_course_id", ["course_id"])
        batch.create_index("ix_lms_announcement_flags_user_id", ["user_id"])
    # The flag takes the id of the announcement row it came from.
    op.execute(
        "INSERT INTO lms_announcement_flags (id, course_id, external_id, flagged_at, user_id) "
        "SELECT a.id, l.course_id, a.external_id, a.flagged_at, a.user_id "
        "FROM lms_announcements a JOIN lms_course_links l ON l.id = a.link_id "
        "WHERE a.flagged_at IS NOT NULL"
    )
    with op.batch_alter_table("lms_announcements") as batch:
        batch.drop_column("flagged_at")


def downgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.add_column(
            sa.Column("flagged_at", semestra.core.db.UTCDateTime(timezone=True), nullable=True)
        )
    op.execute(
        "UPDATE lms_announcements SET flagged_at = ("
        "SELECT f.flagged_at FROM lms_announcement_flags f "
        "JOIN lms_course_links l ON l.course_id = f.course_id "
        "WHERE l.id = lms_announcements.link_id "
        "AND f.external_id = lms_announcements.external_id)"
    )
    op.drop_table("lms_announcement_flags")
