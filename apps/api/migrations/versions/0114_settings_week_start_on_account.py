"""settings: the first day of the week is stored on the account

`week_start = 0` meant "follow the language", and the language could be the browser's, which only
the web page knows: background jobs, reminders and calendar feeds then numbered a term's weeks by
English (Sunday) while the page used Monday. The week start numbers a term's weeks, so it is now
always 1 (Monday) or 7 (Sunday) on the account (M11 §2). A row that followed the language keeps
what its language gave (`migration_rules.week_start_0114`): Monday for Chinese, else Sunday; when
the language followed the browser, the account's (`auth_users.locale`, the language last chosen),
which feeds and reminders used. An account that chose "follow the browser" has no language in the
database and gets Sunday; it can change it in settings. Accounts without a preferences row are read by the same rule from
that language (`settings.service.default_week_start`).

Revision ID: 0114
Revises: 0112
Create Date: 2026-12-11 17:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from semestra.migration_rules import week_start_0114

revision: str = "0114"
down_revision: str | Sequence[str] | None = "0112"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT p.user_id, p.locale, u.locale FROM settings_preferences p "
            "LEFT JOIN auth_users u ON u.id = p.user_id WHERE p.week_start NOT IN (1, 7)"
        )
    ).all()
    if rows:
        conn.execute(
            sa.text("UPDATE settings_preferences SET week_start = :w WHERE user_id = :u"),
            [
                {"w": week_start_0114(locale, account), "u": user_id}
                for user_id, locale, account in rows
            ],
        )


def downgrade() -> None:
    # 1 and 7 still mean Monday and Sunday to the previous version.
    pass
