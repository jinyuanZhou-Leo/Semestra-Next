"""A Program's academic skeleton, read once and passed down (backend perf plan §3.2).

The calendar, the grade summaries and the today page ask for the same Program, terms, courses
and week start many times while answering one request. They load a `ProgramFrame` once where the
request starts and hand it to whatever needs those, instead of each part reading them again. It
is a snapshot for read-only work: whatever the request writes afterwards is not in it.
"""

from dataclasses import dataclass, field
from datetime import date
from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.modules.academics import rules
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram, AcademicsTerm
from semestra.modules.academics.schemas import Course
from semestra.modules.academics.service.common import (
    course_links,
    get_program_row,
    program_terms,
    program_today,
)
from semestra.modules.academics.service.courses import default_order
from semestra.modules.academics.service.output import course_rows_out
from semestra.modules.academics.service.weeks import term_breaks, week_start


@dataclass(frozen=True)
class ProgramFrame:
    program: AcademicsProgram
    terms: list[AcademicsTerm]  # in chronological order
    courses: list[Course]  # every course of the Program, in the default order
    week_start: rules.WeekStart
    _courses: dict[str, Course] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "_courses", {c.id: c for c in self.courses})

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.program.timezone)

    def today(self, ctx: Ctx) -> date:
        return program_today(ctx, self.program)

    def course(self, course_id: str) -> Course | None:
        return self._courses.get(course_id)

    def term(self, term_id: str) -> AcademicsTerm | None:
        return next((t for t in self.terms if t.id == term_id), None)

    def courses_in(self, term_id: str) -> list[Course]:
        """The term's courses in the default order."""
        return [c for c in self.courses if term_id in c.term_ids]

    def weeks(self, term: AcademicsTerm) -> list[rules.Week]:
        breaks = term_breaks(term)
        return rules.term_weeks(
            term.start_date, term.end_date, breaks, term.count_break_weeks, self.week_start
        )

    def week_of(self, term: AcademicsTerm, day: date) -> int | rules.BreakSpan | None:
        """Week number of `day` in the term; None outside the term's own dates."""
        if not term.start_date <= day <= term.end_date:
            return None
        return rules.term_week_of(self.weeks(term), day)


async def load_frame(ctx: Ctx, program_id: str) -> ProgramFrame:
    """The ctx user's Program with its terms, courses and the week start (raises `not_found` for
    a Program that is not theirs)."""
    program = await get_program_row(ctx, program_id)
    terms = await program_terms(ctx, program.id)
    rows = default_order(
        (
            await ctx.db.scalars(
                select(AcademicsCourse).where(
                    AcademicsCourse.user_id == ctx.user_id,
                    AcademicsCourse.program_id == program.id,
                )
            )
        ).all()
    )
    links = await course_links(ctx, [r.id for r in rows])
    return ProgramFrame(
        program=program,
        terms=terms,
        courses=course_rows_out(program, rows, links, [t.id for t in terms]),
        week_start=await week_start(ctx),
    )
