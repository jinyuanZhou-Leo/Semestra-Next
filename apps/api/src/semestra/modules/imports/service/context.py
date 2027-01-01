"""What building and validating import items needs to know (M08)."""

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from semestra.core.context import SyncCtx
from semestra.core.when import nearest_day
from semestra.modules.academics import service as academics
from semestra.modules.academics.schemas import Course
from semestra.modules.grading import service as grading
from semestra.modules.imports import build, dates, deps
from semestra.modules.imports.models import ImportsItem, ImportsSession
from semestra.modules.imports.schemas import (
    SessionTarget,
)
from semestra.modules.imports.sources import read_mode
from semestra.modules.imports.validate import (
    ExistingAssessment,
    ValidationContext,
    summarize,
    validate,
)

# A course patch compares each field it can change with the course's own value.
if _unread := set(build.PATCHABLE) - set(Course.model_fields):
    raise RuntimeError(f"course patch fields the course does not have: {sorted(_unread)}")


def target_of(row: ImportsSession) -> SessionTarget:
    return SessionTarget.model_validate(row.target)


def _term_dates(ctx: SyncCtx, target: SessionTarget) -> dates.TermDates | None:
    if target.kind == "term_wizard" and target.term_id is None:
        # The term does not exist yet: plain weeks from the wizard's dates (no breaks known).
        if target.start_date and target.end_date:
            return dates.TermDates(
                start := nearest_day(target.start_date),
                end := nearest_day(target.end_date),
                dates.plain_weeks(start, end),
            )
        return None
    if target.term_id is None:
        return None
    term = academics.get_term_row(ctx, target.term_id)
    return term_dates_of(ctx, term)


def term_dates_of(ctx: SyncCtx, term: Any) -> dates.TermDates:
    return terms_dates(ctx, [term])[term.id]


def terms_dates(ctx: SyncCtx, terms: Sequence[Any]) -> dict[str, dates.TermDates]:
    """Each term's dates and weeks, by id (the user's first day of the week read once)."""
    start = academics.week_start(ctx)
    return {
        term.id: dates.TermDates(
            term.start_date,
            term.end_date,
            [
                dates.TermWeekSpan(w.number, w.start_date, w.end_date, w.break_ is not None)
                for w in academics.term_weeks(term, start)
            ],
            [
                (date.fromisoformat(b["start_date"]), date.fromisoformat(b["end_date"]))
                for b in term.breaks
            ],
        )
        for term in terms
    }


def _existing_assessments(
    rows: Mapping[str, Sequence[grading.CourseAssessment]],
) -> dict[str, dict[str, ExistingAssessment]]:
    """The courses' assessments by normalised title (the plain list: no gradebook maths, which
    every review edit would otherwise pay for). Of two with one title, one that can still be
    bound to a platform assignment is kept."""
    out: dict[str, dict[str, ExistingAssessment]] = {}
    for course_id, found in rows.items():
        titles: dict[str, ExistingAssessment] = {}
        for a in found:
            each = ExistingAssessment(a.id, a.title, a.source_kind != "lms")
            key = build.norm_title(a.title)
            if key not in titles or (each.bindable and not titles[key].bindable):
                titles[key] = each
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
            fields=c.model_dump(mode="json", include=set(build.PATCHABLE)),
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
            course_id: set(titles)
            for course_id, titles in _existing_assessments(
                grading.course_assessments(ctx, ids)
            ).items()
        },
        categories={
            course_id or "": grading.course_categories(ctx, row.program_id, course_id)
            for course_id in [None, *ids]
        },
        source_kind=row.source_kind,
        today=(
            academics.program_today(ctx, academics.get_program_row(ctx, row.program_id))
            if (mode := read_mode(row.source_meta)) and mode.dates_only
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
    # Read for all the courses at once: an edit checks the whole session again (M08 §4).
    courses = academics.program_courses(ctx, row.program_id)
    course_terms = {c.id: list(c.term_ids) for c in courses if c.id in course_ids}
    term_ids = {t for terms in course_terms.values() for t in terms}
    term_ids |= {str(t) for i in items if i.type == "course" for t in i.data.get("term_ids") or []}
    terms = terms_dates(
        ctx,
        [
            t
            for t in academics.program_terms(ctx, row.program_id)
            if t.id in term_ids - {target.term_id}
        ],
    )
    term = _term_dates(ctx, target)
    if term is not None and target.term_id is not None:
        terms[target.term_id] = term
    assessments = grading.course_assessments(ctx, list(course_terms))
    return ValidationContext(
        target_kind=target.kind,
        target_term_id=target.term_id,
        existing_assessments=_existing_assessments(assessments),
        existing_weights={
            course_id: [a.weight for a in found if not a.dropped]
            for course_id, found in assessments.items()
        },
        course_term_counts={c: len(t) for c, t in course_terms.items()},
        target_term=term,
        course_terms=course_terms,
        terms=terms,
        missing_courses=frozenset(set(course_ids) - {c.id for c in courses}),
    )


def revalidate(ctx: SyncCtx, row: ImportsSession, items: Sequence[ImportsItem]) -> None:
    totals = validate(items, _validation_context(ctx, row, items))
    row.summary = {**summarize(items), **totals}
    row.updated_at = ctx.now
    ctx.db.flush()
