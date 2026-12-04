"""Terms: create (with continued and new courses), update, delete (M02 §2)."""

from collections.abc import Sequence
from datetime import date
from itertools import pairwise
from typing import Any

from sqlalchemy import delete, select

from semestra.core.context import Ctx
from semestra.core.db import new_id
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsTerm,
)
from semestra.modules.academics.schemas import (
    Break,
    BreakIn,
    Term,
    TermCreateInput,
    TermCreateResult,
    TermDeletePreview,
    TermDeleteResult,
    TermUpdateInput,
    TermUsage,
)
from semestra.modules.academics.service.common import (
    announce_course_deleting,
    announce_terms_removing,
    course_links,
    get_course_row,
    get_program_row,
    get_term_row,
    program_terms,
)
from semestra.modules.academics.service.courses import create_course, link_terms, term_usage
from semestra.modules.academics.service.output import term_out, terms_out


def _breaks(start: date, end: date, items: Sequence[BreakIn | Break]) -> list[dict[str, Any]]:
    """Validates the term's dates and breaks; returns them as stored (with ids)."""
    if start > end:
        raise AppError("academics.term_date_range_invalid", 422)
    spans = sorted(items, key=lambda b: (b.start_date, b.end_date))
    for b in spans:
        if b.start_date > b.end_date or b.start_date < start or b.end_date > end:
            raise AppError("academics.break_out_of_range", 422, name=b.name)
    for prev, nxt in pairwise(spans):
        if nxt.start_date <= prev.end_date:
            raise AppError("academics.breaks_overlap", 422, names=[prev.name, nxt.name])
    return [
        {
            "id": b.id or new_id(),
            "name": b.name,
            "start_date": b.start_date.isoformat(),
            "end_date": b.end_date.isoformat(),
        }
        for b in spans
    ]


async def list_terms(ctx: Ctx, program_id: str) -> list[Term]:
    program = await get_program_row(ctx, program_id)
    return await terms_out(ctx, program, await program_terms(ctx, program_id))


async def create_term(ctx: Ctx, inp: TermCreateInput) -> TermCreateResult:
    program = await get_program_row(ctx, inp.program_id)
    term = AcademicsTerm(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=program.id,
        name=inp.name,
        start_date=inp.start_date,
        end_date=inp.end_date,
        breaks=_breaks(inp.start_date, inp.end_date, inp.breaks),
        count_break_weeks=inp.count_break_weeks,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(term)
    await ctx.db.flush()

    continued: list[str] = []
    for course_id in dict.fromkeys(inp.continue_course_ids):
        course = await get_course_row(ctx, course_id)
        if course.program_id != program.id:
            raise AppError("academics.course_terms_cross_program", 422, course_ids=[course_id])
        await link_terms(ctx, course, {term.id}, set())
        continued.append(course_id)
    created = [await create_course(ctx, program, draft, [term.id]) for draft in inp.courses]
    await events.publish(
        ctx, "academics.term.created", {"term_id": term.id, "program_id": program.id}
    )
    return TermCreateResult(
        term=(await terms_out(ctx, program, [term]))[0],
        course_ids=[c.id for c in created],
        continued_course_ids=continued,
    )


async def update_term(ctx: Ctx, inp: TermUpdateInput) -> Term:
    term = await get_term_row(ctx, inp.term_id)
    sent = inp.model_fields_set - {"term_id"}
    bad = sorted(f for f in sent if getattr(inp, f) is None)
    if bad:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad]
        )
    start = inp.start_date or term.start_date
    end = inp.end_date or term.end_date
    # Existing breaks are validated again: moved dates must still contain them.
    breaks = (
        inp.breaks if inp.breaks is not None else [Break.model_validate(b) for b in term.breaks]
    )
    values: dict[str, Any] = {
        "name": inp.name or term.name,
        "start_date": start,
        "end_date": end,
        "breaks": _breaks(start, end, breaks),
        "count_break_weeks": (
            inp.count_break_weeks if inp.count_break_weeks is not None else term.count_break_weeks
        ),
    }
    changed = [field for field, value in values.items() if getattr(term, field) != value]
    for field in changed:
        setattr(term, field, values[field])
    if changed:
        term.updated_at = ctx.now
        await ctx.db.flush()
        await events.publish(
            ctx,
            "academics.term.updated",
            {"term_id": term.id, "program_id": term.program_id, "fields": changed},
        )
    return await term_out(ctx, term)


async def term_course_split(ctx: Ctx, term: AcademicsTerm) -> tuple[list[str], list[str]]:
    """(courses only in this term, multi-term courses that keep their other terms)."""
    course_ids = (
        await ctx.db.scalars(
            select(AcademicsCourseTerm.course_id).where(
                AcademicsCourseTerm.user_id == ctx.user_id, AcademicsCourseTerm.term_id == term.id
            )
        )
    ).all()
    links = await course_links(ctx, course_ids)
    only = sorted(c for c in course_ids if links.get(c, set()) <= {term.id})
    kept = sorted(c for c in course_ids if c not in only)
    return only, kept


async def kept_courses_usage(ctx: Ctx, term: AcademicsTerm, kept: list[str]) -> list[TermUsage]:
    """What the courses that stay in their other terms lose with this one, summed over them: the
    same counts as a course leaving the term (`term_usage`), as the delete removes it the same
    way (`academics.course.terms_removing`)."""
    links = await course_links(ctx, kept)
    totals: dict[str, int] = {}
    for course_id in kept:
        remaining = sorted(links.get(course_id, set()) - {term.id})
        for usage in await term_usage(ctx, course_id, remaining):
            totals[usage.kind] = totals.get(usage.kind, 0) + usage.count
    return [TermUsage(kind=kind, count=count) for kind, count in totals.items()]


async def delete_preview(ctx: Ctx, term_id: str) -> TermDeletePreview:
    term = await get_term_row(ctx, term_id)
    only, kept = await term_course_split(ctx, term)
    return TermDeletePreview(
        deleted_course_count=len(only),
        kept_course_count=len(kept),
        deleted_course_ids=only,
        kept_course_ids=kept,
        deleted=await kept_courses_usage(ctx, term, kept),
    )


async def delete_term(ctx: Ctx, term_id: str) -> TermDeleteResult:
    term = await get_term_row(ctx, term_id)
    only, kept = await term_course_split(ctx, term)
    order = [t.id for t in await program_terms(ctx, term.program_id)]
    links = await course_links(ctx, [*only, *kept])
    for course_id in only:
        await announce_course_deleting(ctx, course_id, term.program_id, links.get(course_id), order)
    for course_id in kept:
        remaining = links.get(course_id, set()) - {term.id}
        term_ids = [t for t in order if t in remaining]
        await announce_terms_removing(ctx, course_id, term.program_id, term_ids, {term.id})
        await events.publish(
            ctx,
            "academics.course.terms_changed",
            {
                "course_id": course_id,
                "program_id": term.program_id,
                "term_ids": term_ids,
                "added": [],
                "removed": [term.id],
            },
        )
    data = {"term_id": term.id, "program_id": term.program_id}
    await events.publish_in_transaction(ctx, "academics.term.deleting", data)
    if only:
        await ctx.db.execute(delete(AcademicsCourse).where(AcademicsCourse.id.in_(only)))
    await ctx.db.execute(delete(AcademicsCourseTerm).where(AcademicsCourseTerm.term_id == term.id))
    await ctx.db.delete(term)
    await ctx.db.flush()
    await events.publish(ctx, "academics.term.deleted", data)
    return TermDeleteResult(deleted_course_count=len(only), kept_course_count=len(kept))
