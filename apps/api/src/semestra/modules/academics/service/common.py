"""Loading rows, term links and the events every part announces (M02)."""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import date
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsProgram,
    AcademicsTerm,
)


def default_program_id(ctx: SyncCtx) -> str | None:
    """The Program an agent call without `program_id` means: the one the user is in, else their
    only one."""
    if ctx.scope is not None:
        return ctx.scope.program_id
    only = only_program_row(ctx)
    return only.id if only else None


def only_program_row(ctx: SyncCtx) -> AcademicsProgram | None:
    """The user's Program if they have exactly one."""
    rows = (
        ctx.db.scalars(
            select(AcademicsProgram).where(AcademicsProgram.user_id == ctx.user_id).limit(2)
        )
    ).all()
    return rows[0] if len(rows) == 1 else None


def program_rows(ctx: SyncCtx) -> list[AcademicsProgram]:
    """The user's Programs in sidebar order."""
    return list(
        (
            ctx.db.scalars(
                select(AcademicsProgram)
                .where(AcademicsProgram.user_id == ctx.user_id)
                .order_by(
                    AcademicsProgram.sort_order, AcademicsProgram.created_at, AcademicsProgram.id
                )
            )
        ).all()
    )


def get_program_row(ctx: SyncCtx, program_id: str) -> AcademicsProgram:
    row = ctx.db.get(AcademicsProgram, program_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("program", program_id)
    return row


def get_term_row(ctx: SyncCtx, term_id: str) -> AcademicsTerm:
    row = ctx.db.get(AcademicsTerm, term_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("term", term_id)
    return row


def get_course_row(ctx: SyncCtx, course_id: str) -> AcademicsCourse:
    row = ctx.db.get(AcademicsCourse, course_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("course", course_id)
    return row


def terms_by_id(ctx: SyncCtx, ids: Sequence[str]) -> list[AcademicsTerm]:
    """The ctx user's terms with these ids, in one query (missing ones are left out)."""
    if not ids:
        return []
    return list(
        ctx.db.scalars(
            select(AcademicsTerm).where(
                AcademicsTerm.user_id == ctx.user_id, AcademicsTerm.id.in_(ids)
            )
        )
    )


def courses_by_id(ctx: SyncCtx, ids: Sequence[str]) -> list[AcademicsCourse]:
    """The ctx user's courses with these ids, in one query (missing ones are left out)."""
    if not ids:
        return []
    return list(
        ctx.db.scalars(
            select(AcademicsCourse).where(
                AcademicsCourse.user_id == ctx.user_id, AcademicsCourse.id.in_(ids)
            )
        )
    )


def program_terms(ctx: SyncCtx, program_id: str) -> list[AcademicsTerm]:
    """The Program's terms in chronological order."""
    rows = (
        ctx.db.scalars(
            select(AcademicsTerm).where(
                AcademicsTerm.user_id == ctx.user_id, AcademicsTerm.program_id == program_id
            )
        )
    ).all()
    return sorted(rows, key=rules.term_sort_key)


def course_ids_active_since(ctx: SyncCtx, since: date) -> set[str]:
    """The user's courses with a term that ends on or after `since` (running, upcoming or just
    over): what background checks of outside platforms look at."""
    rows = ctx.db.scalars(
        select(AcademicsCourseTerm.course_id)
        .join(AcademicsTerm, AcademicsTerm.id == AcademicsCourseTerm.term_id)
        .where(AcademicsCourseTerm.user_id == ctx.user_id, AcademicsTerm.end_date >= since)
        .distinct()
    )
    return set(rows)


def course_links(ctx: SyncCtx, course_ids: Iterable[str]) -> dict[str, set[str]]:
    ids = list(course_ids)
    if not ids:
        return {}
    rows = (
        ctx.db.execute(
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


def program_links(ctx: SyncCtx, program_id: str) -> dict[str, set[str]]:
    rows = (
        ctx.db.execute(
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


def program_today(ctx: Ctx | SyncCtx, program: AcademicsProgram) -> date:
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


def announce_courses_deleting(
    ctx: SyncCtx,
    program_id: str,
    course_ids: Sequence[str],
) -> None:
    """Courses of one Program are going: other modules clean up all of them at once, in this
    transaction (`academics.course.deleting`), and they are announced together after the commit
    (`academics.course.deleted`), both with `course_ids` (one event per delete, M00 §3.8)."""
    if not course_ids:
        return
    data = {"course_ids": list(course_ids), "program_id": program_id}
    events.publish_in_transaction(ctx, "academics.course.deleting", data)
    events.publish(ctx, "academics.course.deleted", data)


def announce_terms_removing(
    ctx: SyncCtx, course_id: str, program_id: str, term_ids: list[str], removed: set[str]
) -> None:
    """In the same transaction, like `*.deleting`: what the course has in the terms it leaves goes
    with the change or not at all (M02 §3)."""
    events.publish_in_transaction(
        ctx,
        "academics.course.terms_removing",
        {
            "course_id": course_id,
            "program_id": program_id,
            "term_ids": term_ids,
            "removed": sorted(removed),
        },
    )
