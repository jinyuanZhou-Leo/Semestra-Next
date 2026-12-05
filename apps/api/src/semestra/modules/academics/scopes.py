"""How a settings scope finds its Program and term (M11 §9, registered in `register`)."""

from collections.abc import Sequence

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.core.errors import not_found
from semestra.modules.academics import rules
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram, AcademicsTerm
from semestra.modules.academics.service.common import course_links, program_today
from semestra.modules.settings import ScopeChain
from semestra.modules.settings.registry import ScopeType


async def _owned[M: (AcademicsProgram, AcademicsTerm, AcademicsCourse)](
    ctx: Ctx, model: type[M], ids: Sequence[str], kind: str | None
) -> dict[str, M]:
    """The ctx user's rows with these ids: one with `Session.get` (no query when the session
    already has it), several in one query. With `kind`, a missing one is `common.not_found`."""
    if len(ids) == 1:
        row = await ctx.db.get(model, ids[0])
        rows = {row.id: row} if row is not None and row.user_id == ctx.user_id else {}
    else:
        rows = (
            {
                r.id: r
                for r in await ctx.db.scalars(
                    select(model).where(model.user_id == ctx.user_id, model.id.in_(ids))
                )
            }
            if ids
            else {}
        )
    if kind is not None:
        for i in ids:
            if i not in rows:
                raise not_found(kind, i)
    return rows


async def resolve_scopes(
    ctx: Ctx, scope_type: ScopeType, scope_ids: Sequence[str]
) -> dict[str, ScopeChain]:
    """Raises `common.not_found` when one of the scopes does not exist or belongs to someone
    else. Reads at most five queries however many scopes are asked for.

    A course's term is its only term, or for a year-long course the one containing today; a
    course with several terms none of which is running today has no term level.
    """
    if scope_type == "program":
        programs = await _owned(ctx, AcademicsProgram, scope_ids, "program")
        return {i: ScopeChain(i) for i in programs}
    if scope_type == "term":
        terms = await _owned(ctx, AcademicsTerm, scope_ids, "term")
        return {i: ScopeChain(t.program_id, i) for i, t in terms.items()}
    courses = await _owned(ctx, AcademicsCourse, scope_ids, "course")
    links = await course_links(ctx, courses)
    year_long = [c for c in courses.values() if len(links.get(c.id, ())) != 1]
    terms = await _owned(
        ctx, AcademicsTerm, sorted({t for c in year_long for t in links.get(c.id, ())}), None
    )
    programs = await _owned(ctx, AcademicsProgram, sorted({c.program_id for c in year_long}), None)
    chains: dict[str, ScopeChain] = {}
    for course in courses.values():
        term_ids = links.get(course.id, set())
        if len(term_ids) == 1:
            chains[course.id] = ScopeChain(course.program_id, next(iter(term_ids)), course.id)
            continue
        today = program_today(ctx, programs[course.program_id])
        running = [
            t
            for t in sorted((terms[t] for t in term_ids), key=rules.term_sort_key)
            if t.start_date <= today <= t.end_date
        ]
        chains[course.id] = ScopeChain(
            course.program_id, running[0].id if running else None, course.id
        )
    return chains
