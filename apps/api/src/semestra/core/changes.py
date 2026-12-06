"""How many times each user's rows of a table changed, counted by the database itself.

A reader that answers "not modified" from a table without reading it (the calendar feed, M04 §4)
needs a value that changes with every committed write. Timestamps are not that: writers set
`updated_at` to when their request or job started (`ctx.now`), so a write that started first and
commits last leaves `max(updated_at)` where it was. Instead, triggers on a counted table add 1 to
`core_table_changes` for the row's user on every insert, update and delete, in the writer's own
transaction: the count moves exactly when the write commits, whatever the writer set, and also
for text SQL, `ON CONFLICT DO UPDATE` and restores.

A table is counted once a migration runs `count_changes_sql(<table>)` (0107 for the calendar
sources' tables). Rebuilding a table (Alembic batch mode with `recreate`) drops its triggers: run
it again after. `tests/test_calendar_versions.py` checks that every table a calendar source
stamps has them.
"""

from typing import Any

from sqlalchemy import ForeignKey, Integer, ScalarSelect, String, func, select
from sqlalchemy.orm import Mapped, mapped_column

from semestra.core.db import Base

TABLE = "core_table_changes"


class CoreTableChange(Base):
    __tablename__ = TABLE

    user_id: Mapped[str] = mapped_column(
        String, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    table_name: Mapped[str] = mapped_column(String, primary_key=True)
    changes: Mapped[int] = mapped_column(Integer)


def change_count(user_id: str | None, model: Any) -> ScalarSelect[int]:
    """The user's change count of `model`'s table (0 before the first write)."""
    name = model.__table__.name
    return (
        select(func.coalesce(func.max(CoreTableChange.changes), 0))
        .where(CoreTableChange.user_id == user_id, CoreTableChange.table_name == name)
        .scalar_subquery()
    )


def count_changes_sql(table: str) -> list[str]:
    """The triggers that count the changes of `table` (it needs `user_id`), for a migration.
    A delete during an account deletion (cascading from `auth_users`) counts nothing."""
    # `table` is a name a migration writes, not input.
    bump = (
        f"INSERT INTO {TABLE} (user_id, table_name, changes) SELECT {{row}}.user_id, '{table}', 1"  # noqa: S608
        " WHERE EXISTS (SELECT 1 FROM auth_users WHERE id = {row}.user_id)"
        " ON CONFLICT (user_id, table_name) DO UPDATE SET changes = changes + 1;"
    )
    return [
        f"CREATE TRIGGER {table}_count_{op} AFTER {op.upper()} ON {table} FOR EACH ROW"
        f" BEGIN {bump.format(row=row)} END"
        for op, row in (("insert", "NEW"), ("update", "NEW"), ("delete", "OLD"))
    ]


def drop_count_changes_sql(table: str) -> list[str]:
    return [f"DROP TRIGGER IF EXISTS {table}_count_{op}" for op in ("insert", "update", "delete")]
