"""schedule: office hours are a built-in class type

Weekly office hours are a section of the course like its lectures and tutorials (M04 §2), so
every Program gets the built-in type OH ("Office hours") after its other types. A Program that
already has a type with the code OH (one the user added) keeps it as it is.

Revision ID: 0078
Revises: 0077
Create Date: 2026-11-29 01:00:00.000000

"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0078"
down_revision: str | Sequence[str] | None = "0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    conn = op.get_bind()
    programs = sa.table("academics_programs", sa.column("id"), sa.column("user_id"))
    types = sa.table(
        "schedule_event_types",
        sa.column("id"),
        sa.column("user_id"),
        sa.column("program_id"),
        sa.column("code"),
        sa.column("name"),
        sa.column("color"),
        sa.column("icon"),
        sa.column("builtin"),
        sa.column("position"),
    )
    last: dict[str, int] = {}
    has_oh: set[str] = set()
    for program_id, code, position in conn.execute(
        sa.select(types.c.program_id, types.c.code, types.c.position)
    ):
        last[program_id] = max(last.get(program_id, -1), position)
        if code == "OH":
            has_oh.add(program_id)
    rows = [
        {
            "id": str(uuid.uuid7()),
            "user_id": user_id,
            "program_id": program_id,
            "code": "OH",
            "name": "Office hours",
            "color": None,
            "icon": "door-open",
            "builtin": True,
            "position": last.get(program_id, -1) + 1,
        }
        for program_id, user_id in conn.execute(sa.select(programs.c.id, programs.c.user_id))
        if program_id not in has_oh
    ]
    if rows:
        conn.execute(types.insert(), rows)


def downgrade() -> None:
    types = sa.table("schedule_event_types", sa.column("code"), sa.column("builtin"))
    op.get_bind().execute(types.delete().where(types.c.code == "OH", types.c.builtin.is_(True)))
