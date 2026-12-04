"""Assessments: create, change, reorder, find, deadlines (M03)."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from difflib import SequenceMatcher
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from semestra.core.context import Ctx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import rules as academic_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.grading import models
from semestra.modules.grading.engine import split_weight
from semestra.modules.grading.schemas import (
    PERCENT_MAX,
    Assessment,
    AssessmentCandidate,
    AssessmentCandidates,
    AssessmentCreateManyResult,
    AssessmentDeleteManyInput,
    AssessmentFields,
    AssessmentFindInput,
    AssessmentListInput,
    AssessmentPage,
    AssessmentUpdateInput,
    AssessmentUpdateManyInput,
    AssessmentUpdateManyResult,
    CategoryRef,
    SkippedAssessment,
    UpcomingAssessments,
    UpcomingInput,
)
from semestra.modules.grading.service.categories import get_category
from semestra.modules.grading.service.common import reject_nulls
from semestra.modules.grading.service.courses import course_and_program, ensure_course_setup

END_OF_DAY = time(23, 59)
"""When a deadline with only a date is due: the end of that day."""


def due_instant(due_date: date | None, due_time: time | None, tz: str) -> datetime | None:
    """The moment a deadline falls on in the Program's zone now (UTC): what is sorted and
    compared with the clock. Derived, never stored (M03 §2)."""
    if due_date is None:
        return None
    return datetime.combine(due_date, due_time or END_OF_DAY, tzinfo=ZoneInfo(tz)).astimezone(UTC)


def assessment_out(row: models.GradingAssessment, tz: str) -> Assessment:
    status = "graded" if row.score_percentage is not None else "pending"
    return Assessment.model_validate(
        {
            **{c.key: getattr(row, c.key) for c in row.__table__.columns},
            "due_at": due_instant(row.due_date, row.due_time, tz),
            "status": status,
        }
    )


async def assessment_rows(
    ctx: Ctx, course_ids: Sequence[str]
) -> dict[str, list[models.GradingAssessment]]:
    out: dict[str, list[models.GradingAssessment]] = defaultdict(list)
    if not course_ids:
        return out
    rows = (
        await ctx.db.scalars(
            select(models.GradingAssessment)
            .where(
                models.GradingAssessment.user_id == ctx.user_id,
                models.GradingAssessment.course_id.in_(course_ids),
            )
            .order_by(models.GradingAssessment.position, models.GradingAssessment.created_at)
        )
    ).all()
    for row in rows:
        out[row.course_id].append(row)
    return out


async def scored_counts(ctx: Ctx, course_ids: Sequence[str]) -> dict[str, tuple[int, int]]:
    """Per course, its undropped assessments with and without a score (other modules: Sem's
    suggested questions)."""
    out: dict[str, tuple[int, int]] = {}
    for course_id, rows in (await assessment_rows(ctx, course_ids)).items():
        kept = [r for r in rows if not r.dropped]
        scored = sum(1 for r in kept if r.score_percentage is not None)
        out[course_id] = (scored, len(kept) - scored)
    return out


async def counted_weights(ctx: Ctx, course_ids: Sequence[str]) -> dict[str, list[float]]:
    """Per course, the weights of its counted (not dropped) assessments: what an import adds to
    is checked against them (M08 shows the total on the course)."""
    rows = await assessment_rows(ctx, course_ids)
    return {cid: [r.weight for r in found if not r.dropped] for cid, found in rows.items()}


async def find_assessment_rows(
    ctx: Ctx, assessment_ids: Sequence[str]
) -> dict[str, models.GradingAssessment]:
    """The ctx user's assessments with these ids, in one query; missing ones are left out (for
    other modules: M05 keeps its tasks in sync)."""
    if not assessment_ids:
        return {}
    rows = await ctx.db.scalars(
        select(models.GradingAssessment).where(
            models.GradingAssessment.user_id == ctx.user_id,
            models.GradingAssessment.id.in_(assessment_ids),
        )
    )
    return {r.id: r for r in rows}


async def _get_assessment(ctx: Ctx, assessment_id: str) -> models.GradingAssessment:
    row = await ctx.db.get(models.GradingAssessment, assessment_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("assessment", assessment_id)
    return row


def _resolve_due(
    tz: str, due_at: datetime | None, due_date: date | None, due_time: time | None
) -> tuple[date | None, time | None]:
    """The stored deadline: a date and an optional time in the Program's zone (M03 §2). An exact
    moment (`due_at`, an import's) is read in the Program's zone once, here."""
    if due_at is not None:
        aware = due_at if due_at.tzinfo is not None else due_at.replace(tzinfo=ZoneInfo(tz))
        local = aware.astimezone(ZoneInfo(tz))
        return local.date(), local.time().replace(second=0, microsecond=0, tzinfo=None)
    if due_date is None:
        return None, None
    return due_date, due_time.replace(second=0, microsecond=0) if due_time else None


async def _check_category(ctx: Ctx, course_id: str, category_id: str | None) -> None:
    if category_id is None:
        return
    row = await get_category(ctx, category_id)
    if row.course_id != course_id:
        raise not_found("category", category_id)


def _score_fields(
    earned: float | None, possible: float | None, percentage: float | None
) -> tuple[float | None, float | None, float | None]:
    """(score_percentage, points_earned, points_possible) as stored."""
    if earned is not None:
        if possible is None:
            raise AppError("grading.points_invalid", 422, reason="points_possible_missing")
        derived = earned / possible * 100
        if derived > PERCENT_MAX:  # the same bound the percentage field itself enforces
            raise AppError("grading.points_invalid", 422, reason="percentage_out_of_range")
        return derived, earned, possible
    return percentage, None, possible if percentage is None else None


async def _next_position(ctx: Ctx, course_id: str) -> int:
    last = await ctx.db.scalar(
        select(func.max(models.GradingAssessment.position)).where(
            models.GradingAssessment.user_id == ctx.user_id,
            models.GradingAssessment.course_id == course_id,
        )
    )
    return (last + 1) if last is not None else 0


def _new_assessment(
    ctx: Ctx, course_id: str, tz: str, fields: AssessmentFields, position: int
) -> models.GradingAssessment:
    due_date, due_time = _resolve_due(tz, fields.due_at, fields.due_date, fields.due_time)
    percentage, earned, possible = _score_fields(
        fields.points_earned, fields.points_possible, fields.score_percentage
    )
    return models.GradingAssessment(
        id=new_id(),
        user_id=ctx.user_id,
        course_id=course_id,
        category_id=fields.category_id,
        title=fields.title.strip(),
        due_date=due_date,
        due_time=due_time,
        weight=fields.weight,
        score_percentage=percentage,
        points_earned=earned,
        points_possible=possible,
        dropped=fields.dropped,
        note=fields.note,
        source_kind=fields.source_kind,
        source_ref=fields.source_ref,
        position=position,
        created_at=ctx.now,
        updated_at=ctx.now,
    )


async def _announce(
    ctx: Ctx,
    kind: str,
    rows: Sequence[models.GradingAssessment],
    program_id: str,
    changed: Sequence[str],
) -> None:
    """One event for a change to assessments of one course, however many: subscribers handle
    `assessment_ids` as a batch."""
    await _publish(
        ctx,
        f"grading.assessment.{kind}",
        {
            "assessment_ids": [r.id for r in rows],
            "course_id": rows[0].course_id,
            "program_id": program_id,
            "changed": list(changed),
        },
    )


async def _publish(ctx: Ctx, event_type: str, data: dict[str, Any]) -> None:
    """In the transaction first (M05 keeps "a dated assessment has exactly one task" there, so
    it holds at commit), then after it."""
    await events.publish_in_transaction(ctx, event_type, data)
    await events.publish(ctx, event_type, data)


async def create_assessments(
    ctx: Ctx, course_id: str, items: Sequence[AssessmentFields], *, dedupe: bool
) -> AssessmentCreateManyResult:
    course, program = await course_and_program(ctx, course_id)
    await ensure_course_setup(ctx, course.id, program.id)
    for item in items:
        await _check_category(ctx, course.id, item.category_id)
    known: dict[tuple[str, str], str] = {}
    if dedupe:
        existing = (
            await ctx.db.execute(
                select(
                    models.GradingAssessment.source_kind,
                    models.GradingAssessment.source_ref,
                    models.GradingAssessment.id,
                ).where(
                    models.GradingAssessment.user_id == ctx.user_id,
                    models.GradingAssessment.course_id == course.id,
                    models.GradingAssessment.source_ref.is_not(None),
                )
            )
        ).all()
        known = {(kind, ref): aid for kind, ref, aid in existing if kind and ref}
    position = await _next_position(ctx, course.id)
    created: list[models.GradingAssessment] = []
    skipped: list[SkippedAssessment] = []
    for item in items:
        if item.source_kind and item.source_ref and (item.source_kind, item.source_ref) in known:
            skipped.append(
                SkippedAssessment(
                    source_kind=item.source_kind,
                    source_ref=item.source_ref,
                    assessment_id=known[(item.source_kind, item.source_ref)],
                )
            )
            continue
        row = _new_assessment(ctx, course.id, program.timezone, item, position)
        position += 1
        ctx.db.add(row)
        created.append(row)
        if item.source_kind and item.source_ref:
            known[(item.source_kind, item.source_ref)] = row.id
    await ctx.db.flush()
    if created:
        dated = any(r.due_date is not None for r in created)
        await _announce(ctx, "created", created, program.id, ["due_date"] if dated else [])
    return AssessmentCreateManyResult(
        created=[assessment_out(r, program.timezone) for r in created], skipped=skipped
    )


def _plain(value: Any) -> Any:
    return value.isoformat() if isinstance(value, date | time | datetime) else value


async def preview_assessment_update(ctx: Ctx, inp: AssessmentUpdateInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): the assessment, its course, each sent field
    as before → after, and a link to the course's grades page."""
    row = await _get_assessment(ctx, inp.assessment_id)
    course, program = await course_and_program(ctx, row.course_id)
    # Before-values as the user sees them: the deadline as a local date and time.
    current = assessment_out(row, program.timezone)
    changes: list[dict[str, Any]] = []
    for field in sorted(inp.model_fields_set - {"assessment_id"}):
        after = getattr(inp, field)
        before = getattr(current, field, None)
        if field == "category_id":
            # Categories by name, never their ids.
            changes.append(
                {
                    "field": "category",
                    "before": await _category_name(ctx, before),
                    "after": await _category_name(ctx, after),
                }
            )
            continue
        changes.append({"field": field, "before": _plain(before), "after": _plain(after)})
    label = f"{course.code} {course.title}" if course.code else course.title
    return {
        "target": f"{row.title} · {label}",
        "changes": changes,
        "link": {"to": f"/p/{program.id}/c/{course.id}/grades", "page": "grades"},
    }


async def _category_name(ctx: Ctx, category_id: str | None) -> str | None:
    if category_id is None:
        return None
    row = await ctx.db.get(models.GradingCategory, category_id)
    return row.name if row is not None and row.user_id == ctx.user_id else None


async def preview_category_delete(ctx: Ctx, inp: CategoryRef) -> dict[str, Any]:
    """How many assessments lose their category (they stay, without one)."""
    row = await get_category(ctx, inp.category_id)
    course, _ = await course_and_program(ctx, row.course_id)
    label = f"{course.code} {course.title}" if course.code else course.title
    rows = (await assessment_rows(ctx, [row.course_id]))[row.course_id]
    titles = [a.title for a in rows if a.category_id == row.id]
    changes: list[dict[str, Any]] = []
    if titles:
        changes.append({"field": "uncategorized", "after": titles[:10], "count": len(titles)})
    return {"target": f"{row.name} · {label}", "changes": changes}


async def update_assessment(ctx: Ctx, inp: AssessmentUpdateInput) -> Assessment:
    row = await _get_assessment(ctx, inp.assessment_id)
    course, program = await course_and_program(ctx, row.course_id)
    tz = program.timezone
    sent = inp.model_fields_set - {"assessment_id"}
    reject_nulls(inp, {"title", "weight", "dropped"})
    before = {
        k: getattr(row, k)
        for k in (
            "title",
            "category_id",
            "due_date",
            "due_time",
            "weight",
            "score_percentage",
            "points_earned",
            "points_possible",
            "dropped",
            "note",
        )
    }
    if "category_id" in sent:
        await _check_category(ctx, course.id, inp.category_id)
        row.category_id = inp.category_id
    if "title" in sent and inp.title is not None:
        row.title = inp.title.strip()
    if "weight" in sent and inp.weight is not None:
        row.weight = inp.weight
    if "dropped" in sent and inp.dropped is not None:
        row.dropped = inp.dropped
    if "note" in sent:
        row.note = inp.note

    if sent & {"due_at", "due_date", "due_time"}:
        row.due_date, row.due_time = _updated_due(row, inp, sent, tz)

    if sent & {"score_percentage", "points_earned", "points_possible"}:
        row.score_percentage, row.points_earned, row.points_possible = _updated_score(
            row, inp, sent
        )
    row.updated_at = ctx.now
    await ctx.db.flush()
    changed = [k for k, v in before.items() if getattr(row, k) != v]
    if changed:
        await _announce(ctx, "updated", [row], program.id, changed)
    return assessment_out(row, tz)


def _updated_score(
    row: models.GradingAssessment, inp: AssessmentUpdateInput, sent: set[str]
) -> tuple[float | None, float | None, float | None]:
    """A score is a percentage or points, never both at once: a percentage sent together with
    points (or points possible alone, for a score that is a plain percentage) is refused rather
    than guessed at."""
    points_sent = sent & {"points_earned", "points_possible"}
    if "score_percentage" in sent and inp.score_percentage is not None and points_sent:
        raise AppError("grading.points_invalid", 422, reason="conflicting_score")
    if "score_percentage" in sent and inp.score_percentage is None:
        # null clears the score; points possible sent with it is kept for the next score.
        if "points_earned" in sent and inp.points_earned is not None:
            raise AppError("grading.points_invalid", 422, reason="conflicting_score")
        possible = inp.points_possible if "points_possible" in sent else row.points_possible
        return _score_fields(None, possible, None)
    if "score_percentage" in sent and not points_sent:
        # A percentage replaces any points score.
        return _score_fields(None, row.points_possible, inp.score_percentage)
    earned = inp.points_earned if "points_earned" in sent else row.points_earned
    possible = inp.points_possible if "points_possible" in sent else row.points_possible
    if "points_earned" in sent and earned is None:
        return _score_fields(None, possible, None)  # points_earned: null clears the score
    if earned is None and row.score_percentage is not None:
        raise AppError("grading.points_invalid", 422, reason="conflicting_score")
    return _score_fields(earned, possible, None)


def _updated_due(
    row: models.GradingAssessment, inp: AssessmentUpdateInput, sent: set[str], tz: str
) -> tuple[date | None, time | None]:
    if "due_at" in sent and inp.due_at is not None:
        return _resolve_due(tz, inp.due_at, None, None)
    if "due_at" in sent and not sent & {"due_date", "due_time"}:
        return None, None  # due_at: null on its own clears the deadline
    day = inp.due_date if "due_date" in sent else row.due_date
    clock = inp.due_time if "due_time" in sent else row.due_time
    return _resolve_due(tz, None, day, clock)


async def set_source(
    ctx: Ctx, assessment_id: str, source: tuple[str, str] | None
) -> models.GradingAssessment:
    """Says where an existing assessment comes from, or that it comes from nowhere (`None`): M09
    binds one made by hand to a platform assignment and unbinds it. Only the source changes; the
    platform's differing values come as reviewed updates. An assessment holds one item of a
    source kind, and an item one assessment of the course (`grading.source_conflict`)."""
    row = await _get_assessment(ctx, assessment_id)
    kind, ref = source if source is not None else (None, None)
    if (row.source_kind, row.source_ref) == (kind, ref):
        return row
    if kind is not None and ref is not None:
        if row.source_kind == kind and row.source_ref is not None:
            # From another item of that source already (another platform assignment).
            raise AppError("grading.source_conflict", 409, assessment_id=row.id)
        taken = await ctx.db.scalar(
            select(models.GradingAssessment.id).where(
                models.GradingAssessment.user_id == ctx.user_id,
                models.GradingAssessment.course_id == row.course_id,
                models.GradingAssessment.source_kind == kind,
                models.GradingAssessment.source_ref == ref,
            )
        )
        if taken is not None:
            raise AppError("grading.source_conflict", 409, assessment_id=taken)
    row.source_kind, row.source_ref = kind, ref
    row.updated_at = ctx.now
    await ctx.db.flush()
    course = await academics.get_course_row(ctx, row.course_id)
    await _announce(ctx, "updated", [row], course.program_id, ["source"])
    return row


async def delete_assessment(ctx: Ctx, assessment_id: str) -> None:
    row = await _get_assessment(ctx, assessment_id)
    course = await academics.get_course_row(ctx, row.course_id)
    await _delete(ctx, [row], course.program_id)


async def _delete(ctx: Ctx, rows: Sequence[models.GradingAssessment], program_id: str) -> None:
    """Deletes assessments of one course, announced once: `deleting` in the transaction (their
    tasks and LMS refs go with them), `deleted` after it."""
    data = {
        "assessment_ids": [r.id for r in rows],
        "course_id": rows[0].course_id,
        "program_id": program_id,
    }
    await events.publish_in_transaction(ctx, "grading.assessment.deleting", data)
    for row in rows:
        await ctx.db.delete(row)
    await ctx.db.flush()
    await events.publish(ctx, "grading.assessment.deleted", {**data, "changed": []})


async def _course_assessments(
    ctx: Ctx, course_id: str, assessment_ids: Sequence[str]
) -> list[models.GradingAssessment]:
    """These assessments, in the order given; all of them must be the course's (batch changes
    are all or nothing)."""
    found = await find_assessment_rows(ctx, assessment_ids)
    rows: list[models.GradingAssessment] = []
    for assessment_id in dict.fromkeys(assessment_ids):
        row = found.get(assessment_id)
        if row is None or row.course_id != course_id:
            raise not_found("assessment", assessment_id)
        rows.append(row)
    return rows


def _titles(rows: Sequence[models.GradingAssessment]) -> str:
    return ", ".join(r.title for r in rows[:3]) + (" …" if len(rows) > 3 else "")


def _shares(
    rows: Sequence[models.GradingAssessment], inp: AssessmentUpdateManyInput
) -> list[float | None]:
    """Each row's share of `total_weight` (None: its weight stays). The total is split among the
    rows that count once the change is made, since dropped ones are left out of the course grade;
    among all of them when none count."""
    if inp.total_weight is None:
        return [None] * len(rows)
    counted = [
        i for i, r in enumerate(rows) if not (r.dropped if inp.dropped is None else inp.dropped)
    ] or list(range(len(rows)))
    shares = dict(zip(counted, split_weight(inp.total_weight, len(counted)), strict=True))
    return [shares.get(i) for i in range(len(rows))]


async def preview_assessments_update(ctx: Ctx, inp: AssessmentUpdateManyInput) -> dict[str, Any]:
    """Each sent field with the values it replaces (distinct, by name for categories)."""
    reject_nulls(inp, {"weight", "total_weight", "dropped"})
    rows = await _course_assessments(ctx, inp.course_id, inp.assessment_ids)
    course, program = await course_and_program(ctx, inp.course_id)
    changes: list[dict[str, Any]] = []
    for field in sorted(inp.model_fields_set - {"course_id", "assessment_ids"}):
        if field == "total_weight":
            # The new shares, shown like `weight` (they differ by 0.01 at most).
            split = [(r, w) for r, w in zip(rows, _shares(rows, inp), strict=True) if w is not None]
            after: Any = list(dict.fromkeys(w for _, w in split))
            before = list(dict.fromkeys(r.weight for r, _ in split))
            changes.append(
                {
                    "field": "weight",
                    "before": before[0] if len(before) == 1 else before,
                    "after": after[0] if len(after) == 1 else after,
                }
            )
            continue
        before = list(dict.fromkeys(getattr(r, field) for r in rows))
        after = getattr(inp, field)
        if field == "category_id":
            before = [await _category_name(ctx, c) for c in before]
            after = await _category_name(ctx, after)
            field = "category"
        changes.append(
            {"field": field, "before": before[0] if len(before) == 1 else before, "after": after}
        )
    label = f"{course.code} {course.title}" if course.code else course.title
    return {
        "target": f"{_titles(rows)} · {label}",
        "changes": changes,
        "link": {"to": f"/p/{program.id}/c/{course.id}/grades", "page": "grades"},
    }


async def update_assessments(
    ctx: Ctx, inp: AssessmentUpdateManyInput
) -> AssessmentUpdateManyResult:
    """The same change for several assessments of one course, all or none: read once, changed
    in memory, written in one flush and announced as one event."""
    reject_nulls(inp, {"weight", "total_weight", "dropped"})
    sent = inp.model_fields_set
    rows = await _course_assessments(ctx, inp.course_id, inp.assessment_ids)
    _, program = await course_and_program(ctx, inp.course_id)
    if "category_id" in sent:
        await _check_category(ctx, inp.course_id, inp.category_id)
    common: dict[str, Any] = {
        k: getattr(inp, k) for k in ("category_id", "weight", "dropped") if k in sent
    }
    touched: list[models.GradingAssessment] = []
    changed: set[str] = set()
    for row, share in zip(rows, _shares(rows, inp), strict=True):
        values = common if share is None else {**common, "weight": share}
        diff = [k for k, v in values.items() if getattr(row, k) != v]
        for k in diff:
            setattr(row, k, values[k])
        if diff:
            row.updated_at = ctx.now
            touched.append(row)
            changed.update(diff)
    if touched:
        await ctx.db.flush()
        order = ("category_id", "weight", "dropped")
        await _announce(ctx, "updated", touched, program.id, [k for k in order if k in changed])
    return AssessmentUpdateManyResult(updated=[assessment_out(r, program.timezone) for r in rows])


async def preview_assessments_delete(ctx: Ctx, inp: AssessmentDeleteManyInput) -> dict[str, Any]:
    """The assessments that go, with their scores."""
    rows = await _course_assessments(ctx, inp.course_id, inp.assessment_ids)
    course, _ = await course_and_program(ctx, inp.course_id)
    label = f"{course.code} {course.title}" if course.code else course.title
    titles = [r.title for r in rows]
    scored = sum(r.score_percentage is not None for r in rows)
    changes: list[dict[str, Any]] = [
        {"field": "assessments", "before": titles[:10], "after": None, "count": len(titles)},
        {"field": "weight", "before": sum(r.weight for r in rows), "after": None},
    ]
    if scored:
        changes.append({"field": "scores", "before": scored, "after": None})
    return {"target": f"{_titles(rows)} · {label}", "changes": changes}


async def delete_assessments(ctx: Ctx, inp: AssessmentDeleteManyInput) -> None:
    """Deletes several assessments of one course, all or none."""
    rows = await _course_assessments(ctx, inp.course_id, inp.assessment_ids)
    course = await academics.get_course_row(ctx, inp.course_id)
    await _delete(ctx, rows, course.program_id)


async def list_assessments(ctx: Ctx, inp: AssessmentListInput) -> AssessmentPage:
    _, program = await course_and_program(ctx, inp.course_id)
    rows = (await assessment_rows(ctx, [inp.course_id]))[inp.course_id]
    outs = [assessment_out(r, program.timezone) for r in rows]
    if inp.status is not None:
        outs = [a for a in outs if a.status == inp.status]
    offset = int(inp.cursor) if inp.cursor and inp.cursor.isdigit() else 0
    page = outs[offset : offset + inp.limit]
    more = offset + inp.limit < len(outs)
    return AssessmentPage(items=page, next_cursor=str(offset + inp.limit) if more else None)


def _normalize(text: str | None) -> str:
    return "".join((text or "").casefold().split())


def title_score(query: str, title: str) -> float:
    """How well `query` names an assessment title, 0 to 1 (case and spaces ignored)."""
    q, t = _normalize(query), _normalize(title)
    if not q or not t:
        return 0.0
    if q == t:
        return 1.0
    if t.startswith(q):
        return 0.9
    if q in t:
        return 0.8
    words = query.casefold().split()
    title_words = title.casefold().split()
    if words and all(any(tw.startswith(w) for tw in title_words) for w in words):
        return 0.85
    return round(0.6 * SequenceMatcher(None, q, t).ratio(), 3)


async def find_assessments(ctx: Ctx, inp: AssessmentFindInput) -> AssessmentCandidates:
    scope = ctx.scope
    names: dict[str, tuple[str | None, str]] = {}  # course id → (code, title)
    current: set[str] = set()  # courses of each searched Program's current term
    zones: dict[str, str] = {}  # course id → its Program's time zone
    if inp.course_id is not None:
        row = await academics.get_course_row(ctx, inp.course_id)
        course = await academics.course_out(ctx, row)
        names[course.id] = (course.code, course.title)
        program = await academics.get_program_row(ctx, course.program_id)
        zones[course.id] = program.timezone
        if await _current_term_id(ctx, program) in course.term_ids:
            current.add(course.id)
    else:
        program_id = inp.program_id or (scope.program_id if scope else None)
        program_ids = (
            [program_id]
            if program_id is not None
            else [p.id for p in await academics.list_programs(ctx)]
        )
        for pid in program_ids:
            program = await academics.get_program_row(ctx, pid)
            all_courses = await academics.program_courses(ctx, program.id)
            names |= {c.id: (c.code, c.title) for c in all_courses}
            zones |= dict.fromkeys((c.id for c in all_courses), program.timezone)
            term_id = await _current_term_id(ctx, program)
            current |= {c.id for c in all_courses if term_id in c.term_ids}
    rows_by_course = await assessment_rows(ctx, list(names))
    scored: list[tuple[float, models.GradingAssessment]] = []
    for course_id, rows in rows_by_course.items():
        for row in rows:
            score = title_score(inp.query, row.title)
            if score >= 0.35:
                scored.append((score + (0.05 if course_id in current else 0.0), row))
    # Ties: the current term first, then the deadline nearest to now, past or future: a deadline
    # that just passed beats one months away, which suits "the midterm" asked about either side
    # of it; the current-term boost above already keeps an old term's same-named assessment below.
    scored.sort(
        key=lambda pair: (
            -pair[0],
            pair[1].course_id not in current,
            abs((due - ctx.now).total_seconds())
            if (due := due_instant(pair[1].due_date, pair[1].due_time, zones[pair[1].course_id]))
            else float("inf"),
            pair[1].title,
        )
    )
    top = scored[: inp.limit]
    category_ids = {r.category_id for _, r in top if r.category_id}
    categories: dict[str, str] = {}
    if category_ids:
        rows = await ctx.db.execute(
            select(models.GradingCategory.id, models.GradingCategory.name).where(
                models.GradingCategory.user_id == ctx.user_id,
                models.GradingCategory.id.in_(category_ids),
            )
        )
        categories = {cid: name for cid, name in rows}
    return AssessmentCandidates(
        items=[
            AssessmentCandidate(
                id=r.id,
                course_id=r.course_id,
                course_code=names[r.course_id][0],
                course_title=names[r.course_id][1],
                in_current_term=r.course_id in current,
                title=r.title,
                category_id=r.category_id,
                category_name=categories.get(r.category_id) if r.category_id else None,
                due_at=due_instant(r.due_date, r.due_time, zones[r.course_id]),
                weight=r.weight,
                score_percentage=r.score_percentage,
                score=round(min(1.0, s), 3),
            )
            for s, r in top
        ]
    )


async def _current_term_id(ctx: Ctx, program: AcademicsProgram) -> str | None:
    """The term the conversation is in when it belongs to this Program, else the current one."""
    scope = ctx.scope
    if scope and scope.program_id == program.id and scope.term_id:
        return scope.term_id
    term = academic_rules.current_term(
        await academics.program_terms(ctx, program.id), academics.program_today(ctx, program)
    )
    return term.id if term else None


async def upcoming_assessments(ctx: Ctx, inp: UpcomingInput) -> UpcomingAssessments:
    """Ungraded, undropped assessments still to come, soonest first, for a Program, one of its
    terms or one course: the "upcoming" card in one request. A past one waits for its grade; it
    is not upcoming (and whether it was handed in is its to-do's business)."""
    program = await academics.get_program_row(ctx, inp.program_id)
    tz = ZoneInfo(program.timezone)
    allowed = {c.id for c in await academics.program_courses(ctx, program.id, inp.term_id)}
    wanted = [inp.course_id] if inp.course_id is not None else sorted(allowed)
    wanted = [c for c in wanted if c in allowed]
    if not wanted:
        return UpcomingAssessments(items=[])
    rows = (
        await ctx.db.scalars(
            select(models.GradingAssessment).where(
                models.GradingAssessment.user_id == ctx.user_id,
                models.GradingAssessment.course_id.in_(wanted),
                models.GradingAssessment.dropped.is_(False),
                models.GradingAssessment.score_percentage.is_(None),
                models.GradingAssessment.due_date >= ctx.now.astimezone(tz).date(),
            )
        )
    ).all()
    due = {r.id: due_instant(r.due_date, r.due_time, program.timezone) for r in rows}
    coming = sorted(
        (r for r in rows if (d := due[r.id]) is not None and d >= ctx.now),
        key=lambda r: (due[r.id], r.title),
    )
    return UpcomingAssessments(
        items=[assessment_out(r, program.timezone) for r in coming[: inp.limit]]
    )


@dataclass(frozen=True)
class AssessmentSnapshot:
    """What other modules may read of an assessment's score and weight (M09's update review)."""

    id: str
    weight: float
    score_percentage: float | None
    points_earned: float | None
    points_possible: float | None


async def assessment_snapshots(
    ctx: Ctx, assessment_ids: Sequence[str]
) -> dict[str, AssessmentSnapshot]:
    """The user's assessments among the ids, by id; unknown ids are left out."""
    if not assessment_ids:
        return {}
    rows = await ctx.db.execute(
        select(
            models.GradingAssessment.id,
            models.GradingAssessment.weight,
            models.GradingAssessment.score_percentage,
            models.GradingAssessment.points_earned,
            models.GradingAssessment.points_possible,
        ).where(
            models.GradingAssessment.user_id == ctx.user_id,
            models.GradingAssessment.id.in_(list(assessment_ids)),
        )
    )
    return {r.id: AssessmentSnapshot(*r) for r in rows}


async def category_keys(ctx: Ctx, assessment_ids: Sequence[str]) -> dict[str, str]:
    """The key of each assessment's category, by assessment id; ones without a category, or not
    the user's, are left out."""
    if not assessment_ids:
        return {}
    rows = await ctx.db.execute(
        select(models.GradingAssessment.id, models.GradingCategory.key)
        .join(
            models.GradingCategory,
            models.GradingCategory.id == models.GradingAssessment.category_id,
        )
        .where(
            models.GradingAssessment.user_id == ctx.user_id,
            models.GradingAssessment.id.in_(list(assessment_ids)),
        )
    )
    return {r.id: r.key for r in rows}
