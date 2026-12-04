"""Week numbers and the week start (M02 §3)."""

from datetime import date

from semestra.core.context import Ctx
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsTerm,
)
from semestra.modules.academics.schemas import (
    BreakRef,
    CalendarInfo,
    TermWeek,
)
from semestra.modules.academics.service.common import (
    get_program_row,
    get_term_row,
    memoized,
    program_today,
)
from semestra.modules.settings import service as settings_service


async def week_start(ctx: Ctx) -> rules.WeekStart:
    """The user's first day of the week; 0 follows the language (zh: Monday, en: Sunday)."""
    return await memoized(("week_start", ctx.user_id), lambda: _week_start(ctx))


async def _week_start(ctx: Ctx) -> rules.WeekStart:
    prefs = await settings_service.get_preferences(ctx)
    if prefs.week_start in (1, 7):
        return prefs.week_start  # pyright: ignore[reportReturnType]
    return 1 if (prefs.locale or ctx.locale).startswith("zh") else 7


def term_breaks(term: AcademicsTerm) -> list[rules.BreakSpan]:
    """The term's breaks, in date order (as stored)."""
    return [
        rules.BreakSpan(
            b["id"],
            b["name"],
            date.fromisoformat(b["start_date"]),
            date.fromisoformat(b["end_date"]),
        )
        for b in term.breaks
    ]


async def weeks_of(ctx: Ctx, term: AcademicsTerm) -> list[rules.Week]:
    return rules.term_weeks(
        term.start_date,
        term.end_date,
        term_breaks(term),
        term.count_break_weeks,
        await week_start(ctx),
    )


async def term_week_of(ctx: Ctx, term: AcademicsTerm, day: date) -> int | rules.BreakSpan | None:
    """Week number of `day` in the term (M02 §3), for other modules such as the schedule; None
    outside the term's own dates (its first and last calendar weeks reach past them)."""
    if not term.start_date <= day <= term.end_date:
        return None
    return rules.term_week_of(await weeks_of(ctx, term), day)


def week_out(w: rules.Week) -> TermWeek:
    return TermWeek(
        start_date=w.start_date,
        end_date=w.end_date,
        number=w.number,
        break_info=BreakRef(id=w.break_.id, name=w.break_.name) if w.break_ else None,
    )


async def calendar_info(ctx: Ctx, term_id: str) -> CalendarInfo:
    term = await get_term_row(ctx, term_id)
    program = await get_program_row(ctx, term.program_id)
    start = await week_start(ctx)
    weeks = rules.term_weeks(
        term.start_date, term.end_date, term_breaks(term), term.count_break_weeks, start
    )
    today = program_today(ctx, program)
    today_week = next(
        (
            i
            for i, w in enumerate(weeks)
            if w.start_date <= today <= w.end_date and term.start_date <= today <= term.end_date
        ),
        None,
    )
    return CalendarInfo(
        term_id=term.id,
        timezone=program.timezone,
        week_start=start,
        weeks=[week_out(w) for w in weeks],
        today=today,
        today_week=today_week,
    )
