"""Loading a course's grading rows and setting them up on first use (M03)."""

from collections.abc import Sequence

from sqlalchemy import delete, func, select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import not_found
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram
from semestra.modules.grading import models
from semestra.modules.grading.schemas import (
    CourseResult,
)
from semestra.modules.grading.service.common import insert_ignore
from semestra.modules.grading.service.scales import get_scale_row


def course_and_program(ctx: SyncCtx, course_id: str) -> tuple[AcademicsCourse, AcademicsProgram]:
    course = academics.get_course_row(ctx, course_id)
    return course, academics.get_program_row(ctx, course.program_id)


def _result_out(row: models.GradingCourseResult) -> CourseResult:
    return CourseResult.model_validate(
        {
            "course_id": row.course_id,
            "basis": row.basis,
            "final_override_percentage": row.final_override_percentage,
            "pass_fail_result": row.pass_fail_result,
            "pass_threshold": row.pass_threshold,
            "target_points": row.target_points,
            "forecast_model": row.forecast_model,
            "updated_at": row.updated_at,
        }
    )


def ensure_course_setup(
    ctx: SyncCtx, course_id: str, program_id: str
) -> models.GradingCourseResult:
    """The course's result row, created together with its default categories on first use."""
    row = ctx.db.get(models.GradingCourseResult, course_id)
    if row is not None:
        if row.user_id != ctx.user_id:
            raise not_found()
        return row
    scale = get_scale_row(ctx, program_id)
    created = insert_ignore(
        ctx,
        models.GradingCourseResult,
        {
            "course_id": course_id,
            "user_id": ctx.user_id,
            "basis": "percentage",
            "forecast_model": scale.default_forecast_model,
            "created_at": ctx.now,
            "updated_at": ctx.now,
        },
    )
    if created:
        for position, template in enumerate(scale.default_categories):
            ctx.db.add(
                models.GradingCategory(
                    id=new_id(),
                    user_id=ctx.user_id,
                    course_id=course_id,
                    key=template["key"],
                    name=template["name"],
                    color=template["color"],
                    position=position,
                    archived=False,
                )
            )
        ctx.db.flush()
    row = ctx.db.get(models.GradingCourseResult, course_id)
    assert row is not None
    return row


def course_usage(ctx: SyncCtx, course_ids: list[str]) -> dict[str, int]:
    """What `delete_course_data` deletes that a person counts: the courses' assessments."""
    count = ctx.db.scalar(
        select(func.count())
        .select_from(models.GradingAssessment)
        .where(
            models.GradingAssessment.user_id == ctx.user_id,
            models.GradingAssessment.course_id.in_(course_ids),
        )
    )
    return {"assessments": count or 0}


def delete_course_data(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    for model in (models.GradingAssessment, models.GradingCategory, models.GradingCourseResult):
        ctx.db.execute(
            delete(model).where(model.user_id == ctx.user_id, model.course_id.in_(course_ids))
        )


def delete_program_data(ctx: SyncCtx, program_id: str) -> None:
    ctx.db.execute(
        delete(models.GradingScale).where(
            models.GradingScale.user_id == ctx.user_id,
            models.GradingScale.program_id == program_id,
        )
    )
