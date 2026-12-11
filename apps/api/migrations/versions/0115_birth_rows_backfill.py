"""grading, schedule: every Program has its scale and built-in class types, every course its
grading row and categories

These rows used to be written by subscribers that ran after the Program or course was committed,
in a transaction of their own; when one failed, or the server stopped before it ran, the row was
missing. A Program then had no class types (adding a lecture was refused) and got the default
scale the first time grades were read; a course got its grading row and categories then. They
are now written in the creating transaction, and reading never writes, so the rows that are
missing are written here, as they would have been: the default scale (the preset picked at the
time is not known any more), the built-in types a Program lacks after its own, and a course's
row and categories from its Program's scale.

Revision ID: 0115
Revises: 0114
Create Date: 2026-12-11 17:00:00.000000

"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

import sqlalchemy as sa
from alembic import op

import semestra.core.db

# revision identifiers, used by Alembic.
revision: str = "0115"
down_revision: str | Sequence[str] | None = "0114"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = semestra.core.db.UTCDateTime(timezone=True)

# The default preset (uoft_4_0) and the built-in categories and types, as they are today.
_BANDS = [
    {"min": lo, "max": hi, "points": pts, "letter": letter}
    for lo, hi, pts, letter in (
        (90, 100, 4.0, "A+"),
        (85, 89, 4.0, "A"),
        (80, 84, 3.7, "A-"),
        (77, 79, 3.3, "B+"),
        (73, 76, 3.0, "B"),
        (70, 72, 2.7, "B-"),
        (67, 69, 2.3, "C+"),
        (63, 66, 2.0, "C"),
        (60, 62, 1.7, "C-"),
        (57, 59, 1.3, "D+"),
        (53, 56, 1.0, "D"),
        (50, 52, 0.7, "D-"),
        (0, 49, 0.0, "F"),
    )
]
_CATEGORIES = [
    {"key": "quiz", "name": "Quiz", "color": "subject-8"},
    {"key": "exam", "name": "Exam", "color": "subject-3"},
    {"key": "assignment", "name": "Assignment", "color": "subject-5"},
    {"key": "project", "name": "Project", "color": "subject-9"},
    {"key": "lab", "name": "Lab", "color": "subject-7"},
    {"key": "presentation", "name": "Presentation", "color": "subject-11"},
    {"key": "participation", "name": "Participation", "color": "subject-12"},
]
_TYPES = (
    ("LEC", "Lecture", "presentation"),
    ("PRA", "Practical", "flask-conical"),
    ("TUT", "Tutorial", "users"),
    ("OH", "Office hours", "door-open"),
)

programs = sa.table(
    "academics_programs", sa.column("id", sa.String), sa.column("user_id", sa.String)
)
courses = sa.table(
    "academics_courses",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("program_id", sa.String),
)
scales = sa.table(
    "grading_scales",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("program_id", sa.String),
    sa.column("bands", sa.JSON),
    sa.column("max_points", sa.Float),
    sa.column("year_course_attribution", sa.String),
    sa.column("default_forecast_model", sa.String),
    sa.column("default_categories", sa.JSON),
    sa.column("hide_grades", sa.Boolean),
    sa.column("round_before_lookup", sa.Boolean),
    sa.column("created_at", DT),
    sa.column("updated_at", DT),
)
results = sa.table(
    "grading_course_results",
    sa.column("course_id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("basis", sa.String),
    sa.column("forecast_model", sa.String),
    sa.column("created_at", DT),
    sa.column("updated_at", DT),
)
categories = sa.table(
    "grading_categories",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("course_id", sa.String),
    sa.column("key", sa.String),
    sa.column("name", sa.String),
    sa.column("color", sa.String),
    sa.column("position", sa.Integer),
    sa.column("archived", sa.Boolean),
)
types = sa.table(
    "schedule_event_types",
    sa.column("id", sa.String),
    sa.column("user_id", sa.String),
    sa.column("program_id", sa.String),
    sa.column("code", sa.String),
    sa.column("name", sa.String),
    sa.column("color", sa.String),
    sa.column("icon", sa.String),
    sa.column("builtin", sa.Boolean),
    sa.column("position", sa.Integer),
    sa.column("updated_at", DT),
)


def upgrade() -> None:
    conn = op.get_bind()
    now = datetime.now(UTC)
    owners: dict[str, str] = {
        program_id: user_id
        for program_id, user_id in conn.execute(sa.select(programs.c.id, programs.c.user_id))
    }

    has_scale = set(conn.execute(sa.select(scales.c.program_id)).scalars().all())
    missing_scales = [
        {
            "id": str(uuid.uuid7()),
            "user_id": user_id,
            "program_id": program_id,
            "bands": _BANDS,
            "max_points": 4.0,
            "year_course_attribution": "end_term",
            "default_forecast_model": "auto",
            "default_categories": _CATEGORIES,
            "hide_grades": False,
            "round_before_lookup": True,
            "created_at": now,
            "updated_at": now,
        }
        for program_id, user_id in owners.items()
        if program_id not in has_scale
    ]
    if missing_scales:
        conn.execute(scales.insert(), missing_scales)

    codes: dict[str, set[str]] = {}
    last: dict[str, int] = {}
    for program_id, code, position in conn.execute(
        sa.select(types.c.program_id, types.c.code, types.c.position)
    ):
        codes.setdefault(program_id, set()).add(code)
        last[program_id] = max(last.get(program_id, -1), position)
    missing_types: list[dict[str, Any]] = []
    for program_id, user_id in owners.items():
        for code, name, icon in _TYPES:
            if code in codes.get(program_id, set()):
                continue
            last[program_id] = last.get(program_id, -1) + 1
            missing_types.append(
                {
                    "id": str(uuid.uuid7()),
                    "user_id": user_id,
                    "program_id": program_id,
                    "code": code,
                    "name": name,
                    "color": None,
                    "icon": icon,
                    "builtin": True,
                    "position": last[program_id],
                    "updated_at": now,
                }
            )
    if missing_types:
        conn.execute(types.insert(), missing_types)

    defaults = {
        program_id: (model, templates)
        for program_id, model, templates in conn.execute(
            sa.select(scales.c.program_id, scales.c.default_forecast_model, scales.c.default_categories)
        )
    }
    has_result = set(conn.execute(sa.select(results.c.course_id)).scalars().all())
    missing_results: list[dict[str, Any]] = []
    missing_categories: list[dict[str, Any]] = []
    for course_id, user_id, program_id in conn.execute(
        sa.select(courses.c.id, courses.c.user_id, courses.c.program_id)
    ):
        if course_id in has_result or program_id not in defaults:
            continue
        model, templates = defaults[program_id]
        missing_results.append(
            {
                "course_id": course_id,
                "user_id": user_id,
                "basis": "percentage",
                "forecast_model": model,
                "created_at": now,
                "updated_at": now,
            }
        )
        # A course without its row never had its categories written either; one the user made
        # since (with a key of a template) is kept, and that template left out.
        taken = set(
            conn.execute(
                sa.select(categories.c.key).where(categories.c.course_id == course_id)
            ).scalars()
        )
        missing_categories += [
            {
                "id": str(uuid.uuid7()),
                "user_id": user_id,
                "course_id": course_id,
                "key": template["key"],
                "name": template["name"],
                "color": template["color"],
                "position": position,
                "archived": False,
            }
            for position, template in enumerate(templates or [])
            if template["key"] not in taken
        ]
    if missing_results:
        conn.execute(results.insert(), missing_results)
    if missing_categories:
        conn.execute(categories.insert(), missing_categories)


def downgrade() -> None:
    # The rows written are indistinguishable from the others, and harmless to keep.
    pass
