"""stored dates: between 1900 and 2199

Dates had no limits: a term ending in the year 9999 made its pages slow, and one at either end of
the calendar could not be opened at all. Those dates move to the nearest one inputs accept now
(`core/when.py`), where they can be seen and corrected.

Revision ID: 0126
Revises: 0125
Create Date: 2027-01-01 05:00:00

"""

from collections.abc import Sequence
from datetime import UTC, date, datetime, time

import sqlalchemy as sa
from alembic import op

revision: str = "0126"
down_revision: str | Sequence[str] | None = "0125"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FIRST = date(1900, 1, 1)
LAST = date(2199, 12, 31)
DAYS = {
    "academics_terms": ("start_date", "end_date"),
    "schedule_meeting_exceptions": ("original_date", "new_date"),
    "schedule_events": ("start_date", "end_date"),
    "tasks_items": ("due_date",),
    "grading_assessments": ("due_date",),
}


def _clamp(table: str, name: str, kind: sa.types.TypeEngine[object], first: object, last: object):
    column = sa.column(name, kind)
    rows = sa.table(table, column)
    op.execute(rows.update().where(column < first).values({name: first}))
    op.execute(rows.update().where(column > last).values({name: last}))


def upgrade() -> None:
    for table, names in DAYS.items():
        for name in names:
            _clamp(table, name, sa.Date(), FIRST, LAST)
    first = datetime.combine(FIRST, time(), UTC)
    last = datetime.combine(LAST, time(23, 59), UTC)
    for name in ("start_at", "end_at"):
        _clamp("schedule_events", name, sa.DateTime(timezone=True), first, last)


def downgrade() -> None:
    """The dates that were moved are not known any more."""
