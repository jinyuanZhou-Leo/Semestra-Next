"""What building and validating import items needs to know (M08)."""

from collections.abc import Sequence
from datetime import date
from typing import Any

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.imports import build, dates, deps
from semestra.modules.imports.models import ImportsItem, ImportsSession
from semestra.modules.imports.schemas import (
    SessionTarget,
)
from semestra.modules.imports.validate import (
    ExistingAssessment,
    ValidationContext,
    summarize,
    validate,
)


def target_of(row: ImportsSession) -> SessionTarget:
    return SessionTarget.model_validate(row.target)


def _term_dates(ctx: SyncCtx, target: SessionTarget) -> dates.TermDates | None:
    if target.kind == "term_wizard" and target.term_id is None:
        # The term does not exist yet: plain weeks from the wizard's dates (no breaks known).
        if target.start_date and target.end_date:
            return dates.TermDates(
                target.start_date,
                target.end_date,
                dates.plain_weeks(target.start_date, target.end_date),
            )
        return None
    if target.term_id is None:
        return None
    term = academics.get_term_row(ctx, target.term_id)
    return term_dates_of(ctx, term)


def term_dates_of(ctx: SyncCtx, term: Any) -> dates.TermDates:
    weeks = academics.weeks_of(ctx, term)
    return dates.TermDates(
        term.start_date,
        term.end_date,
        [
            dates.TermWeekSpan(w.number, w.start_date, w.end_date, w.break_ is not None)
            for w in weeks
        ],
        [
            (date.fromisoformat(b["start_date"]), date.fromisoformat(b["end_date"]))
            for b in term.breaks
        ],
    )


def _existing_assessments(
    ctx: SyncCtx, course_ids: Sequence[str]
) -> dict[str, dict[str, ExistingAssessment]]:
    """The courses' assessments by normalised title (the plain list: no gradebook maths, which
    every review edit would otherwise pay for). Of two with one title, one that can still be
    bound to a platform assignment is kept."""
    if not course_ids or not deps.has_capability("grading.assessment.list"):
        return {}
    out: dict[str, dict[str, ExistingAssessment]] = {}
    for course_id in course_ids:
        try:
            page = deps.call(ctx, "grading.assessment.list", {"course_id": course_id, "limit": 500})
        except AppError:
            continue
        titles: dict[str, ExistingAssessment] = {}
        for a in page.get("items", []):
            found = ExistingAssessment(a["id"], a["title"], a.get("source_kind") != "lms")
            key = build.norm_title(a["title"])
            if key not in titles or (found.bindable and not titles[key].bindable):
                titles[key] = found
        out[course_id] = titles
    return out


def build_context(ctx: SyncCtx, row: ImportsSession) -> build.BuildContext:
    target = target_of(row)
    courses = academics.program_courses(ctx, row.program_id)
    existing = [
        build.ExistingCourse(
            id=c.id,
            code=c.code,
            title=c.title,
            fields={
                "code": c.code,
                "title": c.title,
                "credits": c.credits,
                "instructors": [i.model_dump(mode="json") for i in c.instructors],
                "description": c.description,
                "website_url": c.website_url,
            },
            term_ids=c.term_ids,
        )
        for c in courses
    ]
    type_codes: list[str] = []
    if deps.has_capability("schedule.event_type.list"):
        types = deps.call(ctx, "schedule.event_type.list", {"program_id": row.program_id})
        type_codes = [t["code"] for t in types.get("items", [])]
    ids = [target.course_id] if target.course_id else [c.id for c in courses]
    return build.BuildContext(
        target_kind=target.kind,
        target_course_id=target.course_id,
        term=_term_dates(ctx, target),
        courses=existing,
        type_codes=type_codes,
        existing_assessments={
            course_id: set(titles) for course_id, titles in _existing_assessments(ctx, ids).items()
        },
        categories={
            course_id or "": grading.course_categories(ctx, row.program_id, course_id)
            for course_id in [None, *ids]
        },
        source_kind=row.source_kind,
        today=(
            academics.program_today(ctx, academics.get_program_row(ctx, row.program_id))
            if row.source_meta.get("only") == "dates"
            else None
        ),
        term_id=target.term_id
        or next((c.end_term_id for c in courses if c.id == target.course_id), None),
    )


def _validation_context(
    ctx: SyncCtx, row: ImportsSession, items: Sequence[ImportsItem]
) -> ValidationContext:
    target = target_of(row)
    course_ids = sorted(
        {
            str(i.data.get("course_ref", "")).removeprefix("course:")
            for i in items
            if str(i.data.get("course_ref", "")).startswith("course:")
        }
    )
    course_terms: dict[str, list[str]] = {}
    for course_id in course_ids:
        try:
            course = academics.course_out(ctx, academics.get_course_row(ctx, course_id))
        except AppError:
            continue
        course_terms[course_id] = list(course.term_ids)
    term_ids = {t for terms in course_terms.values() for t in terms}
    term_ids |= {str(t) for i in items if i.type == "course" for t in i.data.get("term_ids") or []}
    terms: dict[str, dates.TermDates] = {}
    for term_id in sorted(term_ids - {target.term_id}):
        try:
            terms[term_id] = term_dates_of(ctx, academics.get_term_row(ctx, term_id))
        except AppError:
            continue
    term = _term_dates(ctx, target)
    if term is not None and target.term_id is not None:
        terms[target.term_id] = term
    return ValidationContext(
        target_kind=target.kind,
        target_term_id=target.term_id,
        existing_assessments=_existing_assessments(ctx, course_ids),
        existing_weights=grading.counted_weights(ctx, course_ids),
        course_term_counts={c: len(t) for c, t in course_terms.items()},
        target_term=term,
        course_terms=course_terms,
        terms=terms,
    )


def revalidate(ctx: SyncCtx, row: ImportsSession, items: Sequence[ImportsItem]) -> None:
    totals = validate(items, _validation_context(ctx, row, items))
    row.summary = {**summarize(items), **totals}
    row.updated_at = ctx.now
    ctx.db.flush()
