"""What the assistant's confirmation cards show (M12 §3.5): before → after, and what a delete
takes with it, by name."""

from collections.abc import Sequence
from datetime import date
from typing import Any

from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.modules.academics.models import (
    AcademicsCourse,
)
from semestra.modules.academics.schemas import (
    CourseAddTermsInput,
    CourseRef,
    CourseSetTermsInput,
    CourseTermsPreview,
    ProgramRef,
    TermCreateInput,
    TermRef,
    TermUpdateInput,
    TermUsage,
)
from semestra.modules.academics.service.common import (
    course_links,
    courses_by_id,
    get_course_row,
    get_program_row,
    get_term_row,
    program_terms,
)
from semestra.modules.academics.service.courses import course_usage, program_usage, term_usage
from semestra.modules.academics.service.terms import (
    check_term,
    kept_courses_usage,
    term_course_split,
)

# Lists on a card show this many names; `count` says how many there are in all.
_SHOWN = 10


def _usage_change(*parts: list[TermUsage]) -> list[dict[str, Any]]:
    """What goes along with a delete (`term_usage`: "3 sections, 12 files"), summed by kind; no
    row when nothing does."""
    totals: dict[str, int] = {}
    for usage in (u for part in parts for u in part):
        totals[usage.kind] = totals.get(usage.kind, 0) + usage.count
    if not totals:
        return []
    return [{"field": "term_usage", "after": [{"kind": k, "count": n} for k, n in totals.items()]}]


def _course_names(rows: Sequence[AcademicsCourse]) -> list[str]:
    return [r.code or r.title for r in sorted(rows, key=lambda r: (r.code or r.title).lower())]


def preview_program_delete(ctx: SyncCtx, inp: ProgramRef) -> dict[str, Any]:
    program = get_program_row(ctx, inp.program_id)
    terms = [t.name for t in program_terms(ctx, program.id)]
    rows = list(
        ctx.db.scalars(
            select(AcademicsCourse).where(
                AcademicsCourse.user_id == ctx.user_id,
                AcademicsCourse.program_id == program.id,
            )
        )
    )
    courses = _course_names(rows)
    changes = [
        {"field": field, "before": names[:_SHOWN], "after": None, "count": len(names)}
        for field, names in (("terms", terms), ("courses", courses))
        if names
    ]
    changes += _usage_change(
        course_usage(ctx, [c.id for c in rows]), program_usage(ctx, program.id)
    )
    return {"target": program.name, "changes": changes}


def preview_term_delete(ctx: SyncCtx, inp: TermRef) -> dict[str, Any]:
    """Which courses go with the term, which stay because they have other terms (the same split
    as `academics.term.preview_delete` and the delete itself), and what those lose with it."""
    term = get_term_row(ctx, inp.term_id)
    only, kept = term_course_split(ctx, term)
    changes: list[dict[str, Any]] = []
    if deleted := _course_names(courses_by_id(ctx, only)):
        changes.append(
            {"field": "courses", "before": deleted[:_SHOWN], "after": None, "count": len(deleted)}
        )
    if staying := _course_names(courses_by_id(ctx, kept)):
        changes.append({"field": "kept_courses", "after": staying[:_SHOWN], "count": len(staying)})
    # What the deleted courses take with them, and what the kept ones lose in this term.
    changes += _usage_change(course_usage(ctx, only), kept_courses_usage(ctx, term, kept))
    return {"target": term.name, "changes": changes}


def preview_course_set_terms(ctx: SyncCtx, inp: CourseSetTermsInput) -> dict[str, Any]:
    """The course's terms before → after, by name and in the Program's order, and what leaving
    terms deletes (the same counts as `preview_set_terms`)."""
    course = get_course_row(ctx, inp.course_id)
    terms = program_terms(ctx, course.program_id)
    current = (course_links(ctx, [course.id])).get(course.id, set())
    preview = preview_set_terms(ctx, inp)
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


def preview_set_terms(ctx: SyncCtx, inp: CourseSetTermsInput) -> CourseTermsPreview:
    """What `set_course_terms` would delete: only a change that leaves a term deletes, and then
    everything of the course outside the terms it keeps (`academics.course.terms_removing`)."""
    course = get_course_row(ctx, inp.course_id)
    current = (course_links(ctx, [course.id])).get(course.id, set())
    order = [t.id for t in program_terms(ctx, course.program_id)]
    wanted = set(inp.term_ids)
    removed = [t for t in order if t in current - wanted]
    kept = [t for t in order if t in wanted]
    deleted = term_usage(ctx, course.id, kept) if removed else []
    return CourseTermsPreview(removed_term_ids=removed, deleted=deleted)


def preview_course_add_terms(ctx: SyncCtx, inp: CourseAddTermsInput) -> dict[str, Any]:
    """The course's terms before → after; adding deletes nothing."""
    current = (course_links(ctx, [inp.course_id])).get(inp.course_id, set())
    wanted = CourseSetTermsInput(course_id=inp.course_id, term_ids=[*current, *inp.term_ids])
    return preview_course_set_terms(ctx, wanted)


def preview_course_delete(ctx: SyncCtx, inp: CourseRef) -> dict[str, Any]:
    """The course's terms, and what goes with it (its sections, assessments, files)."""
    course = get_course_row(ctx, inp.course_id)
    order = program_terms(ctx, course.program_id)
    linked = course_links(ctx, [course.id]).get(course.id, set())
    terms = [t.name for t in order if t.id in linked]
    changes: list[dict[str, Any]] = []
    if terms:
        changes.append({"field": "terms", "before": terms, "after": None})
    changes += _usage_change(course_usage(ctx, [course.id]))
    return {
        "target": f"{course.code} {course.title}" if course.code else course.title,
        "changes": changes,
    }


def _clash_change(clashes: Sequence[Any]) -> list[dict[str, Any]]:
    """The clashes with the Program's other terms as rows of the card (a warning, not a
    refusal): the terms whose dates overlap, with the shared days, and the terms of the same
    name."""
    overlaps = [
        {"name": c.term_name, "overlap_days": c.days} for c in clashes if c.kind == "overlap"
    ]
    same = [c.term_name for c in clashes if c.kind == "same_name"]
    rows: list[dict[str, Any]] = []
    if overlaps:
        rows.append({"field": "overlapping_terms", "after": overlaps})
    if same:
        rows.append({"field": "same_name_terms", "after": same})
    return rows


def _break_changes(items: Sequence[Any]) -> list[dict[str, str]]:
    return [
        {"name": b.name, "start_date": b.start_date.isoformat(), "end_date": b.end_date.isoformat()}
        for b in items
    ]


def preview_term_create(ctx: SyncCtx, inp: TermCreateInput) -> dict[str, Any]:
    """The new term, its breaks and courses, and how it meets the Program's other terms."""
    changes: list[dict[str, Any]] = [
        {"field": "name", "after": inp.name},
        {"field": "start_date", "after": inp.start_date.isoformat()},
        {"field": "end_date", "after": inp.end_date.isoformat()},
    ]
    if inp.breaks:
        changes.append({"field": "breaks", "after": _break_changes(inp.breaks)})
    if inp.courses:
        changes.append(
            {"field": "courses", "after": [c.code or c.title for c in inp.courses][:_SHOWN]}
        )
    if inp.continue_course_ids:
        kept = _course_names(courses_by_id(ctx, list(dict.fromkeys(inp.continue_course_ids))))
        changes.append({"field": "continue_courses", "after": kept[:_SHOWN]})
    clashes = check_term(
        ctx,
        inp.program_id,
        name=inp.name,
        start=inp.start_date,
        end=inp.end_date,
        exclude_id=None,
    ).clashes
    # No target: the name is a change of its own, and the Program goes without saying.
    return {"changes": changes + _clash_change(clashes)}


def preview_term_update(ctx: SyncCtx, inp: TermUpdateInput) -> dict[str, Any]:
    """What changes in the term, before → after, and, when its name or dates move, how the new
    values meet the Program's other terms."""
    term = get_term_row(ctx, inp.term_id)
    changes: list[dict[str, Any]] = []
    for field in ("name", "start_date", "end_date"):
        new = getattr(inp, field)
        old = getattr(term, field)
        if new is not None and new != old:
            changes.append(
                {
                    "field": field,
                    "before": old.isoformat() if isinstance(old, date) else old,
                    "after": new.isoformat() if isinstance(new, date) else new,
                }
            )
    if inp.breaks is not None:
        changes.append(
            {
                "field": "breaks",
                "before": [
                    {"name": b["name"], "start_date": b["start_date"], "end_date": b["end_date"]}
                    for b in term.breaks
                ],
                "after": _break_changes(inp.breaks),
            }
        )
    if inp.count_break_weeks is not None and inp.count_break_weeks != term.count_break_weeks:
        changes.append(
            {
                "field": "count_break_weeks",
                "before": term.count_break_weeks,
                "after": inp.count_break_weeks,
            }
        )
    if any(c["field"] in {"name", "start_date", "end_date"} for c in changes):
        clashes = check_term(
            ctx,
            term.program_id,
            name=inp.name or term.name,
            start=inp.start_date or term.start_date,
            end=inp.end_date or term.end_date,
            exclude_id=term.id,
        ).clashes
        changes += _clash_change(clashes)
    return {"target": term.name, "changes": changes}
