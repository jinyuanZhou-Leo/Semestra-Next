"""The assistant's confirmation cards for LMS writes (M12 §3.5): which course on the LMS, which
assignments, which connection, by name.

Names come only from the 5-minute read cache that the assistant's own reads filled
(`lms.course.list`, `lms.assignment.list`): a card never waits on the platform. On a miss the
card says how many instead of which; the write itself still checks everything when it runs.
Imports count what they will actually create (`imports.new_courses` / `new_assignments`).
"""

from contextlib import suppress
from typing import Any

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.lms import assignment_facts as facts
from semestra.modules.lms import imports, reads
from semestra.modules.lms.connection import calls, link_rows
from semestra.modules.lms.schemas.io import (
    AssessmentRef,
    AssignmentBindInput,
    AssignmentImportInput,
    AssignmentsImportInput,
    CoursesImportInput,
    ExternalCourse,
    FileSaveInput,
    LinkSetInput,
)

# Lists on a card show this many names; `count` says how many there are in all.
SHOWN = 10


def _external(code: str | None, name: str | None, term: str | None) -> str:
    return " · ".join(p for p in (code, name, term) if p)


def _course(ctx: SyncCtx, course_id: str) -> str:
    row = academics.get_course_row(ctx, course_id)
    return f"{row.code} {row.title}" if row.code else row.title


async def _cached_courses(ctx: Ctx, program_id: str) -> tuple[dict[str, ExternalCourse], bool]:
    """The Program's LMS courses the cache holds, and whether that is all of them (the listing
    with past courses, which an import reads) or only the current ones."""
    for include_past in (True, False):
        with suppress(AppError, calls.NotCached), calls.cache_only():
            listing = await link_rows.external_courses(ctx, program_id, include_past=include_past)
            return {c.external_id: c for c in listing.items}, include_past
    return {}, False


async def external_course_labels(ctx: Ctx, program_id: str, ids: list[str]) -> dict[str, str]:
    """Courses on the Program's LMS as "code · name · term"."""
    listed, _ = await _cached_courses(ctx, program_id)
    return {i: _external(c.code, c.name, c.term) for i in ids if (c := listed.get(i))}


async def _cached_assignments(ctx: Ctx, course_id: str) -> dict[str, dict[str, Any]] | None:
    """The course's assignments without asking the platform: the mirror, else what a recent
    read left in the cache."""
    link = await ctx.run(link_rows.link_row, course_id)
    if link is not None and facts.as_of(link) is not None:
        return {r.external_id: r.assignment for r in await ctx.run(facts.mirror_rows, link.id)}
    with suppress(AppError, calls.NotCached), calls.cache_only():
        data, _ = await reads.raw_assignments(ctx, course_id, refresh=False)
        return {str(a["external_id"]): a for a in data}
    return None


async def assignment_labels(ctx: Ctx, course_id: str, ids: list[str]) -> dict[str, str]:
    listed = await _cached_assignments(ctx, course_id) or {}
    return {i: str(listed[i]["name"]) for i in ids if i in listed}


async def _file_name(ctx: Ctx, course_id: str, file_id: str) -> str | None:
    with suppress(AppError, calls.NotCached), calls.cache_only():
        return (await reads.file(ctx, course_id, file_id, refresh=False)).name
    return None


async def file_labels(ctx: Ctx, course_id: str, ids: list[str]) -> dict[str, str]:
    return {i: name for i in ids if (name := await _file_name(ctx, course_id, i)) is not None}


def _counted(field: str, names: list[str], total: int) -> dict[str, Any]:
    """The first names and how many in all; just the number when no name could be read."""
    if not names:
        return {"field": field, "after": total}
    return {"field": field, "after": names[:SHOWN], "count": total}


def _connection(ctx: SyncCtx, connection_id: str | None) -> str | None:
    if connection_id is None:
        return None
    with suppress(AppError):
        return (calls.get_connection_row(ctx, connection_id)).display_name
    return None


def _linked(ctx: SyncCtx, course_id: str) -> str | None:
    link = link_rows.link_row(ctx, course_id)
    if link is None:
        return None
    return _external(link.external_code, link.external_name, link.external_term) or None


async def preview_link_set(ctx: Ctx, inp: LinkSetInput) -> dict[str, Any]:
    course = await ctx.run(academics.get_course_row, inp.course_id)
    found = await external_course_labels(ctx, course.program_id, [inp.external_course_id])
    return await ctx.run(_link_set_changes, inp, course.program_id, found)


def _link_set_changes(
    ctx: SyncCtx, inp: LinkSetInput, program_id: str, found: dict[str, str]
) -> dict[str, Any]:
    changes: list[dict[str, Any]] = []
    after = found.get(inp.external_course_id)
    if after is not None:
        change: dict[str, Any] = {"field": "lms_course", "after": after}
        before = _linked(ctx, inp.course_id)
        if before is not None and before != after:
            change["before"] = before
        changes.append(change)
    binding = link_rows.binding_row(ctx, program_id)
    if connection := _connection(ctx, binding.connection_id if binding else None):
        changes.append({"field": "connection", "after": connection})
    changes.append({"field": "sync_enabled", "after": inp.sync_enabled})
    return {"target": _course(ctx, inp.course_id), "changes": changes}


async def preview_course_import(ctx: Ctx, inp: CoursesImportInput) -> dict[str, Any]:
    program = await ctx.run(academics.get_program_row, inp.program_id)
    ids = list(dict.fromkeys(inp.external_course_ids))
    listed, complete = await _cached_courses(ctx, inp.program_id)
    names = [_external(c.code, c.name, c.term) for c in imports.new_courses(listed, ids)]
    # Courses missing from a listing of current ones only may be past ones: counted, unnamed.
    unknown = 0 if complete else sum(1 for i in ids if i not in listed)
    target = program.name
    if inp.term_id is not None:
        with suppress(AppError):
            target = f"{(await ctx.run(academics.get_term_row, inp.term_id)).name} · {program.name}"
    return {"target": target, "changes": [_counted("lms_courses", names, len(names) + unknown)]}


def _course_and_imported(ctx: SyncCtx, course_id: str) -> tuple[str, dict[str, dict[str, str]]]:
    """The course as a preview names it, and what its imported assignments became."""
    target = _course(ctx, course_id)
    link = link_rows.link_row(ctx, course_id)
    return target, reads.imported_targets(ctx, link.id) if link is not None else {}


async def preview_assignment_import(
    ctx: Ctx, inp: AssignmentImportInput | AssignmentsImportInput
) -> dict[str, Any]:
    """`into` gradebook moves assignments imported as to-dos: counted like the app's button."""
    if isinstance(inp, AssignmentImportInput) and inp.into == "gradebook":
        return await preview_add_to_gradebook(ctx, inp)
    target, done = await ctx.run(_course_and_imported, inp.course_id)
    ids = list(dict.fromkeys(inp.external_ids))
    listed = await _cached_assignments(ctx, inp.course_id)
    if listed is None:
        names, total = [], sum(1 for i in ids if i not in done)
    else:
        names = [str(a["name"]) for a in imports.new_assignments(listed, ids, done)]
        total = len(names)
    return {"target": target, "changes": [_counted("lms_assignments", names, total)]}


async def preview_add_to_gradebook(ctx: Ctx, inp: AssignmentsImportInput) -> dict[str, Any]:
    target, done = await ctx.run(_course_and_imported, inp.course_id)
    ids = list(dict.fromkeys(inp.external_ids))
    listed = await _cached_assignments(ctx, inp.course_id)
    if listed is None:
        names, total = [], sum(1 for i in ids if done.get(i, {}).get("kind") == "task")
    else:
        names = [str(a["name"]) for a in imports.to_gradebook(listed, ids, done)]
        total = len(names)
    return {"target": target, "changes": [_counted("lms_assignments", names, total)]}


async def preview_file_save(ctx: Ctx, inp: FileSaveInput) -> dict[str, Any]:
    from semestra.modules.files import sources

    changes: list[dict[str, Any]] = []
    if (name := await _file_name(ctx, inp.course_id, inp.file_id)) is not None:
        changes.append({"field": "lms_file", "after": name})
    folder = None
    if inp.folder_id is not None:
        with suppress(AppError):
            folder = (await ctx.run(sources.get_folder, inp.folder_id)).name
    changes.append({"field": "folder", "after": folder})
    return {"target": await ctx.run(_course, inp.course_id), "changes": changes}


async def _assessment(ctx: Ctx, assessment_id: str) -> tuple[str, str | None, str | None]:
    """The assessment's title and course, and the name of the assignment it follows."""
    row = (await ctx.run(grading.find_assessment_rows, [assessment_id])).get(assessment_id)
    if row is None:
        return assessment_id, None, None
    bound = None
    if row.source_kind == "lms" and (link := await ctx.run(link_rows.link_row, row.course_id)):
        done = await ctx.run(reads.imported_targets, link.id)
        external = next((e for e, t in done.items() if t["id"] == row.id), None)
        if external is not None:
            bound = (await assignment_labels(ctx, row.course_id, [external])).get(external)
    return row.title, row.course_id, bound


async def preview_assignment_bind(ctx: Ctx, inp: AssignmentBindInput) -> dict[str, Any]:
    title, course_id, bound = await _assessment(ctx, inp.assessment_id)
    names = await assignment_labels(ctx, course_id, [inp.assignment_id]) if course_id else {}
    change = {"field": "lms_assignment", "before": bound, "after": names.get(inp.assignment_id)}
    return {"target": title, "changes": [change]}


async def preview_assignment_unbind(ctx: Ctx, inp: AssessmentRef) -> dict[str, Any]:
    title, _, bound = await _assessment(ctx, inp.assessment_id)
    change = {"field": "lms_assignment", "before": bound, "after": None}
    return {"target": title, "changes": [change]}
