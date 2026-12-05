"""Loading rows, term links and the events every part announces (M02)."""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import date
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsProgram,
    AcademicsTerm,
)


async def default_program_id(ctx: Ctx) -> str | None:
    """The Program an agent call without `program_id` means: the one the user is in, else their
    only one."""
    if ctx.scope is not None:
        return ctx.scope.program_id
    only = await only_program_row(ctx)
    return only.id if only else None


async def only_program_row(ctx: Ctx) -> AcademicsProgram | None:
    """The user's Program if they have exactly one."""
    rows = (
        await ctx.db.scalars(
            select(AcademicsProgram).where(AcademicsProgram.user_id == ctx.user_id).limit(2)
        )
    ).all()
    return rows[0] if len(rows) == 1 else None


async def program_rows(ctx: Ctx) -> list[AcademicsProgram]:
    """The user's Programs in sidebar order."""
    return list(
        (
            await ctx.db.scalars(
                select(AcademicsProgram)
                .where(AcademicsProgram.user_id == ctx.user_id)
                .order_by(
                    AcademicsProgram.sort_order, AcademicsProgram.created_at, AcademicsProgram.id
                )
            )
        ).all()
    )


async def get_program_row(ctx: Ctx, program_id: str) -> AcademicsProgram:
    row = await ctx.db.get(AcademicsProgram, program_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("program", program_id)
    return row


async def get_term_row(ctx: Ctx, term_id: str) -> AcademicsTerm:
    row = await ctx.db.get(AcademicsTerm, term_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("term", term_id)
    return row


async def get_course_row(ctx: Ctx, course_id: str) -> AcademicsCourse:
    row = await ctx.db.get(AcademicsCourse, course_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("course", course_id)
    return row


async def terms_by_id(ctx: Ctx, ids: Sequence[str]) -> list[AcademicsTerm]:
    """The ctx user's terms with these ids, in one query (missing ones are left out)."""
    if not ids:
        return []
    return list(
        await ctx.db.scalars(
            select(AcademicsTerm).where(
                AcademicsTerm.user_id == ctx.user_id, AcademicsTerm.id.in_(ids)
            )
        )
    )


async def courses_by_id(ctx: Ctx, ids: Sequence[str]) -> list[AcademicsCourse]:
    """The ctx user's courses with these ids, in one query (missing ones are left out)."""
    if not ids:
        return []
    return list(
        await ctx.db.scalars(
            select(AcademicsCourse).where(
                AcademicsCourse.user_id == ctx.user_id, AcademicsCourse.id.in_(ids)
            )
        )
    )


async def program_terms(ctx: Ctx, program_id: str) -> list[AcademicsTerm]:
    """The Program's terms in chronological order."""
    rows = (
        await ctx.db.scalars(
            select(AcademicsTerm).where(
                AcademicsTerm.user_id == ctx.user_id, AcademicsTerm.program_id == program_id
            )
        )
    ).all()
    return sorted(rows, key=rules.term_sort_key)


async def course_ids_active_since(ctx: Ctx, since: date) -> set[str]:
    """The user's courses with a term that ends on or after `since` (running, upcoming or just
    over): what background checks of outside platforms look at."""
    rows = await ctx.db.scalars(
        select(AcademicsCourseTerm.course_id)
        .join(AcademicsTerm, AcademicsTerm.id == AcademicsCourseTerm.term_id)
        .where(AcademicsCourseTerm.user_id == ctx.user_id, AcademicsTerm.end_date >= since)
        .distinct()
    )
    return set(rows)


async def course_links(ctx: Ctx, course_ids: Iterable[str]) -> dict[str, set[str]]:
    ids = list(course_ids)
    if not ids:
        return {}
    rows = (
        await ctx.db.execute(
            select(AcademicsCourseTerm.course_id, AcademicsCourseTerm.term_id).where(
                AcademicsCourseTerm.user_id == ctx.user_id,
                AcademicsCourseTerm.course_id.in_(ids),
            )
        )
    ).all()
    links: dict[str, set[str]] = defaultdict(set)
    for course_id, term_id in rows:
        links[course_id].add(term_id)
    return links


async def program_links(ctx: Ctx, program_id: str) -> dict[str, set[str]]:
    rows = (
        await ctx.db.execute(
            select(AcademicsCourseTerm.course_id, AcademicsCourseTerm.term_id)
            .join(AcademicsCourse, AcademicsCourse.id == AcademicsCourseTerm.course_id)
            .where(
                AcademicsCourseTerm.user_id == ctx.user_id,
                AcademicsCourse.program_id == program_id,
            )
        )
    ).all()
    links: dict[str, set[str]] = defaultdict(set)
    for course_id, term_id in rows:
        links[course_id].add(term_id)
    return links


def program_today(ctx: Ctx, program: AcademicsProgram) -> date:
    return ctx.now.astimezone(ZoneInfo(program.timezone)).date()


def columns(row: Any) -> dict[str, Any]:
    return {c.key: getattr(row, c.key) for c in row.__table__.columns}


def apply_fields(row: Any, inp: Any, nullable: set[str], *, exclude: set[str]) -> list[str]:
    """PATCH semantics: copy the sent fields; null only where allowed. Returns changed fields."""
    sent = inp.model_fields_set - exclude
    bad = sorted(f for f in sent if getattr(inp, f) is None and f not in nullable)
    if bad:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad]
        )
    changed: list[str] = []
    for field in sorted(sent):
        value = getattr(inp, field)
        if hasattr(value, "model_dump"):
            value = value.model_dump(mode="json")
        elif isinstance(value, list):
            value = [v.model_dump(mode="json") if hasattr(v, "model_dump") else v for v in value]
        if getattr(row, field) != value:
            setattr(row, field, value)
            changed.append(field)
    return changed


async def announce_courses_deleting(
    ctx: Ctx,
    program_id: str,
    course_ids: Sequence[str],
    links: dict[str, set[str]],
    order: list[str],
) -> None:
    """Courses of one Program are going: other modules clean up all of them at once, in this
    transaction (`academics.course.deleting` with `course_ids`); each is announced after the
    commit (`academics.course.deleted`)."""
    if not course_ids:
        return
    await events.publish_in_transaction(
        ctx,
        "academics.course.deleting",
        {"course_ids": list(course_ids), "program_id": program_id},
    )
    for course_id in course_ids:
        term_ids = links.get(course_id) or set()
        data = {
            "course_id": course_id,
            "program_id": program_id,
            "term_ids": [t for t in order if t in term_ids],
        }
        await events.publish(ctx, "academics.course.deleted", data)


async def announce_terms_removing(
    ctx: Ctx, course_id: str, program_id: str, term_ids: list[str], removed: set[str]
) -> None:
    """In the same transaction, like `*.deleting`: what the course has in the terms it leaves goes
    with the change or not at all (M02 §3)."""
    await events.publish_in_transaction(
        ctx,
        "academics.course.terms_removing",
        {
            "course_id": course_id,
            "program_id": program_id,
            "term_ids": term_ids,
            "removed": sorted(removed),
        },
    )
