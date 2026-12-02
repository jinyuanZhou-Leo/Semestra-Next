"""caldav: locations set on a device before to-dos had one

Before 0089 a location set in Reminders or another CalDAV client stayed only in the kept
iCalendar text (`caldav_items.ical`). It becomes the to-do's own location, as a client's edit
would now, and leaves the kept text, where Semestra writes it from the to-do (M05 §11).

Revision ID: 0091
Revises: 0090
Create Date: 2026-12-02 06:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from icalendar import Calendar, Todo

revision: str = "0091"
down_revision: str | Sequence[str] | None = "0090"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# `caldav.vtodo.LOCATION_MAX`, as of this revision.
LOCATION_MAX = 200


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT c.task_id, c.ical, t.location FROM caldav_items c "
            "JOIN tasks_items t ON t.id = c.task_id WHERE c.ical LIKE '%LOCATION%'"
        )
    ).all()
    for task_id, ical, current in rows:
        try:
            calendar = Calendar.from_ical(ical)
        except Exception:  # noqa: S112 - unreadable text is written anew from the to-do
            continue
        todo = next((c for c in calendar.subcomponents if isinstance(c, Todo)), None)
        if todo is None or "LOCATION" not in todo:
            continue
        value = todo.pop("LOCATION")
        # Several, when Semestra wrote one over the kept one: the client's is the first.
        first = value[0] if isinstance(value, list) else value
        location = " ".join(str(first).split())[:LOCATION_MAX] or None
        bind.execute(
            sa.text("UPDATE caldav_items SET ical = :ical WHERE task_id = :id"),
            {"ical": calendar.to_ical().decode(), "id": task_id},
        )
        if current is None and location is not None:
            bind.execute(
                sa.text("UPDATE tasks_items SET location = :location WHERE id = :id"),
                {"location": location, "id": task_id},
            )


def downgrade() -> None:
    # The locations stay on the to-dos; the kept text no longer needs them.
    pass
