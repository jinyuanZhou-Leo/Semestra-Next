"""agent: routines that run when something happens, and presets

A routine runs at set times (`schedule`) or when something happens (`event`), exactly one of
the two. Its runs can gather what happened (`trigger`) before they start. Reading new
announcements for changed dates becomes a preset routine (M12 自动任务): the LMS account setting
`read_announcements` and the announcements' `changes_state`/`changes_error` go. Each Program
bound to a learning platform of a user who had the setting on (the default) gets that routine,
turned on, so nothing changes without the user seeing it; announcements whose reading had failed
become a failed run of it, which the user can run again.

Revision ID: 0088
Revises: 0087
Create Date: 2026-11-30 20:00:00.000000

"""

import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0088"
down_revision: str | Sequence[str] | None = "0087"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The preset's texts as of this migration (`agent/preset_texts`), in the user's language, with
# the skill its prompt starts with (`use-lms`, titled as in its SKILL.md).
TEXTS = {
    "en": (
        "Date changes in announcements",
        "Use the LMS",
        "Read these new announcements and find what they change about deadlines, classes and "
        "exams. Prepare those changes for me to review and give me the link to review them. If "
        "nothing changes, there is nothing to tell me.",
    ),
    "zh-CN": (
        "公告中的日期变化",
        "使用 LMS",
        "读这些新公告，找出其中改动的截止时间、上课和考试安排，整理好交给我核对，并给出核对的"  # noqa: RUF001
        "链接。没有变化就不用告诉我。",
    ),
}

DT = semestra.core.db.UTCDateTime(timezone=True)
JSON = sa.JSON(none_as_null=True)

routines = sa.table(
    "agent_routines",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("program_id", sa.String),
    sa.column("title", sa.String),
    sa.column("prompt", sa.String),
    sa.column("references", sa.JSON),
    sa.column("schedule", JSON),
    sa.column("event", JSON),
    sa.column("preset", sa.String),
    sa.column("enabled", sa.Boolean),
    sa.column("next_run_at", DT),
    sa.column("armed_at", DT),
    sa.column("created_at", DT),
    sa.column("updated_at", DT),
)
runs = sa.table(
    "agent_routine_runs",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("routine_id", sa.String),
    sa.column("scheduled_for", DT),
    sa.column("manual", sa.Boolean),
    sa.column("status", sa.String),
    sa.column("reason", sa.String),
    sa.column("trigger", JSON),
    sa.column("seen_at", DT),
    sa.column("created_at", DT),
)


def _new_id() -> str:
    return str(uuid.uuid7())


def _data(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        value = json.loads(value)
    return value if isinstance(value, dict) else {}


def upgrade() -> None:
    with op.batch_alter_table("agent_routines") as batch:
        batch.alter_column("schedule", existing_type=sa.JSON(), nullable=True)
        batch.add_column(sa.Column("event", sa.JSON(), nullable=True))
        batch.add_column(sa.Column("preset", sa.String(), nullable=True))
        batch.add_column(sa.Column("armed_at", DT, nullable=True))
        batch.create_check_constraint(
            "ck_agent_routines_one_trigger", "(schedule IS NULL) <> (event IS NULL)"
        )
    with op.batch_alter_table("agent_routine_runs") as batch:
        batch.add_column(sa.Column("trigger", sa.JSON(), nullable=True))
    op.create_index(
        "ux_agent_routine_runs_queued",
        "agent_routine_runs",
        ["routine_id"],
        unique=True,
        sqlite_where=sa.text("status = 'queued'"),
    )
    _announcement_routines()
    with op.batch_alter_table("lms_announcements") as batch:
        batch.drop_column("changes_error")
        batch.drop_column("changes_state")


def _announcement_routines() -> None:
    conn = op.get_bind()
    now = datetime.now(UTC)
    off: set[str] = set()
    settings = conn.execute(
        sa.text(
            "SELECT id, user_id, data FROM settings_values "
            "WHERE namespace = 'lms' AND scope_type = 'account'"
        )
    ).all()
    for row_id, user_id, raw in settings:
        data = _data(raw)
        if "read_announcements" not in data:
            continue
        if data.pop("read_announcements") is False:
            off.add(user_id)
        conn.execute(
            sa.text("UPDATE settings_values SET data = :data WHERE id = :id"),
            {"data": json.dumps(data), "id": row_id},
        )
    locales = dict(conn.execute(sa.text("SELECT id, locale FROM auth_users")).all())
    bindings = conn.execute(sa.text("SELECT user_id, program_id FROM lms_program_bindings")).all()
    by_program: dict[str, str] = {}
    for user_id, program_id in bindings:
        if user_id in off:
            continue
        locale = "zh-CN" if str(locales.get(user_id) or "").startswith("zh") else "en"
        title, skill, prompt = TEXTS[locale]
        routine_id = _new_id()
        by_program[program_id] = routine_id
        conn.execute(
            routines.insert().values(
                id=routine_id,
                user_id=user_id,
                program_id=program_id,
                title=title,
                prompt=f"/{skill} {prompt}",
                references=[{"kind": "skill", "id": "use-lms", "label": skill}],
                schedule=None,
                event={"kind": "announcement", "course_ids": None, "inbox": False, "lead": None},
                preset="announcement_changes",
                enabled=True,
                next_run_at=None,
                armed_at=now,
                created_at=now,
                updated_at=now,
            )
        )
    # Announcements whose reading failed (or was being read again) and that the user did not
    # ignore: a failed run of the Program's new routine, to run again from its history.
    failed = conn.execute(
        sa.text(
            "SELECT a.user_id, a.external_id, a.title, a.changes_error, l.program_id, "
            "c.id, c.alias, c.code, c.title "
            "FROM lms_announcements a "
            "JOIN lms_course_links l ON l.id = a.link_id "
            "JOIN academics_courses c ON c.id = l.course_id "
            "WHERE a.changes_state IN ('failed', 'reading') "
            "ORDER BY a.posted_at"
        )
    ).all()
    found: dict[str, tuple[str, list[dict[str, Any]], str]] = {}
    for user_id, ext, title, error, program_id, course_id, alias, code, course_title in failed:
        routine_id = by_program.get(program_id)
        if routine_id is None:
            continue
        post = quote(f"{course_id}:{ext}", safe="")
        item = {
            "event": "announcement",
            "course_id": course_id,
            "course": alias or code or course_title,
            "ref": f"announcement:{ext}",
            "title": title,
            "url": f"/p/{program_id}/c/{course_id}/announcements?post={post}",
            "at": now.isoformat(),
        }
        _, items, _ = found.setdefault(routine_id, (user_id, [], error or "common.internal"))
        if len(items) < 20:
            items.append(item)
    for routine_id, (user_id, items, error) in found.items():
        conn.execute(
            runs.insert().values(
                id=_new_id(),
                user_id=user_id,
                routine_id=routine_id,
                scheduled_for=now,
                manual=False,
                status="failed",
                reason=error,
                trigger=items,
                seen_at=None,
                created_at=now,
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("lms_announcements") as batch:
        batch.add_column(sa.Column("changes_state", sa.String(), nullable=True))
        batch.add_column(sa.Column("changes_error", sa.String(), nullable=True))
    conn = op.get_bind()
    conn.execute(sa.text("DELETE FROM agent_routines WHERE event IS NOT NULL"))
    op.drop_index("ux_agent_routine_runs_queued", table_name="agent_routine_runs")
    with op.batch_alter_table("agent_routine_runs") as batch:
        batch.drop_column("trigger")
    with op.batch_alter_table("agent_routines") as batch:
        batch.drop_constraint("ck_agent_routines_one_trigger", type_="check")
        batch.drop_column("armed_at")
        batch.drop_column("preset")
        batch.drop_column("event")
        batch.alter_column("schedule", existing_type=sa.JSON(), nullable=False)
