"""Programs: create, update, subject colors, delete (M02 §2)."""

from sqlalchemy import delete, func, select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsProgram,
    AcademicsTerm,
)
from semestra.modules.academics.schemas import (
    ColorRef,
    Program,
    ProgramCreateInput,
    ProgramUpdateInput,
)
from semestra.modules.academics.service.common import (
    announce_courses_deleting,
    apply_fields,
    get_program_row,
    program_rows,
    program_terms,
)
from semestra.modules.academics.service.output import program_out, programs_out


def list_programs(ctx: SyncCtx) -> list[Program]:
    return programs_out(ctx, program_rows(ctx))


def create_program(ctx: SyncCtx, inp: ProgramCreateInput) -> Program:
    last = ctx.db.scalar(
        select(func.max(AcademicsProgram.sort_order)).where(AcademicsProgram.user_id == ctx.user_id)
    )
    row = AcademicsProgram(
        id=new_id(),
        user_id=ctx.user_id,
        name=inp.name,
        institution=inp.institution,
        timezone=inp.timezone,
        default_course_credits=inp.default_course_credits,
        credit_requirement=inp.credit_requirement,
        subject_colors={},
        sort_order=(last + 1) if last is not None else 0,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    ctx.db.flush()
    data = {"program_id": row.id, "setup": inp.setup}
    # In the transaction: what a Program cannot do without (its grading scale, with the preset
    # chosen here; its class types) is written with it, or the Program is not created.
    events.publish_in_transaction(ctx, "academics.program.created", data)
    events.publish(ctx, "academics.program.created", data)
    return program_out(ctx, row)


_NULLABLE_PROGRAM = {"institution", "credit_requirement"}


def update_program(ctx: SyncCtx, inp: ProgramUpdateInput) -> Program:
    row = get_program_row(ctx, inp.program_id)
    changed = apply_fields(row, inp, _NULLABLE_PROGRAM, exclude={"program_id"})
    if changed:
        row.updated_at = ctx.now
        ctx.db.flush()
        data = {"program_id": row.id, "fields": changed}
        # In the transaction too: what follows the Program's zone (LMS deadlines, M09 §4.1)
        # moves with it.
        events.publish_in_transaction(ctx, "academics.program.updated", data)
        events.publish(ctx, "academics.program.updated", data)
    return program_out(ctx, row)


def set_subject_color(ctx: SyncCtx, program_id: str, subject: str, color: ColorRef) -> Program:
    row = get_program_row(ctx, program_id)
    subject = subject.strip().upper()
    row.subject_colors = {**row.subject_colors, subject: color.model_dump(mode="json")}
    row.updated_at = ctx.now
    ctx.db.flush()
    events.publish(
        ctx, "academics.program.updated", {"program_id": row.id, "fields": ["subject_colors"]}
    )
    return program_out(ctx, row)


def ensure_subject_color(program: AcademicsProgram, subject: str) -> None:
    """A subject seen for the first time gets the least used palette slot; existing subjects
    keep their color whatever happens to their courses (M02 §2)."""
    if subject and subject not in program.subject_colors:
        slot = rules.next_palette_slot(program.subject_colors)
        program.subject_colors = {**program.subject_colors, subject: {"palette": slot}}


def delete_program(ctx: SyncCtx, program_id: str) -> None:
    """Deletes the Program with every term and course. Other modules clean up in the same
    transaction (`*.deleting`); every deleted term, and the courses together, are announced after
    commit (`*.deleted`), so scoped data such as settings goes too (M11 §9). A user always keeps one
    Program (M02 §2): the last one goes only with the account."""
    row = get_program_row(ctx, program_id)
    terms = program_terms(ctx, program_id)
    courses = (
        ctx.db.scalars(
            select(AcademicsCourse.id).where(
                AcademicsCourse.user_id == ctx.user_id, AcademicsCourse.program_id == program_id
            )
        )
    ).all()
    announce_courses_deleting(ctx, program_id, courses)
    if terms:
        data = {"term_ids": [t.id for t in terms], "program_id": program_id}
        events.publish_in_transaction(ctx, "academics.term.deleting", data)
        events.publish(ctx, "academics.term.deleted", data)
    data = {"program_id": program_id}
    events.publish_in_transaction(ctx, "academics.program.deleting", data)
    # Rows go by ON DELETE CASCADE; delete them explicitly anyway so the ORM session agrees.
    ctx.db.execute(delete(AcademicsCourse).where(AcademicsCourse.program_id == program_id))
    ctx.db.execute(delete(AcademicsTerm).where(AcademicsTerm.program_id == program_id))
    ctx.db.delete(row)
    ctx.db.flush()
    # Counted after the delete, while this transaction holds the write lock: two deletions at
    # once (two tabs, Sem and the page) cannot both see another Program left.
    remaining = ctx.db.scalar(
        select(func.count())
        .select_from(AcademicsProgram)
        .where(AcademicsProgram.user_id == ctx.user_id)
    )
    if not remaining:
        raise AppError("academics.program_last", 409)
    events.publish(ctx, "academics.program.deleted", data)
