"""grading, schedule, lms: deadlines and all-day events as local dates

An assessment's deadline was a moment (`due_at`, with `due_has_time` false for a date only,
stored as 23:59 of that day); it is now a date and an optional time in its Program's zone
(`due_date`, `due_time`), like a to-do's. An all-day event spanned the moments of its local
midnights; it now keeps its first and last day (`start_date`, `end_date`), and its moments are
null. Both are read once in each Program's zone of now, except a date-only deadline that has a
to-do: the to-do kept the day it was made with, which is the day the user saw there before a
change of the Program's zone moved the deadline's moment, so the deadline takes that day.

The import record of an assessment taken from a learning platform notes the zone its due date
was read in (`snapshot.zone`), as a to-do's does, so a later change of the Program's zone is
followed from the platform's moment.

Revision ID: 0095
Revises: 0094
Create Date: 2026-12-03 02:00:00.000000

"""

from collections.abc import Sequence
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0095"
down_revision: str | Sequence[str] | None = "0094"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = semestra.core.db.UTCDateTime(timezone=True)
END_OF_DAY = time(23, 59)

programs = sa.table(
    "academics_programs", sa.column("id", sa.String), sa.column("timezone", sa.String)
)
courses = sa.table(
    "academics_courses", sa.column("id", sa.String), sa.column("program_id", sa.String)
)
assessments = sa.table(
    "grading_assessments",
    sa.column("id", sa.String),
    sa.column("course_id", sa.String),
    sa.column("due_at", DT),
    sa.column("due_has_time", sa.Boolean),
    sa.column("due_date", sa.Date),
    sa.column("due_time", sa.Time),
)
events = sa.table(
    "schedule_events",
    sa.column("id", sa.String),
    sa.column("program_id", sa.String),
    sa.column("all_day", sa.Boolean),
    sa.column("start_at", DT),
    sa.column("end_at", DT),
    sa.column("start_date", sa.Date),
    sa.column("end_date", sa.Date),
)
tasks = sa.table(
    "tasks_items",
    sa.column("assessment_id", sa.String),
    sa.column("due_date", sa.Date),
)
links = sa.table(
    "lms_course_links", sa.column("id", sa.String), sa.column("program_id", sa.String)
)
refs = sa.table(
    "lms_imported_refs",
    sa.column("id", sa.String),
    sa.column("link_id", sa.String),
    sa.column("target_kind", sa.String),
    sa.column("snapshot", sa.JSON),
)

TIMED = (
    "all_day = 0 AND start_at IS NOT NULL AND end_at IS NOT NULL AND start_at <= end_at"
    " AND start_date IS NULL AND end_date IS NULL"
)
ALL_DAY = (
    "all_day = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL"
    " AND start_date <= end_date AND start_at IS NULL AND end_at IS NULL"
)


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _zones(conn: sa.Connection) -> dict[str, ZoneInfo]:
    return {pid: _zone(tz) for pid, tz in conn.execute(sa.select(programs.c.id, programs.c.timezone))}


def _midnight(day: date, zone: ZoneInfo) -> datetime:
    return datetime.combine(day, time(0, 0), tzinfo=zone).astimezone(UTC)


def _days_long(start_at: datetime, end_at: datetime) -> int:
    """How many days an all-day event lasts. It started at a midnight of the zone it was made in
    and ended at the midnight after its last day (an older import's at noon of that day), so its
    length is whole days, give or take an hour of daylight saving, or half a day short. Counted
    from its length, not from where its end falls in the Program's zone of now: once the zone
    has changed, those midnights are other hours, and the end would read as one more day."""
    return max(1, (end_at - start_at + timedelta(hours=13)) // timedelta(days=1))


def upgrade() -> None:
    conn = op.get_bind()
    zones = _zones(conn)

    with op.batch_alter_table("grading_assessments") as batch:
        batch.add_column(sa.Column("due_date", sa.Date(), nullable=True))
        batch.add_column(sa.Column("due_time", sa.Time(), nullable=True))
    course_zone = {
        cid: zones.get(pid, ZoneInfo("UTC"))
        for cid, pid in conn.execute(sa.select(courses.c.id, courses.c.program_id))
    }
    dated = conn.execute(
        sa.select(
            assessments.c.id, assessments.c.course_id, assessments.c.due_at, assessments.c.due_has_time
        ).where(assessments.c.due_at.is_not(None))
    ).all()
    todo_day = dict(
        conn.execute(
            sa.select(tasks.c.assessment_id, sa.func.min(tasks.c.due_date))
            .where(tasks.c.assessment_id.is_not(None), tasks.c.due_date.is_not(None))
            .group_by(tasks.c.assessment_id)
        ).all()
    )
    for aid, course_id, due_at, has_time in dated:
        local = due_at.astimezone(course_zone.get(course_id, ZoneInfo("UTC")))
        clock = local.time().replace(second=0, microsecond=0, tzinfo=None) if has_time else None
        day = local.date() if has_time else todo_day.get(aid, local.date())
        conn.execute(
            assessments.update().where(assessments.c.id == aid).values(due_date=day, due_time=clock)
        )
    with op.batch_alter_table("grading_assessments") as batch:
        batch.drop_index("ix_grading_assessments_user_due")
        batch.drop_column("due_at")
        batch.drop_column("due_has_time")
        batch.create_index("ix_grading_assessments_user_due", ["user_id", "due_date"])

    with op.batch_alter_table("schedule_events") as batch:
        batch.add_column(sa.Column("start_date", sa.Date(), nullable=True))
        batch.add_column(sa.Column("end_date", sa.Date(), nullable=True))
        batch.alter_column("start_at", existing_type=DT, nullable=True)
        batch.alter_column("end_at", existing_type=DT, nullable=True)
        batch.drop_constraint("ck_schedule_events_times", type_="check")
    all_day = conn.execute(
        sa.select(events.c.id, events.c.program_id, events.c.start_at, events.c.end_at).where(
            events.c.all_day.is_(True)
        )
    ).all()
    for eid, program_id, start_at, end_at in all_day:
        first = start_at.astimezone(zones.get(program_id, ZoneInfo("UTC"))).date()
        conn.execute(
            events.update()
            .where(events.c.id == eid)
            .values(
                start_date=first,
                end_date=first + timedelta(days=_days_long(start_at, end_at) - 1),
                start_at=None,
                end_at=None,
            )
        )
    with op.batch_alter_table("schedule_events") as batch:
        batch.create_check_constraint("ck_schedule_events_times", f"({TIMED}) OR ({ALL_DAY})")
        batch.create_index("ix_schedule_events_program_start_date", ["program_id", "start_date"])

    link_zone = {
        lid: zones[pid] for lid, pid in conn.execute(sa.select(links.c.id, links.c.program_id))
        if pid in zones
    }
    for rid, link_id, snapshot in conn.execute(
        sa.select(refs.c.id, refs.c.link_id, refs.c.snapshot).where(
            refs.c.target_kind == "assessment"
        )
    ).all():
        if (
            isinstance(snapshot, dict)
            and snapshot.get("due_at")
            and "zone" not in snapshot
            and link_id in link_zone
        ):
            conn.execute(
                refs.update()
                .where(refs.c.id == rid)
                .values(snapshot={**snapshot, "zone": link_zone[link_id].key})
            )


def downgrade() -> None:
    conn = op.get_bind()
    zones = _zones(conn)

    for rid, snapshot in conn.execute(
        sa.select(refs.c.id, refs.c.snapshot).where(refs.c.target_kind == "assessment")
    ).all():
        if isinstance(snapshot, dict) and "zone" in snapshot:
            conn.execute(
                refs.update()
                .where(refs.c.id == rid)
                .values(snapshot={k: v for k, v in snapshot.items() if k != "zone"})
            )

    with op.batch_alter_table("schedule_events") as batch:
        batch.drop_index("ix_schedule_events_program_start_date")
        batch.drop_constraint("ck_schedule_events_times", type_="check")
    for eid, program_id, first, last in conn.execute(
        sa.select(events.c.id, events.c.program_id, events.c.start_date, events.c.end_date).where(
            events.c.all_day.is_(True)
        )
    ).all():
        zone = zones.get(program_id, ZoneInfo("UTC"))
        conn.execute(
            events.update()
            .where(events.c.id == eid)
            .values(
                start_at=_midnight(first, zone),
                end_at=_midnight(last + timedelta(days=1), zone),
            )
        )
    with op.batch_alter_table("schedule_events") as batch:
        batch.drop_column("end_date")
        batch.drop_column("start_date")
        batch.alter_column("start_at", existing_type=DT, nullable=False)
        batch.alter_column("end_at", existing_type=DT, nullable=False)
        batch.create_check_constraint("ck_schedule_events_times", "start_at <= end_at")

    with op.batch_alter_table("grading_assessments") as batch:
        batch.add_column(sa.Column("due_at", DT, nullable=True))
        batch.add_column(
            sa.Column("due_has_time", sa.Boolean(), server_default=sa.false(), nullable=False)
        )
    course_zone = {
        cid: zones.get(pid, ZoneInfo("UTC"))
        for cid, pid in conn.execute(sa.select(courses.c.id, courses.c.program_id))
    }
    for aid, course_id, day, clock in conn.execute(
        sa.select(
            assessments.c.id, assessments.c.course_id, assessments.c.due_date, assessments.c.due_time
        ).where(assessments.c.due_date.is_not(None))
    ).all():
        zone = course_zone.get(course_id, ZoneInfo("UTC"))
        moment = datetime.combine(day, clock or END_OF_DAY, tzinfo=zone).astimezone(UTC)
        conn.execute(
            assessments.update()
            .where(assessments.c.id == aid)
            .values(due_at=moment, due_has_time=clock is not None)
        )
    with op.batch_alter_table("grading_assessments") as batch:
        batch.drop_index("ix_grading_assessments_user_due")
        batch.drop_column("due_time")
        batch.drop_column("due_date")
        batch.create_index("ix_grading_assessments_user_due", ["user_id", "due_at"])
