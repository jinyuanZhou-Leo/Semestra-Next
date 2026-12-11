"""settings: the first day of the week is stored on the account

`week_start = 0` meant "follow the language", and the language could be the browser's, which only
the web page knows: background jobs, reminders and calendar feeds then numbered a term's weeks by
English (Sunday) while the page used Monday. The week start numbers a term's weeks, so it is now
always 1 (Monday) or 7 (Sunday) on the account (M11 §2). A row that followed the language keeps
what its language gave: Monday for Chinese, else Sunday (also when the language followed the
browser, which is what feeds and reminders used). Accounts without a preferences row are read by
the same rule from the language they signed up in (`settings.service.default_week_start`).

Revision ID: 0114
Revises: 0112
Create Date: 2026-12-11 17:00:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0114"
down_revision: str | Sequence[str] | None = "0112"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE settings_preferences SET week_start = "
        "CASE WHEN locale LIKE 'zh%' THEN 1 ELSE 7 END WHERE week_start NOT IN (1, 7)"
    )


def downgrade() -> None:
    # 1 and 7 still mean Monday and Sunday to the previous version.
    pass
