"""Assessment tasks (M05 §3): every assessment with a due date has exactly one task, linked by
`assessment_id`. It follows the assessment's title, due date and course, is finished once the
assessment gets a score (or is dropped; once, at that moment: a to-do the user reopens afterwards
stays open until the score changes again), and goes when the assessment is deleted (the foreign
key) or loses its due date. A task made for an assessment that is already past due stays open
(overdue): whether it was handed in is the user's to say. An assessment imported from the same
source as an existing to-do (a platform assignment first imported as a to-do, then added to the
gradebook, or bound to an assessment made by hand that has its own to-do already) takes that to-do
over instead of keeping a second one. This module is the only writer of that link."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, time

from sqlalchemy import select, tuple_

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram
from semestra.modules.grading import service as grading
from semestra.modules.grading.models import GradingAssessment
from semestra.modules.tasks import rules, service
from semestra.modules.tasks.models import TasksItem
from semestra.modules.tasks.schemas import TaskFields


@dataclass(frozen=True)
class AssessmentInfo:
    id: str
    course_id: str
    program_id: str
    title: str
    course_code: str | None
    due_date: date | None
    due_time: time | None
    scored: bool = False  # graded or dropped
    source_kind: str | None = None
    source_ref: str | None = None


def _info(row: GradingAssessment, course: AcademicsCourse) -> AssessmentInfo:
    return AssessmentInfo(
        id=row.id,
        course_id=course.id,
        program_id=course.program_id,
        title=row.title,
        course_code=course.code or course.alias or course.title,
        due_date=row.due_date,
        due_time=row.due_time,
        # A dropped assessment counts as done: nothing is left to hand in for it.
        scored=row.score_percentage is not None or row.dropped,
        source_kind=row.source_kind,
        source_ref=row.source_ref,
    )


def _same_source(
    ctx: SyncCtx, infos: Sequence[AssessmentInfo]
) -> dict[tuple[str, str, str], TasksItem]:
    """To-dos of no assessment imported from the same items as these assessments, by (Program,
    source kind, source ref): an assessment takes over a to-do only in its own Program."""
    keys = {
        (i.program_id, i.source_kind, i.source_ref)
        for i in infos
        if i.source_kind is not None and i.source_ref is not None
    }
    if not keys:
        return {}
    rows = ctx.db.scalars(
        select(TasksItem).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.assessment_id.is_(None),
            tuple_(TasksItem.program_id, TasksItem.source_kind, TasksItem.source_ref).in_(keys),
        )
    )
    return {
        (r.program_id, r.source_kind, r.source_ref): r
        for r in rows
        if r.source_kind is not None and r.source_ref is not None
    }


# The assessment fields whose change finishes its task (when it ends up scored).
SCORE_FIELDS = frozenset({"score_percentage", "points_earned", "points_possible", "dropped"})


def sync(
    ctx: SyncCtx,
    assessment_ids: Sequence[str],
    assessment_changes: Mapping[str, Sequence[str]] | None = None,
) -> None:
    """Brings the tasks of these assessments in line with them (after any change to them),
    reading what they need once for the whole batch. `assessment_changes` are the fields the
    change touched in each assessment: a task is finished only when its assessment's score did
    (not by an unrelated edit, nor by another assessment's in the same batch)."""
    assessment_changes = assessment_changes or {}
    ids = list(dict.fromkeys(assessment_ids))
    if not ids:
        return
    assessments = grading.find_assessment_rows(ctx, ids)
    courses = {
        c.id: c
        for c in academics.courses_by_id(ctx, list({a.course_id for a in assessments.values()}))
    }
    infos = {
        a.id: _info(a, courses[a.course_id]) for a in assessments.values() if a.course_id in courses
    }
    existing = {
        r.assessment_id: r
        for r in ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id, TasksItem.assessment_id.in_(ids)
            )
        )
    }
    same_source = _same_source(ctx, list(infos.values()))
    lookups: dict[str, _Program] = {}
    for program_id in {i.program_id for i in infos.values() if i.due_date is not None}:
        program = academics.get_program_row(ctx, program_id)
        course_ids = [i.course_id for i in infos.values() if i.program_id == program_id]
        lookups[program_id] = _Program(
            program,
            service.term_lookup(ctx, program, course_ids),
            service.EndOfLists(ctx, program_id),
        )
    created: list[TasksItem] = []
    for assessment_id in ids:
        info = infos.get(assessment_id)
        task = existing.get(assessment_id)
        changed: list[str] = []
        # A to-do of the same item (an LMS assignment first imported as a to-do) becomes the
        # assessment's; without a due date it goes, like any assessment to-do. The one the
        # assessment had (it was made by hand, then bound to that item) goes into it.
        if info is not None and info.source_ref is not None:
            imported = same_source.pop(
                (info.program_id, str(info.source_kind), info.source_ref), None
            )
            if imported is not None:
                if task is not None:
                    changed.extend(_merge(imported, task))
                    _drop(ctx, task)
                task = imported
                task.assessment_id = info.id
                changed.append("assessment_id")
        if info is None or info.due_date is None:
            if task is not None:
                _drop(ctx, task)
            continue
        scoring = bool(SCORE_FIELDS.intersection(assessment_changes.get(assessment_id, ())))
        made = _apply(ctx, info, task, changed, lookups[info.program_id], scoring)
        if made is not None:
            created.append(made)
    ctx.db.flush()
    for row in created:
        # Finished ones stay on the calendar too (marked done), so it always changes.
        service.announce_item(ctx, "created", row, calendar=True)


@dataclass(frozen=True)
class _Program:
    """What new and changed tasks of one Program need, read once for the batch."""

    row: AcademicsProgram
    terms: service.TermLookup
    ends: service.EndOfLists


def _merge(into: TasksItem, other: TasksItem) -> list[str]:
    """What the user set on `other`, a to-do that goes for `into` (both stand for one item):
    done if either is, the higher priority, flagged if either is, both notes, a list if `into`
    has none. Returns the fields of `into` that changed."""
    changed: list[str] = []
    if into.completed_at is None and other.completed_at is not None:
        into.completed_at = other.completed_at
        changed.append("completed_at")
    if rules.PRIORITY_RANK[other.priority] < rules.PRIORITY_RANK[into.priority]:
        into.priority = other.priority
        changed.append("priority")
    if other.flagged and not into.flagged:
        into.flagged = True
        changed.append("flagged")
    if other.notes and other.notes not in into.notes:
        into.notes = f"{into.notes}\n\n{other.notes}" if into.notes else other.notes
        changed.append("notes")
    if into.list_id is None and other.list_id is not None:
        into.list_id = other.list_id
        changed.append("list_id")
    return changed


def _apply(
    ctx: SyncCtx,
    info: AssessmentInfo,
    task: TasksItem | None,
    changed: list[str],
    program: _Program,
    scoring: bool,
) -> TasksItem | None:
    """Brings the assessment's task in line; returns the task it makes, if any (announced once
    the batch is flushed)."""
    terms = program.terms
    # The same date and time as the assessment's, both in the Program's zone (M03 §2).
    assert info.due_date is not None
    due_date, due_time = info.due_date, info.due_time
    title = rules.auto_title(info.course_code, info.title)
    if task is None:
        fields = TaskFields(
            title=title,
            due_date=due_date,
            due_time=due_time,
            priority="medium",
            course_id=info.course_id,
            source_kind="manual",
        )
        try:
            return service.create_task_row(
                ctx,
                program.row,
                fields,
                default_priority="medium",
                completed_at=ctx.now if info.scored else None,
                terms=terms,
                ends=program.ends,
                assessment_id=info.id,
            )
        except AppError:
            return None  # the course vanished meanwhile; its deletion cleans up on its own
    if task.title != title:
        task.title = title
        changed.append("title")
    if (task.due_date, task.due_time) != (due_date, due_time):
        task.due_date, task.due_time = due_date, due_time
        changed.append("due")
    if task.course_id != info.course_id or "due" in changed:
        if task.course_id != info.course_id:
            task.course_id = info.course_id
            changed.append("course_id")
        task.term_id = terms.infer(info.course_id, due_date)
    # Finishing follows the moment the score is set (or a to-do is taken over), not the state:
    # a to-do the user reopened stays open while the assessment changes in other ways.
    if info.scored and task.completed_at is None and (scoring or "assessment_id" in changed):
        task.completed_at = ctx.now
        changed.append("completed_at")
    if changed:
        task.updated_at = ctx.now
        ctx.db.flush()
        service.announce_item(ctx, "updated", task, calendar=True, changed=changed)
    return None


def drop(ctx: SyncCtx, assessment_ids: Sequence[str]) -> None:
    """The tasks of these assessments go with them."""
    rows = list(
        ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id, TasksItem.assessment_id.in_(assessment_ids)
            )
        )
    )
    by_program: dict[str, list[TasksItem]] = {}
    for row in rows:
        by_program.setdefault(row.program_id, []).append(row)
    for program_id, group in by_program.items():
        service.delete_rows(ctx, program_id, group)


def _drop(ctx: SyncCtx, row: TasksItem) -> None:
    ctx.db.delete(row)
    ctx.db.flush()
    service.announce_item(ctx, "deleted", row, calendar=row.due_date is not None)
