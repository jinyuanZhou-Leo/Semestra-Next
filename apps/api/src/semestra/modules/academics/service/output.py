"""Programs, terms and courses as the API returns them."""

from collections.abc import Sequence
from datetime import date

from sqlalchemy import func, select

from semestra.core.context import Ctx
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsProgram,
    AcademicsTerm,
)
from semestra.modules.academics.schemas import (
    Course,
    Program,
    Term,
    TermWeek,
)
from semestra.modules.academics.service.common import (
    columns,
    course_links,
    get_program_row,
    program_terms,
    program_today,
)
from semestra.modules.academics.service.weeks import week_out, weeks_of


async def programs_out(ctx: Ctx, rows: Sequence[AcademicsProgram]) -> list[Program]:
    ids = [r.id for r in rows]
    term_counts: dict[str, int] = {}
    course_counts: dict[str, int] = {}
    if ids:
        for model, counts in ((AcademicsTerm, term_counts), (AcademicsCourse, course_counts)):
            result = await ctx.db.execute(
                select(model.program_id, func.count())
                .where(model.user_id == ctx.user_id, model.program_id.in_(ids))
                .group_by(model.program_id)
            )
            counts.update({pid: n for pid, n in result.all()})
    return [
        Program.model_validate(
            {
                **columns(r),
                "term_count": term_counts.get(r.id, 0),
                "course_count": course_counts.get(r.id, 0),
            }
        )
        for r in rows
    ]


async def program_out(ctx: Ctx, row: AcademicsProgram) -> Program:
    return (await programs_out(ctx, [row]))[0]


async def terms_out(
    ctx: Ctx, program: AcademicsProgram, rows: Sequence[AcademicsTerm]
) -> list[Term]:
    today = program_today(ctx, program)
    current = rules.current_term(await program_terms(ctx, program.id), today)
    counts: dict[str, int] = {}
    if rows:
        result = await ctx.db.execute(
            select(AcademicsCourseTerm.term_id, func.count())
            .where(
                AcademicsCourseTerm.user_id == ctx.user_id,
                AcademicsCourseTerm.term_id.in_([r.id for r in rows]),
            )
            .group_by(AcademicsCourseTerm.term_id)
        )
        counts = {tid: n for tid, n in result.all()}
    return [
        Term.model_validate(
            {
                **columns(r),
                "is_current": current is not None and current.id == r.id,
                "course_count": counts.get(r.id, 0),
                "this_week": await _this_week(ctx, r, today),
            }
        )
        for r in rows
    ]


async def _this_week(ctx: Ctx, term: AcademicsTerm, today: date) -> TermWeek | None:
    """Today's week, sent with the term so its header does not grow once a second request lands."""
    if not term.start_date <= today <= term.end_date:
        return None
    week = next((w for w in await weeks_of(ctx, term) if w.start_date <= today <= w.end_date), None)
    return week_out(week) if week else None


async def term_out(ctx: Ctx, row: AcademicsTerm) -> Term:
    program = await get_program_row(ctx, row.program_id)
    return (await terms_out(ctx, program, [row]))[0]


def _course_out(
    row: AcademicsCourse,
    program: AcademicsProgram,
    term_ids: set[str],
    order: list[str],
) -> Course:
    ordered = [t for t in order if t in term_ids]
    return Course.model_validate(
        {
            **columns(row),
            "resolved_color": rules.resolve_course_color(
                row.color, row.subject_code, program.subject_colors, row.id
            ),
            "subject_color": rules.resolve_course_color(
                None, row.subject_code, program.subject_colors, row.id
            ),
            "term_ids": ordered,
            "end_term_id": ordered[-1] if ordered else "",
        }
    )


def course_rows_out(
    program: AcademicsProgram,
    rows: Sequence[AcademicsCourse],
    links: dict[str, set[str]],
    term_order: list[str],
) -> list[Course]:
    """`courses_out` for a caller that already read the courses' term links and the Program's
    term order."""
    return [_course_out(r, program, links.get(r.id, set()), term_order) for r in rows]


async def courses_out(
    ctx: Ctx, program: AcademicsProgram, rows: Sequence[AcademicsCourse]
) -> list[Course]:
    order = [t.id for t in await program_terms(ctx, program.id)]
    links = await course_links(ctx, [r.id for r in rows])
    return course_rows_out(program, rows, links, order)


async def course_out(ctx: Ctx, row: AcademicsCourse) -> Course:
    return (await course_with_terms(ctx, row))[0]


async def course_with_terms(ctx: Ctx, row: AcademicsCourse) -> tuple[Course, list[AcademicsTerm]]:
    """A course and its own terms, in chronological order."""
    program = await get_program_row(ctx, row.program_id)
    terms = await program_terms(ctx, program.id)
    links = await course_links(ctx, [row.id])
    course = course_rows_out(program, [row], links, [t.id for t in terms])[0]
    return course, [t for t in terms if t.id in course.term_ids]
