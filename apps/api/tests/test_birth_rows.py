"""What a Program or a course cannot do without is written in the transaction that creates it
(M02 §2, M03 §4, M04 §4), and reading never writes it later.

These rows used to be written by subscribers that ran after the commit: when one failed, or the
server stopped first, a Program had no class types (adding a lecture was refused with 422) and
got the default scale instead of the preset picked in its set-up the first time grades were read.
"""

import json
import sqlite3
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select

from semestra.core.capability import registry
from semestra.core.context import system_ctx
from semestra.modules.grading.models import GradingCategory, GradingCourseResult, GradingScale
from semestra.modules.grading.portability import _0115 as grading_0115  # pyright: ignore[reportPrivateUsage]
from semestra.modules.portability.registry import OlderArchive
from semestra.modules.schedule.models import ScheduleEventType
from semestra.modules.schedule.portability import _0115 as schedule_0115  # pyright: ignore[reportPrivateUsage]
from semestra.testing import API_DIR, MakeUser, direct_session


async def test_a_new_program_and_course_have_their_rows_when_the_creation_commits(
    app: FastAPI, client: AsyncClient, make_user: MakeUser
):
    user = await make_user()
    # Committed without running what waits for the commit, as when the server stops right then.
    async with system_ctx(app.state, user.id) as ctx:
        ctx.actor = "user"
        program: Any = await registry.invoke(
            ctx,
            "academics.program.create",
            {"name": "BSc", "timezone": "UTC", "setup": {"grading_scale_preset": "au_7"}},
            "http",
        )
        term: Any = await registry.invoke(
            ctx,
            "academics.term.create",
            {
                "program_id": program.id,
                "name": "Fall",
                "start_date": "2026-09-07",
                "end_date": "2026-12-18",
            },
            "http",
        )
        course: Any = await registry.invoke(
            ctx,
            "academics.course.create",
            {"program_id": program.id, "title": "Calculus", "term_ids": [term.term.id]},
            "http",
        )
        await ctx.commit()
        ctx.after_commit.clear()

    with direct_session(app) as db:
        scale = db.scalars(select(GradingScale).where(GradingScale.program_id == program.id)).one()
        types = db.scalars(
            select(ScheduleEventType.code).where(ScheduleEventType.program_id == program.id)
        ).all()
        result = db.get(GradingCourseResult, course.id)
        categories = db.scalars(
            select(GradingCategory.key).where(GradingCategory.course_id == course.id)
        ).all()
    assert scale.max_points == 7.0  # the preset picked, not the default
    assert sorted(types) == ["LEC", "OH", "PRA", "TUT"]
    assert result is not None
    assert "exam" in categories


def _upgrade(path: Path, revision: str) -> None:
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, revision)


def test_migration_0115_writes_the_rows_that_were_lost(tmp_path: Path):
    path = tmp_path / "m.db"
    _upgrade(path, "0114")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    db.executemany(
        "INSERT INTO academics_programs (id, name, timezone, default_course_credits, "
        "subject_colors, sort_order, user_id, created_at, updated_at) VALUES "
        "(?, 'P', 'UTC', 0.5, '{}', 0, 'u', '2026-01-01', '2026-01-01')",
        [("lost",), ("whole",)],
    )
    db.executemany(
        "INSERT INTO academics_courses (id, program_id, title, subject_code, credits, "
        "include_in_gpa, instructors, planned_terms, sort_order, user_id, created_at, updated_at) "
        "VALUES (?, ?, 'C', 'MAT', 0.5, 1, '[]', 1, 0, 'u', '2026-01-01', '2026-01-01')",
        [("bare", "lost"), ("kept", "whole")],
    )
    # "whole" has its scale (a 7-point one), its types and its course's row.
    db.execute(
        "INSERT INTO grading_scales (id, program_id, bands, max_points, year_course_attribution, "
        "default_forecast_model, default_categories, hide_grades, round_before_lookup, user_id, "
        "created_at, updated_at) VALUES ('s', 'whole', '[]', 7.0, 'end_term', 'linear', ?, 0, 1, "
        "'u', '2026-01-01', '2026-01-01')",
        (json.dumps([{"key": "exam", "name": "Exam", "color": "subject-3"}]),),
    )
    db.executemany(
        "INSERT INTO schedule_event_types (id, program_id, code, name, builtin, position, "
        "user_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'u', '2026-01-01')",
        [
            ("t1", "whole", "LEC", "Lecture", 1, 0),
            ("t2", "whole", "PRA", "Practical", 1, 1),
            ("t3", "whole", "TUT", "Tutorial", 1, 2),
            ("t4", "whole", "OH", "Office hours", 1, 3),
            # "lost" had only the type migration 0081 gave it, and one of the user's.
            ("t5", "lost", "OH", "Office hours", 1, 0),
            ("t6", "lost", "SEM", "Seminar", 0, 1),
        ],
    )
    db.execute(
        "INSERT INTO grading_course_results (course_id, basis, forecast_model, user_id, "
        "created_at, updated_at) VALUES ('kept', 'pass_fail', 'linear', 'u', '2026-01-01', "
        "'2026-01-01')"
    )
    # A category the user made on the course without its row: kept, not written twice.
    db.execute(
        "INSERT INTO grading_categories (id, course_id, key, name, color, position, archived, "
        "user_id) VALUES ('mine', 'bare', 'quiz', 'Quizzes', 'subject-1', 0, 0, 'u')"
    )
    db.commit()
    db.close()

    _upgrade(path, "0115")

    db = sqlite3.connect(path)
    scales = dict(db.execute("SELECT program_id, max_points FROM grading_scales").fetchall())
    assert scales == {"lost": 4.0, "whole": 7.0}
    types = db.execute(
        "SELECT program_id, code, position, builtin FROM schedule_event_types "
        "ORDER BY program_id, position"
    ).fetchall()
    assert [t for t in types if t[0] == "lost"] == [
        ("lost", "OH", 0, 1),
        ("lost", "SEM", 1, 0),
        ("lost", "LEC", 2, 1),
        ("lost", "PRA", 3, 1),
        ("lost", "TUT", 4, 1),
    ]
    assert len([t for t in types if t[0] == "whole"]) == 4
    results = dict(db.execute("SELECT course_id, basis FROM grading_course_results").fetchall())
    assert results == {"bare": "percentage", "kept": "pass_fail"}
    bare = db.execute(
        "SELECT key, name FROM grading_categories WHERE course_id = 'bare' ORDER BY key"
    ).fetchall()
    keys = [k for k, _ in bare]
    assert keys.count("quiz") == 1
    assert ("quiz", "Quizzes") in bare
    assert {"exam", "assignment", "participation"} <= set(keys)
    assert (
        db.execute("SELECT count(*) FROM grading_categories WHERE course_id = 'kept'").fetchone()[0]
        == 0
    )


class _Archive:
    def __init__(self, payloads: dict[str, Any]) -> None:
        self.payloads = payloads

    def payload(self, module: str) -> Any:
        return self.payloads.get(module)


def test_older_backups_get_the_rows_as_the_migration_gives_them():
    academics = {
        "programs": [{"id": "lost"}, {"id": "whole"}],
        "courses": [{"id": "bare", "program_id": "lost"}, {"id": "kept", "program_id": "whole"}],
    }
    archive: OlderArchive = _Archive({"academics": academics})  # pyright: ignore[reportAssignmentType]
    grading = grading_0115(
        {
            "scales": [
                {
                    "id": "s",
                    "program_id": "whole",
                    "max_points": 7.0,
                    "default_forecast_model": "linear",
                    "default_categories": [{"key": "exam", "name": "Exam", "color": "subject-3"}],
                }
            ],
            "course_results": [{"course_id": "kept", "basis": "pass_fail"}],
            "categories": [],
        },
        archive,
    )
    assert {s["program_id"]: s["max_points"] for s in grading["scales"]} == {
        "lost": 4.0,
        "whole": 7.0,
    }
    assert {r["course_id"] for r in grading["course_results"]} == {"bare", "kept"}
    assert {c["course_id"] for c in grading["categories"]} == {"bare"}

    schedule = schedule_0115(
        {"event_types": [{"id": "t", "program_id": "lost", "code": "OH", "position": 0}]},
        archive,
    )
    codes = {(t["program_id"], t["code"]) for t in schedule["event_types"]}
    assert len(codes) == 8
