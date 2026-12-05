"""How a settings scope finds its Program and term (M11 §9, registered in `register`)."""

from collections.abc import Sequence

from semestra.core.context import Ctx
from semestra.core.errors import not_found
from semestra.modules.academics import rules, service
from semestra.modules.academics.service.common import course_links
from semestra.modules.settings import ScopeChain
from semestra.modules.settings.registry import ScopeType


async def resolve_scopes(
    ctx: Ctx, scope_type: ScopeType, scope_ids: Sequence[str]
) -> dict[str, ScopeChain]:
    """Raises `common.not_found` when one of the scopes does not exist or belongs to someone
    else. Reads the same few rows however many scopes are asked for.

    A course's term is its only term, or for a year-long course the one containing today; a
    course with several terms none of which is running today has no term level.
    """
    if scope_type == "program":
        return {i: ScopeChain((await service.get_program_row(ctx, i)).id) for i in scope_ids}
    if scope_type == "term":
        terms = [await service.get_term_row(ctx, i) for i in scope_ids]
        return {t.id: ScopeChain(t.program_id, t.id) for t in terms}
    courses = {c.id: c for c in await service.courses_by_id(ctx, scope_ids)}
    for i in scope_ids:
        if i not in courses:
            raise not_found("course", i)
    links = await course_links(ctx, courses)
    several = sorted({t for ids in links.values() if len(ids) > 1 for t in ids})
    terms = {t.id: t for t in await service.terms_by_id(ctx, several)}
    chains: dict[str, ScopeChain] = {}
    for course in courses.values():
        term_ids = links.get(course.id, set())
        if len(term_ids) == 1:
            chains[course.id] = ScopeChain(course.program_id, next(iter(term_ids)), course.id)
            continue
        today = service.program_today(ctx, await service.get_program_row(ctx, course.program_id))
        running = [
            t
            for t in sorted((terms[t] for t in term_ids), key=rules.term_sort_key)
            if t.start_date <= today <= t.end_date
        ]
        chains[course.id] = ScopeChain(
            course.program_id, running[0].id if running else None, course.id
        )
    return chains


async def resolve_scope(ctx: Ctx, scope_type: ScopeType, scope_id: str) -> ScopeChain:
    """One scope's chain (see `resolve_scopes`)."""
    return (await resolve_scopes(ctx, scope_type, [scope_id]))[scope_id]
