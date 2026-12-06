"""Every calendar source's `version` covers the tables the source reads (M04 §3).

The subscription feed answers 304 from the sources' versions without building anything, so a
table a source reads but its `version` leaves out would keep a stale file in calendar apps with
no error anywhere. This reads each registered source's SQL and checks it against its version's,
and that the database counts every write to each stamped table (core/changes.py).
"""

import re
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import event, text
from sqlalchemy.dialects import sqlite

from semestra.core.context import system_ctx
from semestra.modules.academics import service as academics
from semestra.modules.lms.models import LmsCalendarEvent, LmsConnection, LmsCourseLink
from semestra.modules.schedule.calendar import OccurrenceQuery, sources
from semestra.testing import MakeUser

_TABLE = re.compile(r"\b(?:FROM|JOIN)\s+\"?(\w+)", re.IGNORECASE)
# Tables a source reads without stamping them, each with why its version still follows them.
NOT_STAMPED: dict[tuple[str, str], str] = {
    ("lms.events", "lms_course_links"): (
        "the sync writes its progress on every link each round; what the source reads of a link"
        " (which course, whether it syncs) shows in which events the events stamp counts, through"
        " its join on sync-enabled links"
    ),
}
_STAMPED = re.compile(r"core_table_changes\.table_name = '(\w+)'")


async def _seed(client: AsyncClient) -> tuple[str, str]:
    """A Program with a row in every table a source reads, so no source stops early."""

    async def call(method: str, url: str, **body: Any) -> Any:
        r = await client.request(method, url, json=body)
        assert r.status_code == 200, r.text
        return r.json()

    program = await call("POST", "/programs", name="BASc", timezone="America/Toronto")
    pid = program["id"]
    term = (
        await call(
            "POST",
            f"/programs/{pid}/terms",
            name="Winter 2026",
            start_date="2026-01-05",
            end_date="2026-04-24",
        )
    )["term"]
    course = await call(
        "POST",
        f"/programs/{pid}/courses",
        title="Programming",
        code="APS105H1",
        term_ids=[term["id"]],
    )
    section = (
        await call(
            "POST",
            f"/courses/{course['id']}/sections:batch",
            sections=[
                {
                    "term_id": term["id"],
                    "type_code": "LEC",
                    "section_code": "LEC0101",
                    "meetings": [{"weekday": 1, "start_time": "10:00", "end_time": "11:00"}],
                }
            ],
        )
    )["items"][0]
    meeting = section["meetings"][0]
    await call(
        "PUT",
        f"/meetings/{meeting['id']}/exceptions/2026-01-19",
        kind="moved",
        new_date="2026-01-20",
    )
    await call(
        "POST",
        f"/programs/{pid}/events",
        title="Exam",
        start_at="2026-02-05T09:00",
        end_at="2026-02-05T11:00",
    )
    await call("POST", f"/programs/{pid}/tasks", title="Lab", due_date="2026-01-20")
    return pid, course["id"]


async def test_every_source_version_covers_the_tables_it_reads(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: Any
):
    user = await make_user()
    await login_as(client, user)
    pid, course_id = await _seed(client)
    async with system_ctx(app.state, user.id) as ctx:
        connection = LmsConnection(user_id=user.id, provider="canvas", display_name="Canvas")
        ctx.db.add(connection)
        await ctx.run(lambda c: c.db.flush())
        link = LmsCourseLink(
            user_id=user.id,
            course_id=course_id,
            program_id=pid,
            connection_id=connection.id,
            external_course_id="101",
        )
        ctx.db.add(link)
        await ctx.run(lambda c: c.db.flush())
        when = datetime(2026, 2, 6, 15, tzinfo=UTC)
        ctx.db.add(
            LmsCalendarEvent(
                user_id=user.id, link_id=link.id, external_id="e1", title="Review", start_at=when
            )
        )
        await ctx.commit()

    async with system_ctx(app.state, user.id) as ctx:
        frame = await ctx.run(academics.load_frame, pid)
        start = datetime(2025, 12, 1, tzinfo=UTC)
        q = OccurrenceQuery(
            program_id=pid,
            range_start=start,
            range_end=start + timedelta(days=200),
            include_overdue=True,
        )
        names = sources.names()
        assert {"schedule.meetings", "schedule.events", "tasks.due", "lms.events"} <= set(names)
        statements: list[str] = []

        def record(*args: Any) -> None:
            statements.append(args[2])

        for name in names:
            statements.clear()
            fn = sources.get(name)
            version = sources.version_of(name)
            assert fn is not None
            assert version is not None
            event.listen(app.state.engine, "before_cursor_execute", record)
            try:
                found = await ctx.call(fn, q, frame)
            finally:
                event.remove(app.state.engine, "before_cursor_execute", record)
            assert found, f"{name} returned nothing: seed a row it shows"
            read = {t for s in statements for t in _TABLE.findall(s)}
            stamped: set[str] = set()
            for part in await ctx.run(version, q, frame):
                sql = part.compile(dialect=sqlite.dialect(), compile_kwargs={"literal_binds": True})
                stamped |= set(_STAMPED.findall(str(sql)))
            excused = {t for (source, t) in NOT_STAMPED if source == name}
            missing = read - stamped - excused
            assert not missing, f"{name} reads {sorted(missing)} without stamping them"
            # An exception the source no longer needs is removed, not left to excuse a later one.
            assert excused <= read - stamped, f"{name}: stale NOT_STAMPED {sorted(excused)}"
            # A stamp sees a table's changes through its change-count triggers (core/changes.py):
            # without them, or after a migration rebuilt the table, the count stays put.
            for table in stamped:
                triggers = (
                    await ctx.db.execute(
                        text(
                            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = :t"
                        ),
                        {"t": table},
                    )
                ).scalars()
                counted = {
                    op
                    for sql in triggers
                    for op in ("INSERT", "UPDATE", "DELETE")
                    if f"AFTER {op} ON {table}" in sql and "core_table_changes" in sql
                }
                lacking = sorted({"INSERT", "UPDATE", "DELETE"} - counted)
                assert not lacking, (
                    f"{table} has no change-count trigger for {lacking}:"
                    " add a migration that runs count_changes_sql"
                )
