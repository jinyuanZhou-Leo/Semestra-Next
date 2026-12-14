"""agent: a quiet routine run no longer archives its conversation

`agent_sessions.archived_at` now means only that the user archived the conversation (M12 归档).
A run that ended with nothing new to tell ("quiet") used to set it too, so opening one from the
routine's runs showed it as archived though it was in no list and could not be unarchived. The
conversations of runs that are still recorded as quiet are unarchived: the system archived them,
and the interface had no way to archive a routine's conversation, so no choice of the user's is
lost. Archived is also out of the way: no archived conversation stays pinned (Pin is hidden there,
so a pin left on one that moved to Archived could not be undone); the pins removed are not
recorded, so the downgrade cannot restore them. Conversations whose run records are gone (deleted routines, runs past 90 days) stay as
they are.

Revision ID: 0121
Revises: 0120
Create Date: 2026-12-14 12:00:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0121"
down_revision: str | Sequence[str] | None = "0120"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE agent_sessions SET archived_at = NULL "
        "WHERE archived_at IS NOT NULL AND id IN ("
        "SELECT session_id FROM agent_routine_runs "
        "WHERE status = 'quiet' AND session_id IS NOT NULL)"
    )
    op.execute("UPDATE agent_sessions SET pinned = 0 WHERE archived_at IS NOT NULL")


def downgrade() -> None:
    # The previous version archives a quiet run's conversation as the run ends.
    op.execute(
        "UPDATE agent_sessions SET archived_at = updated_at "
        "WHERE archived_at IS NULL AND id IN ("
        "SELECT session_id FROM agent_routine_runs "
        "WHERE status = 'quiet' AND session_id IS NOT NULL)"
    )
