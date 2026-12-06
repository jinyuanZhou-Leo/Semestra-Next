"""A course's grading categories (M03)."""

from collections.abc import Sequence

from sqlalchemy import select, update

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.grading import models
from semestra.modules.grading.schemas import (
    AssessmentCategory,
    CategoryCreateInput,
    CategoryUpdateInput,
)
from semestra.modules.grading.service.common import reject_nulls
from semestra.modules.grading.service.courses import course_and_program, ensure_course_setup
from semestra.modules.grading.service.scales import get_scale_row


def category_out(row: models.GradingCategory) -> AssessmentCategory:
    return AssessmentCategory.model_validate(
        {c.key: getattr(row, c.key) for c in row.__table__.columns}
    )


def category_rows(ctx: SyncCtx, course_id: str) -> list[models.GradingCategory]:
    return list(
        (
            ctx.db.scalars(
                select(models.GradingCategory)
                .where(
                    models.GradingCategory.user_id == ctx.user_id,
                    models.GradingCategory.course_id == course_id,
                )
                .order_by(models.GradingCategory.position, models.GradingCategory.name)
            )
        ).all()
    )


def course_categories(
    ctx: SyncCtx, program_id: str, course_id: str | None = None
) -> list[tuple[str, str]]:
    """A course's categories in use as `(key, name)`; archived ones are left out (hidden from
    pickers). A course the gradebook has not set up yet, or one still to be created
    (`course_id` None), has the Program's defaults; nothing is written."""
    if course_id is not None:
        result = ctx.db.get(models.GradingCourseResult, course_id)
        if result is not None and result.user_id == ctx.user_id:
            rows = category_rows(ctx, course_id)
            return [(r.key, r.name) for r in rows if not r.archived]
    scale = get_scale_row(ctx, program_id)
    return [(t["key"], t["name"]) for t in scale.default_categories]


def get_category(ctx: SyncCtx, category_id: str) -> models.GradingCategory:
    row = ctx.db.get(models.GradingCategory, category_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("category", category_id)
    return row


def _slug(name: str) -> str:
    slug = "".join(ch if ch.isascii() and ch.isalnum() else "-" for ch in name.casefold())
    slug = "-".join(part for part in slug.split("-") if part)[:28]
    return slug or "category"


def create_category(ctx: SyncCtx, inp: CategoryCreateInput) -> AssessmentCategory:
    course, program = course_and_program(ctx, inp.course_id)
    ensure_course_setup(ctx, course.id, program.id)
    rows = category_rows(ctx, course.id)
    taken = {r.key for r in rows}
    if inp.key is not None:
        if inp.key in taken:
            raise AppError("grading.category_key_conflict", 409, key=inp.key)
        key = inp.key
    else:
        base = _slug(inp.name)
        key, n = base, 2
        while key in taken:
            key, n = f"{base}-{n}", n + 1
    row = models.GradingCategory(
        id=new_id(),
        user_id=ctx.user_id,
        course_id=course.id,
        key=key,
        name=inp.name.strip(),
        color=inp.color,
        position=(max((r.position for r in rows), default=-1)) + 1,
        archived=False,
    )
    ctx.db.add(row)
    ctx.db.flush()
    announce_course(ctx, course.id)
    return category_out(row)


def update_category(ctx: SyncCtx, inp: CategoryUpdateInput) -> AssessmentCategory:
    row = get_category(ctx, inp.category_id)
    reject_nulls(inp, inp.model_fields_set - {"category_id"})
    if inp.name is not None:
        row.name = inp.name.strip()
    if inp.color is not None:
        row.color = inp.color
    if inp.archived is not None:
        row.archived = inp.archived
    ctx.db.flush()
    announce_course(ctx, row.course_id)
    return category_out(row)


def delete_category(ctx: SyncCtx, category_id: str) -> None:
    row = get_category(ctx, category_id)
    course_id = row.course_id
    # Its assessments stay, uncategorised (also enforced by the foreign key's SET NULL).
    ctx.db.execute(
        update(models.GradingAssessment)
        .where(models.GradingAssessment.category_id == row.id)
        .values(category_id=None)
    )
    ctx.db.delete(row)
    ctx.db.flush()
    announce_course(ctx, course_id)


def reorder_categories(
    ctx: SyncCtx, course_id: str, category_ids: Sequence[str]
) -> list[AssessmentCategory]:
    course, program = course_and_program(ctx, course_id)
    ensure_course_setup(ctx, course.id, program.id)
    rows = category_rows(ctx, course.id)
    by_id = {r.id: r for r in rows}
    if any(i not in by_id for i in category_ids):
        raise not_found()
    ordered = [by_id[i] for i in dict.fromkeys(category_ids)]
    ordered += [r for r in rows if r.id not in {o.id for o in ordered}]
    for position, row in enumerate(ordered):
        row.position = position
    ctx.db.flush()
    announce_course(ctx, course.id)
    return [category_out(r) for r in ordered]


def announce_course(ctx: SyncCtx, course_id: str) -> None:
    course = academics.get_course_row(ctx, course_id)
    events.publish(
        ctx,
        "grading.course_result.updated",
        {"course_id": course_id, "program_id": course.program_id},
    )
