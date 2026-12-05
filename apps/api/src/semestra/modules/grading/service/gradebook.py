"""One course: its result, gradebook and what-if (M03)."""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal

from semestra.core.context import Ctx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.academics.schemas import Course
from semestra.modules.grading import engine, models
from semestra.modules.grading.schemas import (
    CourseResult,
    CourseResultUpdateInput,
    Gradebook,
    GradebookSummary,
    GradeTarget,
    GradingScaleInfo,
    IgnoredScore,
    ScoreSuggestion,
    SimulateCourseInput,
    SimulatedGradebook,
    SuggestedScore,
    SuggestInput,
)
from semestra.modules.grading.service.assessments import assessment_out, assessment_rows
from semestra.modules.grading.service.categories import category_out, category_rows
from semestra.modules.grading.service.common import reject_nulls
from semestra.modules.grading.service.courses import (
    _result_out,
    course_and_program,
    ensure_course_setup,
)
from semestra.modules.grading.service.scales import get_scale_row, scale_of

_PASS_FAIL: dict[str, Literal["pass", "fail"]] = {"pass": "pass", "fail": "fail"}


def engine_items(rows: Sequence[models.GradingAssessment]) -> tuple[engine.Item, ...]:
    return tuple(
        engine.Item(r.id, r.category_id, r.weight, r.score_percentage, r.dropped) for r in rows
    )


def _forecast_model(value: str) -> engine.ForecastModel:
    return "simple_minimum_needed" if value == "simple_minimum_needed" else "auto"


def _resolve_target(
    scale: engine.Scale, default_points: float, target: GradeTarget | None
) -> tuple[float, float | None]:
    """(target grade points, lowest percentage reaching them) for a requested target."""
    if target is None:
        return default_points, engine.min_percentage_for(scale, default_points)
    if target.kind == "percentage":
        return engine.points_for(scale, target.value), target.value
    return target.value, engine.min_percentage_for(scale, target.value)


def course_input(
    course: Course, result: models.GradingCourseResult | None, items: tuple[engine.Item, ...]
) -> engine.CourseInput:
    return engine.CourseInput(
        course_id=course.id,
        credits=course.credits,
        include_in_gpa=course.include_in_gpa,
        term_ids=tuple(course.term_ids),
        basis="pass_fail" if result and result.basis == "pass_fail" else "percentage",
        final_override=result.final_override_percentage if result else None,
        pass_fail_result=_PASS_FAIL.get(result.pass_fail_result or "") if result else None,
        pass_threshold=result.pass_threshold if result else None,
        items=items,
    )


def _reachable(
    calc: engine.CourseCalc,
    target_percentage: float | None,
    override: float | None,
) -> bool | None:
    """Whether the target can still be met; False when the scale has no band that high."""
    if override is not None:
        return None
    if target_percentage is None and calc.weights_ok:
        return False
    return calc.reachable


def build_summary(
    course: engine.CourseInput,
    scale: engine.Scale,
    forecast_model: engine.ForecastModel,
    target_points: float,
    target_percentage: float | None,
) -> tuple[GradebookSummary, engine.CourseCalc]:
    pass_fail = course.basis == "pass_fail"
    # A pass/fail course's official result is the pass or fail itself, not a percentage; its
    # target is its pass line (`course_target`).
    line = engine.pass_line(course, scale) if pass_fail else None
    calc = engine.compute_course(
        course.items,
        target_percentage=target_percentage,
        forecast_model=forecast_model,
        override=None if pass_fail else course.final_override,
    )
    grade = engine.course_grade(course, scale, calc=calc)
    final = calc.final_percentage if pass_fail else None
    if not pass_fail and grade.status == "completed":
        final = grade.percentage
    if final is None or pass_fail:
        final_points = final_letter = None
    else:
        final_points, final_letter = grade.points, grade.letter
    source: Any = None
    if final is not None:
        source = calc.final_source
    override = None if pass_fail else course.final_override

    # Grade points mean nothing for a pass/fail course.
    def points(p: float | None) -> float | None:
        return None if p is None or pass_fail else engine.points_for(scale, p)

    def letter(p: float | None) -> str | None:
        return None if p is None or pass_fail else engine.letter_for(scale, p)

    current = calc.current_percentage
    forecast = calc.forecast_percentage
    # Whether the final (else forecast) percentage would pass, read the way the scale reads it.
    outlook = final if final is not None else forecast
    passing = None if line is None or outlook is None else engine.passes(scale, outlook, line)
    summary = GradebookSummary.model_validate(
        {
            "status": grade.status,
            "weight_total": calc.weight_total,
            "weight_gap": calc.weight_gap,
            "weights_ok": calc.weights_ok,
            "graded_count": calc.graded_count,
            "remaining_count": calc.remaining_count,
            "graded_weight": calc.graded_weight,
            "remaining_weight": calc.remaining_weight,
            "locked_contribution": calc.locked_contribution,
            "current_percentage": current,
            "current_points": points(current),
            "current_letter": letter(current),
            "final_percentage": final,
            "final_points": final_points,
            "final_letter": final_letter,
            "final_source": source,
            "overridden": override is not None,
            "forecast_percentage": forecast,
            "forecast_points": points(forecast),
            "forecast_letter": letter(forecast),
            "predictions": calc.predictions,
            "missing_history_category_ids": list(calc.missing_history),
            "target_points": target_points,
            "target_percentage": target_percentage,
            "required_average": calc.required_average,
            "reachable": _reachable(calc, target_percentage, override),
            "pass_threshold": line,
            "forecast_passes": passing,
            "categories": [
                {
                    "category_id": c.category,
                    "weight": c.weight,
                    "graded_weight": c.graded_weight,
                    "average": c.average,
                    "contribution": c.contribution,
                }
                for c in calc.categories
            ],
        }
    )
    return summary, calc


@dataclass
class _CourseState:
    course: Course
    terms: list[AcademicsTerm]  # the course's own
    program: AcademicsProgram
    result: models.GradingCourseResult
    scale_row: models.GradingScale
    scale: engine.Scale
    categories: list[models.GradingCategory]
    rows: list[models.GradingAssessment]

    @property
    def default_target(self) -> float:
        """The course's own goal in grade points: the one chosen, else the scale's top."""
        chosen = self.result.target_points
        return self.scale_row.max_points if chosen is None else chosen


async def _load_course(ctx: Ctx, course_id: str) -> _CourseState:
    row, program = await course_and_program(ctx, course_id)
    result = await ensure_course_setup(ctx, row.id, program.id)
    scale_row = await get_scale_row(ctx, program.id)
    course, terms = await academics.course_with_terms(ctx, row)
    return _CourseState(
        course=course,
        terms=terms,
        program=program,
        result=result,
        scale_row=scale_row,
        scale=scale_of(scale_row),
        categories=await category_rows(ctx, row.id),
        rows=(await assessment_rows(ctx, [row.id]))[row.id],
    )


def course_target(
    state: _CourseState, course: engine.CourseInput, requested: GradeTarget | None
) -> tuple[float, float | None]:
    """(grade points, lowest percentage reaching them) a course aims at: the target asked for,
    else the course's own. A pass/fail course aims at its pass line (M03 §3.9) and takes no
    other: a target asked of it is refused, not left without effect."""
    if course.basis != "pass_fail":
        return _resolve_target(state.scale, state.default_target, requested)
    if requested is not None:
        raise AppError("grading.not_for_basis", 422, field="target", basis="pass_fail")
    line = engine.pass_line(course, state.scale)
    return state.default_target, engine.pass_target(state.scale, line)


def _summary_for(
    state: _CourseState, items: tuple[engine.Item, ...], target: GradeTarget | None = None
) -> tuple[GradebookSummary, engine.CourseCalc]:
    course = course_input(state.course, state.result, items)
    target_points, target_percentage = course_target(state, course, target)
    return build_summary(
        course,
        state.scale,
        _forecast_model(state.result.forecast_model),
        target_points,
        target_percentage,
    )


async def get_gradebook(ctx: Ctx, course_id: str) -> Gradebook:
    state = await _load_course(ctx, course_id)
    summary, _ = _summary_for(state, engine_items(state.rows))
    tz = state.program.timezone
    today = academics.program_today(ctx, state.program)
    ends = [t.end_date for t in state.terms]
    return Gradebook(
        course_id=state.course.id,
        program_id=state.program.id,
        # Nothing is left to forecast once the grade is settled or the course is over.
        finished=(bool(ends) and max(ends) < today)
        or summary.status in ("completed", "passed", "failed"),
        include_in_gpa=state.course.include_in_gpa,
        scale=GradingScaleInfo(
            max_points=state.scale_row.max_points,
            hide_grades=state.scale_row.hide_grades,
            round_before_lookup=state.scale_row.round_before_lookup,
            pass_line=engine.scale_pass_line(state.scale),
        ),
        result=_result_out(state.result),
        categories=[category_out(c) for c in state.categories],
        assessments=[assessment_out(r, tz) for r in state.rows],
        summary=summary,
    )


# The fields that only one way of grading uses, by the other way. Settings (a pass/fail course's
# own pass line, a percentage course's target) stay when the course switches: shown again if it
# switches back.
_OTHER_BASIS_FIELDS: dict[str, tuple[str, ...]] = {
    "percentage": ("pass_fail_result", "pass_threshold"),
    "pass_fail": ("final_override_percentage", "target_points"),
}
_SETTINGS = frozenset({"pass_threshold", "target_points"})


async def update_result(ctx: Ctx, inp: CourseResultUpdateInput) -> CourseResult:
    course, program = await course_and_program(ctx, inp.course_id)
    row = await ensure_course_setup(ctx, course.id, program.id)
    sent = inp.model_fields_set - {"course_id"}
    reject_nulls(inp, {"basis", "forecast_model"})
    if inp.target_points is not None:
        scale = await get_scale_row(ctx, program.id)
        if inp.target_points > scale.max_points:
            raise AppError("grading.points_invalid", 422, reason="above_scale_maximum")
    basis = inp.basis if "basis" in sent and inp.basis is not None else row.basis
    # A field of the other way of grading would be kept without effect: refuse it.
    for field in _OTHER_BASIS_FIELDS[basis]:
        if field in sent and getattr(inp, field) is not None:
            raise AppError("grading.not_for_basis", 422, field=field, basis=basis)
    if basis != row.basis:
        # A final grade or result of the other way means nothing now; it must not come back
        # when the course switches back.
        for field in _OTHER_BASIS_FIELDS[basis]:
            if field not in _SETTINGS:
                setattr(row, field, None)
    for field in sorted(sent):
        setattr(row, field, getattr(inp, field))
    row.updated_at = ctx.now
    await ctx.db.flush()
    await events.publish(
        ctx, "grading.course_result.updated", {"course_id": course.id, "program_id": program.id}
    )
    return _result_out(row)


def _require_complete_weights(calc: engine.CourseCalc) -> None:
    if not calc.weights_ok:
        raise AppError(
            "grading.weights_not_100",
            422,
            weight_total=calc.weight_total,
            weight_gap=calc.weight_gap,
        )


async def simulate_course(ctx: Ctx, inp: SimulateCourseInput) -> SimulatedGradebook:
    state = await _load_course(ctx, inp.course_id)
    graded = {i.id for i in engine_items(state.rows) if i.score is not None}
    known = {r.id for r in state.rows}
    ignored = [
        IgnoredScore(id=aid, reason="graded" if aid in graded else "unknown")
        for aid in inp.scores
        if aid not in known or aid in graded
    ]
    items = tuple(
        engine.Item(
            i.id,
            i.category,
            i.weight,
            inp.scores[i.id] if i.score is None and i.id in inp.scores else i.score,
            i.dropped,
        )
        for i in engine_items(state.rows)
    )
    # What-if ignores the official grade: the question is what the marks would add up to.
    course = course_input(state.course, state.result, items)
    course = replace(course, final_override=None)
    target_points, target_percentage = course_target(state, course, inp.target)
    summary, calc = build_summary(
        course,
        state.scale,
        _forecast_model(state.result.forecast_model),
        target_points,
        target_percentage,
    )
    _require_complete_weights(calc)
    return SimulatedGradebook(**summary.model_dump(), ignored=ignored)


async def suggest_scores(ctx: Ctx, inp: SuggestInput) -> ScoreSuggestion:
    state = await _load_course(ctx, inp.course_id)
    items = engine_items(state.rows)
    calc = engine.compute_course(items)
    _require_complete_weights(calc)
    course = course_input(state.course, state.result, items)
    _, target_percentage = course_target(state, course, inp.target)
    goal = 100.0 if target_percentage is None else target_percentage
    suggestion = engine.suggest_scores(items, goal)
    return ScoreSuggestion(
        items=[SuggestedScore(assessment_id=k, score=v) for k, v in suggestion.scores.items()],
        target_percentage=target_percentage,
        resulting_percentage=suggestion.resulting_percentage,
        reachable=suggestion.reachable and target_percentage is not None,
    )
