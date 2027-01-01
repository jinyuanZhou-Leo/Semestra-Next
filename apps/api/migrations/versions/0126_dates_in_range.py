"""stored dates: between 1900 and 2199

Dates had no limits: a term ending in the year 9999 made its pages slow, and one at either end of
the calendar could not be opened at all. Those dates move to the nearest one inputs accept now
(`core/when.py`), where they can be seen and corrected.

A change to one class of a weekly meeting is different: its `original_date` says which class it is
about. That class is gone once its term ends within the range, and on another day the change would
cancel or move a class nobody touched, so it is deleted.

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
    "schedule_meeting_exceptions": ("new_date",),
    "schedule_events": ("start_date", "end_date"),
    "tasks_items": ("due_date",),
    "grading_assessments": ("due_date",),
}


def _clamp(
    table: str, names: tuple[str, ...], kind: sa.types.TypeEngine[object], first: object, last: object
) -> None:
    """All of a table's columns in one statement: its checks (a start before its end) also hold
    halfway."""
    columns = [sa.column(name, kind) for name in names]
    rows = sa.table(table, *columns)
    op.execute(
        rows.update()
        .where(sa.or_(*(sa.or_(c < first, c > last) for c in columns)))
        .values(
            {
                c.name: sa.case(
                    (c < first, sa.literal(first, kind)), (c > last, sa.literal(last, kind)), else_=c
                )
                for c in columns
            }
        )
    )


def upgrade() -> None:
    original = sa.column("original_date", sa.Date())
    exceptions = sa.table("schedule_meeting_exceptions", original)
    op.execute(exceptions.delete().where(sa.or_(original < FIRST, original > LAST)))
    for table, names in DAYS.items():
        _clamp(table, names, sa.Date(), FIRST, LAST)
    first = datetime.combine(FIRST, time(), UTC)
    last = datetime.combine(LAST, time.max, UTC)
    _clamp("schedule_events", ("start_at", "end_at"), sa.DateTime(timezone=True), first, last)


def downgrade() -> None:
    """The dates that were moved are not known any more."""
