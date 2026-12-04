"""What the assistant's confirmation cards show (M12 §3.5): before → after, and what a delete
takes with it, by name."""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.modules.academics.models import (
    AcademicsCourse,
)
from semestra.modules.academics.schemas import (
    CourseAddTermsInput,
    CourseRef,
    CourseSetTermsInput,
    CourseTermsPreview,
    ProgramRef,
    TermRef,
)
from semestra.modules.academics.service.common import (
    course_links,
    courses_by_id,
    get_course_row,
    get_program_row,
    get_term_row,
    program_terms,
)
from semestra.modules.academics.service.courses import term_usage
from semestra.modules.academics.service.terms import kept_courses_usage, term_course_split

# Lists on a card show this many names; `count` says how many there are in all.
_SHOWN = 10


def _course_names(rows: Sequence[AcademicsCourse]) -> list[str]:
    return [r.code or r.title for r in sorted(rows, key=lambda r: (r.code or r.title).lower())]


async def preview_program_delete(ctx: Ctx, inp: ProgramRef) -> dict[str, Any]:
    program = await get_program_row(ctx, inp.program_id)
    terms = [t.name for t in await program_terms(ctx, program.id)]
    courses = _course_names(
        list(
            await ctx.db.scalars(
                select(AcademicsCourse).where(
                    AcademicsCourse.user_id == ctx.user_id,
                    AcademicsCourse.program_id == program.id,
                )
            )
        )
    )
    changes = [
        {"field": field, "before": names[:_SHOWN], "after": None, "count": len(names)}
        for field, names in (("terms", terms), ("courses", courses))
        if names
    ]
    return {"target": program.name, "changes": changes}


async def preview_term_delete(ctx: Ctx, inp: TermRef) -> dict[str, Any]:
    """Which courses go with the term, which stay because they have other terms (the same split
    as `academics.term.preview_delete` and the delete itself), and what those lose with it."""
    term = await get_term_row(ctx, inp.term_id)
    program = await get_program_row(ctx, term.program_id)
    only, kept = await term_course_split(ctx, term)
    changes: list[dict[str, Any]] = []
    if deleted := _course_names(await courses_by_id(ctx, only)):
        changes.append(
            {"field": "courses", "before": deleted[:_SHOWN], "after": None, "count": len(deleted)}
        )
    if staying := _course_names(await courses_by_id(ctx, kept)):
        changes.append({"field": "kept_courses", "after": staying[:_SHOWN], "count": len(staying)})
    if usage := await kept_courses_usage(ctx, term, kept):
        changes.append({"field": "term_usage", "after": [u.model_dump() for u in usage]})
    return {"target": f"{term.name} · {program.name}", "changes": changes}


async def preview_course_set_terms(ctx: Ctx, inp: CourseSetTermsInput) -> dict[str, Any]:
    """The course's terms before → after, by name and in the Program's order, and what leaving
    terms deletes (the same counts as `preview_set_terms`)."""
    course = await get_course_row(ctx, inp.course_id)
    terms = await program_terms(ctx, course.program_id)
    current = (await course_links(ctx, [course.id])).get(course.id, set())
    preview = await preview_set_terms(ctx, inp)
    changes: list[dict[str, Any]] = [
        {
            "field": "terms",
            "before": [t.name for t in terms if t.id in current],
            "after": [t.name for t in terms if t.id in inp.term_ids],
        }
    ]
    planned = max(
        inp.planned_terms if inp.planned_terms is not None else course.planned_terms,
        len(set(inp.term_ids)),
    )
    if planned != course.planned_terms:
        changes.append({"field": "planned_terms", "before": course.planned_terms, "after": planned})
    if preview.deleted:
        changes.append({"field": "term_usage", "after": [u.model_dump() for u in preview.deleted]})
    return {"target": course.code or course.title, "changes": changes}


async def preview_set_terms(ctx: Ctx, inp: CourseSetTermsInput) -> CourseTermsPreview:
    """What `set_course_terms` would delete: only a change that leaves a term deletes, and then
    everything of the course outside the terms it keeps (`academics.course.terms_removing`)."""
    course = await get_course_row(ctx, inp.course_id)
    current = (await course_links(ctx, [course.id])).get(course.id, set())
    order = [t.id for t in await program_terms(ctx, course.program_id)]
    wanted = set(inp.term_ids)
    removed = [t for t in order if t in current - wanted]
    kept = [t for t in order if t in wanted]
    deleted = await term_usage(ctx, course.id, kept) if removed else []
    return CourseTermsPreview(removed_term_ids=removed, deleted=deleted)


async def preview_course_add_terms(ctx: Ctx, inp: CourseAddTermsInput) -> dict[str, Any]:
    """The course's terms before → after; adding deletes nothing."""
    current = (await course_links(ctx, [inp.course_id])).get(inp.course_id, set())
    wanted = CourseSetTermsInput(course_id=inp.course_id, term_ids=[*current, *inp.term_ids])
    return await preview_course_set_terms(ctx, wanted)


async def preview_course_delete(ctx: Ctx, inp: CourseRef) -> dict[str, Any]:
    course = await get_course_row(ctx, inp.course_id)
    return {
        "target": f"{course.code} {course.title}" if course.code else course.title,
        "changes": [],
    }
