"""auth: an account may have no email address; notifications: the desktop app as a device

The desktop app (M19) opens straight into an account nobody signs in to, so it has no address.
An account being deleted gives its address up instead of taking a made-up one.

The app gets its notifications over the live connection its window keeps open, so its device has
no push subscription: `kind` tells the two apart and the subscription's keys may be missing.

Revision ID: 0123
Revises: 0122
Create Date: 2026-12-23 20:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0123"
down_revision: str | Sequence[str] | None = "0122"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _set_email_nullable(nullable: bool) -> None:
    """Rebuilds the table. The change counters' triggers on other tables (0107) read it, and
    SQLite would refuse the final rename while they point at the dropped one, unless renames are
    told to leave triggers and references alone: they mean `auth_users` before and after."""
    op.execute("PRAGMA legacy_alter_table=ON")
    with op.batch_alter_table("auth_users") as batch:
        batch.alter_column("email", existing_type=sa.String(), nullable=nullable)
    op.execute("PRAGMA legacy_alter_table=OFF")


def upgrade() -> None:
    _set_email_nullable(True)
    op.execute("UPDATE auth_users SET email = NULL WHERE deleted_at IS NOT NULL")
    with op.batch_alter_table("notifications_devices") as batch:
        batch.add_column(sa.Column("kind", sa.String(), nullable=False, server_default="push"))
        batch.alter_column("p256dh", existing_type=sa.String(), nullable=True)
        batch.alter_column("auth", existing_type=sa.String(), nullable=True)
    with op.batch_alter_table("notifications_devices") as batch:
        batch.alter_column("kind", existing_type=sa.String(), server_default=None)


def downgrade() -> None:
    op.execute("DELETE FROM notifications_devices WHERE kind <> 'push'")
    with op.batch_alter_table("notifications_devices") as batch:
        batch.drop_column("kind")
        batch.alter_column("p256dh", existing_type=sa.String(), nullable=False)
        batch.alter_column("auth", existing_type=sa.String(), nullable=False)
    op.execute("UPDATE auth_users SET email = 'none+' || id || '@invalid' WHERE email IS NULL")
    _set_email_nullable(False)
