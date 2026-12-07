"""settings: calendar settings are personal, materials settings belong to the Program

The settings dialog lists every level in one sidebar (M11 §5.2), and two namespaces move to the
level they are about:

- `calendar` (default view, hours shown, weekends…) is how the user likes calendars to look, the
  same in every Program: it is set on the account only. Values a Program or a term set go. The
  day column width, a number of pixels, becomes one of three choices (fit, 140, 200).
- `lms.materials` (whether a course's materials come in and how they are kept) is set per
  Program, which a course may still override. The account's choice becomes each Program's,
  unless the Program had one; the account's row goes.

Revision ID: 0109
Revises: 0108
Create Date: 2026-12-07 16:00:00

"""

import json
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

from semestra.core.db import UTCDateTime, new_id

revision: str = "0109"
down_revision: str | Sequence[str] | None = "0108"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _load(raw: object) -> dict[str, object]:
    return json.loads(raw) if isinstance(raw, str) else dict(raw or {})  # type: ignore[arg-type]


def _column_width(px: object) -> int:
    if not isinstance(px, int) or px <= 0:
        return 0
    return 140 if px < 170 else 200


def upgrade() -> None:
    conn = op.get_bind()
    op.execute(
        "DELETE FROM settings_values WHERE namespace = 'calendar' AND scope_type != 'account'"
    )
    calendars = conn.execute(
        sa.text("SELECT id, data FROM settings_values WHERE namespace = 'calendar'")
    ).all()
    for row_id, raw in calendars:
        values = _load(raw)
        if "min_column_width" in values:
            values["min_column_width"] = _column_width(values["min_column_width"])
            conn.execute(
                sa.text("UPDATE settings_values SET data = :d WHERE id = :id"),
                {"d": json.dumps(values), "id": row_id},
            )
    accounts = conn.execute(
        sa.text(
            "SELECT id, user_id, data FROM settings_values"
            " WHERE namespace = 'lms.materials' AND scope_type = 'account'"
        )
    ).all()
    now = datetime.now(UTC)
    for row_id, user_id, raw in accounts:
        values = _load(raw)
        programs = conn.execute(
            sa.text("SELECT id FROM academics_programs WHERE user_id = :u"), {"u": user_id}
        ).scalars()
        for program_id in programs:
            own = conn.execute(
                sa.text(
                    "SELECT id, data FROM settings_values WHERE user_id = :u"
                    " AND namespace = 'lms.materials' AND scope_type = 'program'"
                    " AND scope_id = :p"
                ),
                {"u": user_id, "p": program_id},
            ).first()
            if own is None and values:
                conn.execute(
                    sa.text(
                        "INSERT INTO settings_values (id, user_id, namespace, scope_type,"
                        " scope_id, data, created_at, updated_at) VALUES (:id, :u,"
                        " 'lms.materials', 'program', :p, :d, :now, :now)"
                    ).bindparams(sa.bindparam("now", type_=UTCDateTime())),
                    {"id": new_id(), "u": user_id, "p": program_id, "d": json.dumps(values),
                     "now": now},
                )
            elif own is not None:
                conn.execute(
                    sa.text("UPDATE settings_values SET data = :d WHERE id = :id"),
                    {"d": json.dumps({**values, **_load(own[1])}), "id": own[0]},
                )
        conn.execute(sa.text("DELETE FROM settings_values WHERE id = :id"), {"id": row_id})


def downgrade() -> None:
    pass  # rows at levels the older code does not read are ignored there: nothing to undo
