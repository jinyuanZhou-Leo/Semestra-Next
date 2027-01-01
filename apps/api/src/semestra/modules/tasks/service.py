"""Lists and tasks (M05). Capabilities, subscribers and the auto-task sync call into here."""

import math
from collections.abc import Iterable, Mapping, Sequence
from collections.abc import Set as AbstractSet
from datetime import date, datetime, time
from typing import Any, Literal, cast
from zoneinfo import ZoneInfo

from sqlalchemy import (
    CursorResult,
    Select,
    and_,
    case,
    delete,
    false,
    func,
    or_,
    select,
    true,
    tuple_,
    update,
)
from sqlalchemy.orm.attributes import set_committed_value

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.pagination import cursor_offset
from semestra.modules.academics import rules as academic_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.schedule.calendar import CALENDAR_CHANGED, unchanged
from semestra.modules.settings import service as settings_service
from semestra.modules.tasks import rules
from semestra.modules.tasks.models import TasksItem, TasksList
from semestra.modules.tasks.schemas import (
    Repeat,
    SavedTask,
    Task,
    TaskCandidate,
    TaskCandidates,
    TaskClearInput,
    TaskClearResult,
    TaskCounts,
    TaskCreateInput,
    TaskCreateManyInput,
    TaskCreateManyResult,
    TaskFields,
    TaskFindInput,
    TaskList,
    TaskListCreateInput,
    TaskListDeleteInput,
    TaskListDeleteResult,
    TaskListOut,
    TaskListUpdateInput,
    TaskMoveInput,
    TaskPage,
    TaskQueryInput,
    TaskRef,
    TaskSkipped,
    TaskTerm,
    TaskUpdateInput,
    TaskViewing,
    View,
)
from semestra.modules.tasks.settings import TasksSettings

# --- loading --------------------------------------------------------------------------------


def get_item_row(ctx: SyncCtx, task_id: str) -> TasksItem:
    row = ctx.get_owned(TasksItem, task_id)
    if row is None:
        raise not_found("task", task_id)
    return row


def get_list_row(ctx: SyncCtx, list_id: str) -> TasksList:
    row = ctx.get_owned(TasksList, list_id)
    if row is None:
        raise not_found("list", list_id)
    return row


# Targets for the assistant's confirmation cards of deletes (M12 §3.5): what goes, by name.


def preview_item_delete(ctx: SyncCtx, inp: TaskRef) -> dict[str, Any]:
    """The task as the user knows it, so the card says which one goes: its due day and time,
    priority, course, list and notes, the ones it has."""
    row = get_item_row(ctx, inp.task_id)
    course = academics.get_course_row(ctx, row.course_id) if row.course_id else None
    listed = get_list_row(ctx, row.list_id) if row.list_id else None
    values: dict[str, Any] = {
        "due_date": row.due_date.isoformat() if row.due_date else None,
        "due_time": row.due_time.strftime("%H:%M") if row.due_time else None,
        "priority": row.priority if row.priority != "none" else None,
        "course": (course.code or course.title) if course else None,
        "list": listed.name if listed else None,
        "notes": row.notes or None,
    }
    changes = [{"field": k, "after": v} for k, v in values.items() if v is not None]
    return {"target": row.title, "changes": changes}


def preview_list_delete(ctx: SyncCtx, inp: TaskListDeleteInput) -> dict[str, Any]:
    """The list, and the to-dos deleted with it (otherwise they move to the inbox)."""
    row = get_list_row(ctx, inp.list_id)
    titles = list(
        ctx.db.scalars(
            select(TasksItem.title)
            .where(
                TasksItem.user_id == ctx.user_id,
                TasksItem.list_id == row.id,
                # An assessment's task goes only with its assessment (`delete_list`).
                TasksItem.assessment_id.is_(None),
            )
            .order_by(TasksItem.position)
        )
    )
    changes: list[dict[str, Any]] = [{"field": "delete_tasks", "after": inp.delete_tasks}]
    if titles and inp.delete_tasks:
        changes.append(
            {"field": "tasks", "before": titles[:_SHOWN], "after": None, "count": len(titles)}
        )
    return {"target": row.name, "changes": changes}


# Lists on a card show this many names; `count` says how many there are in all.
_SHOWN = 10


def program_settings(ctx: SyncCtx, program_id: str) -> TasksSettings:
    resolved = settings_service.get_values(ctx, "tasks", "program", program_id)
    return TasksSettings.model_validate(resolved.values)


def _now_local(ctx: SyncCtx, program: AcademicsProgram) -> datetime:
    return ctx.now.astimezone(ZoneInfo(program.timezone))


def next_change_in(ctx: SyncCtx, program: AcademicsProgram, now_local: datetime) -> int:
    """In how many seconds (rounded up) the overdue answer of the Program's tasks next changes
    by itself (`TaskPage`). A span from now, not an instant: the page measures it with its own
    clock from when the answer came, so a browser clock off the server's does not matter."""
    earliest = ctx.db.scalar(
        select(func.min(TasksItem.due_time)).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.program_id == program.id,
            TasksItem.completed_at.is_(None),
            TasksItem.due_date == now_local.date(),
            TasksItem.due_time >= now_local.time().replace(tzinfo=None),
        )
    )
    return math.ceil((rules.next_overdue_change(now_local, earliest) - ctx.now).total_seconds())


def repeat_out(text: str | None) -> Repeat | None:
    fields = rules.repeat_fields(text)
    return Repeat.model_validate(fields) if fields is not None else None


def repeat_text(
    repeat: Repeat | None, due_date: date | None, previous: str | None = None
) -> str | None:
    """The stored rule of a repeat on a task due on `due_date`, with the month-end anchor
    (`rules.anchored`; `previous` is the rule the task had)."""
    if repeat is None:
        return None
    rule = rules.RepeatRule(repeat.frequency, repeat.interval, tuple(repeat.weekdays), repeat.until)
    if due_date is not None:
        rule = rules.anchored(rule, due_date, rules.parse_rule(previous) if previous else None)
    return rules.rule_text(rule)


def task_out(row: TasksItem, now_local: datetime) -> Task:
    return Task(
        id=row.id,
        program_id=row.program_id,
        course_id=row.course_id,
        list_id=row.list_id,
        title=row.title,
        notes=row.notes,
        location=row.location,
        due_date=row.due_date,
        due_time=row.due_time,
        priority=row.priority,  # pyright: ignore[reportArgumentType]
        flagged=row.flagged,
        completed_at=row.completed_at,
        overdue=rules.is_overdue(
            row.due_date, row.due_time, row.completed_at is not None, now_local
        ),
        repeat=repeat_out(row.repeat_rule),
        position=row.position,
        source_kind=row.source_kind,  # pyright: ignore[reportArgumentType]
        source_ref=row.source_ref,
        assessment_id=row.assessment_id,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def item_out(ctx: SyncCtx, row: TasksItem) -> Task:
    program = academics.get_program_row(ctx, row.program_id)
    return task_out(row, _now_local(ctx, program))


def _list_out(row: TasksList) -> TaskList:
    return TaskList(
        id=row.id,
        program_id=row.program_id,
        term_id=row.term_id,
        name=row.name,
        color=row.color,
        icon=row.icon,
        position=row.position,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


# --- events ---------------------------------------------------------------------------------


def announce_item(
    ctx: SyncCtx, kind: str, row: TasksItem, *, calendar: bool, changed: Sequence[str] = ()
) -> None:
    data = {
        "task_id": row.id,
        "program_id": row.program_id,
        "course_id": row.course_id,
        "changed": list(changed),
    }
    events.publish(ctx, f"tasks.item.{kind}", data)
    if calendar:
        events.publish(ctx, CALENDAR_CHANGED, {"program_id": row.program_id})
    else:
        unchanged(ctx, TasksItem)  # not on the calendar (no due date), or only its place in a list


# --- lists ----------------------------------------------------------------------------------


def _program_lists(ctx: SyncCtx, program_id: str) -> list[TasksList]:
    rows = ctx.db.scalars(
        select(TasksList)
        .where(TasksList.user_id == ctx.user_id, TasksList.program_id == program_id)
        .order_by(TasksList.position, TasksList.created_at, TasksList.id)
    )
    return list(rows)


def list_lists(ctx: SyncCtx, program_id: str) -> TaskListOut:
    academics.get_program_row(ctx, program_id)
    return TaskListOut(items=[_list_out(r) for r in _program_lists(ctx, program_id)])


def _ensure_unique_name(
    ctx: SyncCtx, program_id: str, term_id: str | None, name: str, exclude_id: str | None = None
) -> None:
    wanted = academic_rules.normalize(name)
    for other in _program_lists(ctx, program_id):
        if (
            other.id != exclude_id
            and other.term_id == term_id
            and academic_rules.normalize(other.name) == wanted
        ):
            raise AppError("tasks.list_name_conflict", 409, name=name)


def create_list(ctx: SyncCtx, inp: TaskListCreateInput) -> TaskList:
    program = academics.get_program_row(ctx, inp.program_id)
    if inp.term_id is not None:
        term = academics.get_term_row(ctx, inp.term_id)
        if term.program_id != program.id:
            raise not_found()
    _ensure_unique_name(ctx, program.id, inp.term_id, inp.name)
    existing = _program_lists(ctx, program.id)
    row = TasksList(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=program.id,
        term_id=inp.term_id,
        name=inp.name,
        color=inp.color,
        icon=inp.icon,
        position=max((r.position for r in existing), default=-1) + 1,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    ctx.db.flush()
    events.publish(ctx, "tasks.list.created", {"list_id": row.id, "program_id": program.id})
    return _list_out(row)


def update_list(ctx: SyncCtx, inp: TaskListUpdateInput) -> TaskList:
    row = get_list_row(ctx, inp.list_id)
    sent = inp.model_fields_set - {"list_id"}
    if "name" in sent:
        if inp.name is None:
            raise AppError(
                "common.validation", 422, errors=[{"loc": ["name"], "code": "none_not_allowed"}]
            )
        _ensure_unique_name(ctx, row.program_id, row.term_id, inp.name, row.id)
        row.name = inp.name
    if "color" in sent:
        row.color = inp.color
    if "icon" in sent:
        row.icon = inp.icon
    row.updated_at = ctx.now
    ctx.db.flush()
    events.publish(ctx, "tasks.list.updated", {"list_id": row.id, "program_id": row.program_id})
    return _list_out(row)


def delete_list(
    ctx: SyncCtx, list_id: str, *, delete_tasks: bool, only: AbstractSet[str] | None = None
) -> TaskListDeleteResult:
    """Deletes a list. Its tasks move to the inbox, or with `delete_tasks` are deleted; `only`
    limits that to the named tasks (those a CalDAV device showed), the rest move to the inbox."""
    row = get_list_row(ctx, list_id)
    items = list(ctx.db.scalars(select(TasksItem).where(TasksItem.list_id == row.id)))
    # An assessment's task goes only with its assessment, so it moves to the inbox instead.
    doomed = (
        [r for r in items if r.assessment_id is None and (only is None or r.id in only)]
        if delete_tasks
        else []
    )
    kept = [r for r in items if r not in doomed]
    result = TaskListDeleteResult(deleted_task_count=len(doomed), moved_task_count=len(kept))
    delete_rows(ctx, row.program_id, doomed)
    _to_inbox(ctx, kept)
    ctx.db.delete(row)
    ctx.db.flush()
    events.publish(ctx, "tasks.list.deleted", {"list_id": list_id, "program_id": row.program_id})
    return result


def delete_rows(ctx: SyncCtx, program_id: str, rows: Sequence[TasksItem]) -> None:
    """Deletes tasks in one statement and announces them as one `tasks.item.deleted` with
    `task_ids` (the LMS module forgets what it imported as those tasks)."""
    if not rows:
        return
    ids = [r.id for r in rows]
    ctx.db.execute(delete(TasksItem).where(TasksItem.id.in_(ids)))
    events.publish(
        ctx, "tasks.item.deleted", {"task_ids": ids, "program_id": program_id, "changed": []}
    )
    if any(r.due_date for r in rows):
        events.publish(ctx, CALENDAR_CHANGED, {"program_id": program_id})
    else:
        unchanged(ctx, TasksItem)  # none was on the calendar


def _to_inbox(ctx: SyncCtx, items: Iterable[TasksItem]) -> None:
    """Moves tasks to the end of the Program's inbox, keeping their relative order."""
    ordered = sorted(items, key=lambda i: (i.position, i.created_at))
    if not ordered:
        return
    top = ctx.db.scalar(
        select(func.max(TasksItem.position)).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.program_id == ordered[0].program_id,
            TasksItem.list_id.is_(None),
            TasksItem.id.not_in([i.id for i in ordered]),
        )
    )
    for item in ordered:
        top = rules.position_between(top, None)
        item.list_id = None
        item.position = top
        item.updated_at = ctx.now
    ctx.db.flush()
    unchanged(ctx, TasksItem)  # the list a task is in is not on the calendar


def reorder_lists(ctx: SyncCtx, program_id: str, list_ids: Sequence[str]) -> TaskListOut:
    academics.get_program_row(ctx, program_id)
    rows = _program_lists(ctx, program_id)
    by_id = {r.id: r for r in rows}
    missing = next((i for i in list_ids if i not in by_id), None)
    if missing is not None:
        raise not_found("list", missing)
    named = list(dict.fromkeys(list_ids))
    order = [by_id[i] for i in named] + [r for r in rows if r.id not in set(named)]
    for position, row in enumerate(order):
        row.position = position
    ctx.db.flush()
    events.publish(ctx, "tasks.list.updated", {"list_id": None, "program_id": program_id})
    return TaskListOut(items=[_list_out(r) for r in order])


# --- creating and changing tasks -----------------------------------------------------------


def _clean_time(value: time | None) -> time | None:
    return None if value is None else value.replace(second=0, microsecond=0, tzinfo=None)


def _next_position(
    ctx: SyncCtx, program_id: str, list_id: str | None, *, exclude: str | None = None
) -> float:
    stmt = select(func.max(TasksItem.position)).where(
        TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id
    )
    stmt = stmt.where(TasksItem.list_id == list_id if list_id else TasksItem.list_id.is_(None))
    if exclude:
        stmt = stmt.where(TasksItem.id != exclude)
    top = ctx.db.scalar(stmt)
    return rules.position_between(top, None)


class EndOfLists:
    """Positions at the end of a Program's lists for tasks added one after another: each list's
    last position is read once, the first time a task goes into it (a batch reads it once)."""

    def __init__(self, ctx: SyncCtx, program_id: str) -> None:
        self._ctx, self._program_id = ctx, program_id
        self._last: dict[str | None, float] = {}

    def next(self, list_id: str | None) -> float:
        if list_id in self._last:
            self._last[list_id] = rules.position_between(self._last[list_id], None)
        else:
            self._last[list_id] = _next_position(self._ctx, self._program_id, list_id)
        return self._last[list_id]


def plan_of(
    terms: Sequence[AcademicsTerm], course_terms: Mapping[str, Iterable[str]]
) -> rules.TermPlan:
    """What decides each task's term (M05 §3): the Program's terms in chronological order and
    the terms of its courses."""
    spans = {t.id: rules.TermSpan(t.id, t.start_date, t.end_date) for t in terms}
    order = {t.id: n for n, t in enumerate(terms)}
    return rules.TermPlan(
        terms=list(spans.values()),
        course_terms={
            course_id: [spans[t] for t in sorted(ids, key=order.__getitem__) if t in spans]
            for course_id, ids in course_terms.items()
        },
    )


def term_plan(ctx: SyncCtx, program_id: str) -> rules.TermPlan:
    return plan_of(
        academics.program_terms(ctx, program_id), academics.program_links(ctx, program_id)
    )


def _in_term(scope: rules.TermScope) -> Any:
    """The SQL form of `TermPlan.of` for one term's view: tasks that belong to it or to no term."""
    due = TasksItem.due_date

    def within(window: rules.DueWindow) -> Any:
        parts: list[Any] = [true()]
        if window.start is not None:
            parts.append(due >= window.start)
        if window.end is not None:
            parts.append(due < window.end)
        return or_(due.is_(None), and_(*parts))

    by_window: dict[rules.DueWindow, list[str]] = {}
    for course_id, window in scope.course_windows.items():
        by_window.setdefault(window, []).append(course_id)
    of_course = [
        and_(TasksItem.course_id.in_(sorted(ids)), within(window))
        for window, ids in by_window.items()
    ]
    termless_course = and_(
        TasksItem.course_id.is_not(None),
        TasksItem.course_id.not_in(sorted(scope.courses_with_terms)),
    )
    outside_every_term = and_(true(), *(~due.between(t.start, t.end) for t in scope.terms))
    no_course = and_(
        TasksItem.course_id.is_(None),
        or_(
            due.is_(None),
            due.between(scope.term.start, scope.term.end) if scope.term else false(),
            outside_every_term,
        ),
    )
    return or_(*of_course, termless_course, no_course)


def _check_refs(
    ctx: SyncCtx,
    program: AcademicsProgram,
    *,
    course_id: str | None,
    list_id: str | None,
) -> TasksList | None:
    """Every referenced entity must exist and belong to the Program. Returns the list row."""
    if course_id is not None:
        course = academics.get_course_row(ctx, course_id)
        if course.program_id != program.id:
            raise AppError("tasks.course_not_in_program", 422, course_id=course_id)
    if list_id is None:
        return None
    row = get_list_row(ctx, list_id)
    if row.program_id != program.id:
        raise not_found()
    return row


def _check_due(due_date: date | None, due_time: time | None, repeat: str | None = None) -> None:
    if due_time is not None and due_date is None:
        raise AppError("tasks.invalid_due", 422)
    if repeat is not None and due_date is None:
        raise AppError("tasks.repeat_needs_due", 422)
    if repeat is not None and due_date is not None and _ended_before(repeat, due_date):
        raise AppError("tasks.repeat_ends_before_due", 422)


def _ended_before(repeat: str, due_date: date) -> bool:
    """The repeat's end date is before `due_date`: the task is past it."""
    rule = rules.parse_rule(repeat)
    return rule is not None and rule.until is not None and rule.until < due_date


def create_task_row(
    ctx: SyncCtx,
    program: AcademicsProgram,
    fields: TaskFields,
    *,
    default_priority: str,
    completed_at: datetime | None = None,
    ends: EndOfLists | None = None,
    assessment_id: str | None = None,
) -> TasksItem:
    """Validates and adds one task (no events; the caller flushes, once for a batch). Shared by
    the capabilities and auto tasks. A batch passes `ends` made once for all its tasks, so each
    list's last position is read once."""
    repeat_rule = repeat_text(fields.repeat, fields.due_date)
    _check_due(fields.due_date, fields.due_time, repeat_rule)
    if repeat_rule is not None and completed_at is not None:
        raise AppError("tasks.repeat_needs_open", 409)
    _check_refs(ctx, program, course_id=fields.course_id, list_id=fields.list_id)
    row = TasksItem(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=program.id,
        course_id=fields.course_id,
        list_id=fields.list_id,
        title=fields.title,
        notes=fields.notes,
        location=fields.location or None,
        due_date=fields.due_date,
        due_time=_clean_time(fields.due_time),
        priority=fields.priority or default_priority,
        flagged=fields.flagged,
        completed_at=completed_at,
        repeat_rule=repeat_rule,
        repeat_series=new_id() if repeat_rule is not None else None,
        position=(ends or EndOfLists(ctx, program.id)).next(fields.list_id),
        source_kind=fields.source_kind,
        source_ref=fields.source_ref,
        assessment_id=assessment_id,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    return row


# LMS tasks are made by the import, which tracks them, and an announcement's by its "Add to
# to-dos" (M09 §4.7); the assistant or an MCP client must not make one.
_APP_SOURCES = {"lms", "lms_announcement"}


def _caller_source(ctx: SyncCtx, fields: TaskFields, loc: list[str | int]) -> TaskFields:
    """The source kind an assistant or MCP client may give: agent by default, never one the app
    manages itself. The user (the app, imports) keeps what it sends."""
    if not ctx.delegated:
        return fields
    if "source_kind" not in fields.model_fields_set:
        return fields.model_copy(update={"source_kind": "agent"})
    if fields.source_kind in _APP_SOURCES:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [*loc, "source_kind"], "code": "not_allowed"}]
        )
    return fields


def check_create(ctx: SyncCtx, inp: TaskCreateInput) -> None:
    _caller_source(ctx, inp, [])


def check_create_many(ctx: SyncCtx, inp: TaskCreateManyInput) -> None:
    for i, fields in enumerate(inp.items):
        _caller_source(ctx, fields, ["items", i])


def check_update(ctx: SyncCtx, inp: TaskUpdateInput) -> None:
    _guard_managed(get_item_row(ctx, inp.task_id), inp)


def create_task(ctx: SyncCtx, program_id: str, fields: TaskFields) -> Task:
    fields = _caller_source(ctx, fields, [])
    program = academics.get_program_row(ctx, program_id)
    defaults = program_settings(ctx, program.id)
    row = create_task_row(ctx, program, fields, default_priority=defaults.default_priority)
    ctx.db.flush()
    announce_item(ctx, "created", row, calendar=row.due_date is not None)
    return task_out(row, _now_local(ctx, program))


def existing_by_source(
    ctx: SyncCtx, program_id: str, keys: Iterable[tuple[str, str]]
) -> dict[tuple[str, str], TasksItem]:
    """The Program's tasks with these (source kind, source ref) pairs, in one query. A source
    is looked up only in its Program: Programs never share a to-do (M05 §3)."""
    wanted = set(keys)
    if not wanted:
        return {}
    rows = ctx.db.scalars(
        select(TasksItem).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.program_id == program_id,
            tuple_(TasksItem.source_kind, TasksItem.source_ref).in_(wanted),
        )
    )
    return {
        (r.source_kind, r.source_ref): r
        for r in rows
        if r.source_kind is not None and r.source_ref is not None
    }


def program_by_source_kind(ctx: SyncCtx, program_id: str, source_kind: str) -> list[TasksItem]:
    """The ctx user's tasks of a Program made from one kind of source (open or done)."""
    return list(
        ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id,
                TasksItem.program_id == program_id,
                TasksItem.source_kind == source_kind,
            )
        )
    )


def create_tasks(
    ctx: SyncCtx, program_id: str, items: Sequence[TaskFields]
) -> TaskCreateManyResult:
    items = [_caller_source(ctx, f, ["items", i]) for i, f in enumerate(items)]
    program = academics.get_program_row(ctx, program_id)
    defaults = program_settings(ctx, program.id)
    now_local = _now_local(ctx, program)
    created: list[TasksItem] = []
    skipped: list[TaskSkipped] = []
    seen = {
        key: row.id
        for key, row in (
            existing_by_source(
                ctx,
                program.id,
                ((f.source_kind, f.source_ref) for f in items if f.source_ref is not None),
            )
        ).items()
    }
    ends = EndOfLists(ctx, program.id)
    for index, fields in enumerate(items):
        key = (fields.source_kind, fields.source_ref) if fields.source_ref is not None else None
        if key is not None and key in seen:
            skipped.append(TaskSkipped(index=index, task_id=seen[key]))
            continue
        row = create_task_row(
            ctx,
            program,
            fields,
            default_priority=defaults.default_priority,
            ends=ends,
        )
        if key is not None:
            seen[key] = row.id
        created.append(row)
    ctx.db.flush()
    for row in created:
        announce_item(ctx, "created", row, calendar=row.due_date is not None)
    return TaskCreateManyResult(created=[task_out(r, now_local) for r in created], skipped=skipped)


_REQUIRED = {"title", "notes", "priority", "flagged"}
_EDITABLE = {"title", "notes", "location", "due_date", "due_time", "priority", "flagged"}


def update_task(ctx: SyncCtx, inp: TaskUpdateInput) -> Task:
    row = get_item_row(ctx, inp.task_id)
    program = academics.get_program_row(ctx, row.program_id)
    sent = inp.model_fields_set - {"task_id"}
    bad = sorted(f for f in sent & _REQUIRED if getattr(inp, f) is None)
    if bad:
        raise AppError(
            "common.validation", 422, errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad]
        )
    due_date, due_time = _resolved_due(row, inp)
    repeat_rule = row.repeat_rule
    if "repeat" in sent or due_date != row.due_date:
        # A new date or rule takes the month-end anchor again (`rules.anchored`).
        repeat_rule = repeat_text(
            inp.repeat if "repeat" in sent else repeat_out(row.repeat_rule),
            due_date,
            row.repeat_rule,
        )
    if due_date is None and "repeat" not in sent:
        # Clearing the date ends the repeat, as it clears the time.
        repeat_rule = None
    _check_due(due_date, due_time, repeat_rule)
    course_id = inp.course_id if "course_id" in sent else row.course_id
    _guard_managed(row, inp)
    list_id = inp.list_id if "list_id" in sent else row.list_id
    _check_refs(
        ctx,
        program,
        course_id=inp.course_id if "course_id" in sent else None,
        list_id=inp.list_id if "list_id" in sent else None,
    )
    had_due = row.due_date is not None
    changed: list[str] = []
    for name in sorted(sent & _EDITABLE - {"due_date", "due_time"}):
        value = getattr(inp, name)
        if name == "location":
            value = value or None
        if getattr(row, name) != value:
            setattr(row, name, value)
            changed.append(name)
    if (row.due_date, row.due_time) != (due_date, due_time):
        row.due_date, row.due_time = due_date, due_time
        changed.append("due")
    if row.repeat_rule != repeat_rule:
        if row.repeat_rule is None:
            row.repeat_series = _resumed_series(ctx, row)
        row.repeat_rule = repeat_rule
        changed.append("repeat")
    if row.course_id != course_id:
        row.course_id = course_id
        changed.append("course_id")
    if row.list_id != list_id:
        row.list_id = list_id
        row.position = _next_position(ctx, row.program_id, list_id, exclude=row.id)
        changed.append("list_id")
    if changed:
        row.updated_at = ctx.now
        ctx.db.flush()
        announce_item(
            ctx,
            "updated",
            row,
            calendar=row.due_date is not None or had_due,
            changed=changed,
        )
    return task_out(row, _now_local(ctx, program))


def _resolved_due(row: TasksItem, inp: TaskUpdateInput) -> tuple[date | None, time | None]:
    """The due date and time a partial update leaves; clearing the date clears the time."""
    sent = inp.model_fields_set
    due_date = inp.due_date if "due_date" in sent else row.due_date
    due_time = _clean_time(inp.due_time) if "due_time" in sent else row.due_time
    if due_date is None and "due_time" not in sent:
        due_time = None
    return due_date, due_time


def _guard_managed(row: TasksItem, inp: TaskUpdateInput) -> None:
    """A task made from an assessment takes its title, due date and course from it (auto.py);
    a change here would be overwritten by the next sync, so it is refused instead. Sending the
    values it already has is fine."""
    if row.assessment_id is None:
        return
    sent = inp.model_fields_set - {"task_id"}
    due_date, due_time = _resolved_due(row, inp)
    course_id = inp.course_id if "course_id" in sent else row.course_id
    managed = [
        name
        for name, differs in (
            ("title", "title" in sent and inp.title != row.title),
            ("due", (row.due_date, row.due_time) != (due_date, due_time)),
            ("course_id", course_id != row.course_id),
            ("repeat", "repeat" in sent and inp.repeat is not None),
        )
        if differs
    ]
    if managed:
        raise AppError(
            "tasks.managed_by_assessment", 409, assessment_id=row.assessment_id, fields=managed
        )


def _resumed_series(ctx: SyncCtx, row: TasksItem) -> str:
    """The repeat a task without one takes up: its own repeat again (one of its tasks may hold it
    only while no later task does, M05 §3.4), or a new one. A done task has none."""
    if row.completed_at is not None:
        raise AppError("tasks.repeat_needs_open", 409)
    if row.repeat_series is None:
        return new_id()
    going_on = ctx.db.scalar(
        select(TasksItem.id).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.repeat_series == row.repeat_series,
            TasksItem.repeat_rule.is_not(None),
            TasksItem.id != row.id,
        )
    )
    if going_on is not None:
        raise AppError("tasks.repeat_continues", 409, task_id=going_on)
    return row.repeat_series


def set_completed(ctx: SyncCtx, task_id: str, completed: bool) -> Task:
    row = get_item_row(ctx, task_id)
    if completed and row.completed_at is None:
        _finish(ctx, [row])
    elif not completed and row.completed_at is not None:
        row.completed_at = None
        row.updated_at = ctx.now
        ctx.db.flush()
        announce_item(
            ctx, "updated", row, calendar=row.due_date is not None, changed=["completed_at"]
        )
    return item_out(ctx, row)


def _finish(ctx: SyncCtx, rows: Sequence[TasksItem]) -> None:
    """Completes open tasks. A repeating one hands its repeat to a new task due on the next
    repeat date (M05 §3.4), so the completed one stays as it was done."""
    following: list[TasksItem] = []
    for row in rows:
        rule = _take_repeat(ctx, row)
        row.completed_at = row.updated_at = ctx.now
        if rule is not None:
            next_row = _next_occurrence(ctx, row, rule)
            if next_row is not None:
                following.append(next_row)
    ctx.db.flush()
    for row in rows:
        announce_item(
            ctx, "completed", row, calendar=row.due_date is not None, changed=["completed_at"]
        )
    for row in following:
        announce_item(ctx, "created", row, calendar=True)


def _take_repeat(ctx: SyncCtx, row: TasksItem) -> str | None:
    """Takes the repeat off a task being completed, in one statement that only one completion
    can win: the rule, or None when the task had none (or another completion took it)."""
    if row.repeat_rule is None:
        return None
    taken = ctx.db.execute(
        update(TasksItem)
        .where(TasksItem.id == row.id, TasksItem.repeat_rule == row.repeat_rule)
        .values(repeat_rule=None)
        .execution_options(synchronize_session=False)
    )
    rule = row.repeat_rule if cast(CursorResult[Any], taken).rowcount == 1 else None
    set_committed_value(row, "repeat_rule", None)
    return rule


def _next_occurrence(ctx: SyncCtx, row: TasksItem, text: str) -> TasksItem | None:
    """The task after `row` in its repeat, or None once the repeat has ended."""
    rule = rules.parse_rule(text)
    if rule is None or row.due_date is None:
        return None
    program = academics.get_program_row(ctx, row.program_id)
    due = rules.next_due(rule, row.due_date, _now_local(ctx, program).date())
    if due is None:
        return None
    # The next task keeps the month-end anchor of this one (Feb 28 still returns to the 31st).
    rule = rules.anchored(rule, row.due_date, rule)
    text = rules.rule_text(rules.anchored(rule, due, rule))
    next_row = TasksItem(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=row.program_id,
        course_id=row.course_id,
        list_id=row.list_id,
        title=row.title,
        notes=row.notes,
        location=row.location,
        due_date=due,
        due_time=row.due_time,
        priority=row.priority,
        flagged=row.flagged,
        repeat_rule=text,
        repeat_series=row.repeat_series or new_id(),
        position=_next_position(ctx, row.program_id, row.list_id),
        # An import or an announcement matches its own task once; the next task is the user's own.
        source_kind="manual" if row.source_kind in _APP_SOURCES else row.source_kind,
        source_ref=None,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(next_row)
    return next_row


def complete_open(
    ctx: SyncCtx, *, task_ids: Sequence[str] = (), assessment_ids: Sequence[str] = ()
) -> None:
    """Finishes the open ones among these tasks and the tasks of these assessments (for M09,
    when the platform shows the assignments handed in)."""
    if not task_ids and not assessment_ids:
        return
    rows = ctx.db.scalars(
        select(TasksItem).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.completed_at.is_(None),
            or_(TasksItem.id.in_(task_ids), TasksItem.assessment_id.in_(assessment_ids)),
        )
    )
    _finish(ctx, list(rows))


def move_task(ctx: SyncCtx, inp: TaskMoveInput) -> Task:
    row = get_item_row(ctx, inp.task_id)
    program = academics.get_program_row(ctx, row.program_id)
    list_id = inp.list_id if "list_id" in inp.model_fields_set else row.list_id
    _check_refs(ctx, program, course_id=None, list_id=list_id)
    siblings = sorted(
        (
            ctx.db.scalars(
                select(TasksItem).where(
                    TasksItem.user_id == ctx.user_id,
                    TasksItem.program_id == row.program_id,
                    TasksItem.list_id == list_id if list_id else TasksItem.list_id.is_(None),
                    TasksItem.id != row.id,
                )
            )
        ).all(),
        key=lambda i: (i.position, i.created_at),
    )
    if inp.before_task_id is None:
        index = len(siblings)
    else:
        index = next((n for n, s in enumerate(siblings) if s.id == inp.before_task_id), None)
        if index is None:
            raise not_found()
    previous = siblings[index - 1].position if index else None
    following = siblings[index].position if index < len(siblings) else None
    position = rules.position_between(previous, following)
    if not rules.fits_between(position, previous, following):
        # The gap is used up (many moves into one spot): space the whole list out again.
        order = [*siblings[:index], row, *siblings[index:]]
        for n, item in enumerate(order, start=1):
            item.position = n * rules.POSITION_STEP
        position = row.position
    changed: list[str] = []
    if row.list_id != list_id:
        row.list_id = list_id
        changed.append("list_id")
    row.position = position
    row.updated_at = ctx.now
    ctx.db.flush()
    announce_item(ctx, "updated", row, calendar=False, changed=[*changed, "position"])
    return task_out(row, _now_local(ctx, program))


def delete_task(ctx: SyncCtx, task_id: str) -> None:
    row = get_item_row(ctx, task_id)
    if row.assessment_id is not None:
        # It goes with its assessment (or when the assessment loses its due date).
        raise AppError(
            "tasks.managed_by_assessment", 409, assessment_id=row.assessment_id, fields=["delete"]
        )
    had_due = row.due_date is not None
    ctx.db.delete(row)
    ctx.db.flush()
    announce_item(ctx, "deleted", row, calendar=had_due)


def _completed_rows(ctx: SyncCtx, inp: TaskClearInput) -> list[TasksItem]:
    """The completed tasks `clear_completed` deletes (its card counts the same rows)."""
    stmt = _program_query(
        select(TasksItem),
        ctx,
        inp.program_id,
        course_id=inp.course_id,
        in_view=view_condition(ctx, inp.program_id, inp.term_id, list_id=inp.list_id),
    ).where(TasksItem.completed_at.is_not(None), TasksItem.assessment_id.is_(None))
    return list(ctx.db.scalars(stmt.order_by(TasksItem.completed_at.desc())))


def preview_clear_completed(ctx: SyncCtx, inp: TaskClearInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): how many tasks go, the latest by title."""
    academics.get_program_row(ctx, inp.program_id)
    titles = [r.title for r in _completed_rows(ctx, inp)]
    return {
        "changes": [{"field": "tasks", "before": titles[:10], "after": None, "count": len(titles)}]
    }


def clear_completed(ctx: SyncCtx, inp: TaskClearInput) -> TaskClearResult:
    program = academics.get_program_row(ctx, inp.program_id)
    rows = _completed_rows(ctx, inp)
    delete_rows(ctx, program.id, rows)
    return TaskClearResult(deleted=len(rows))


# --- reading tasks --------------------------------------------------------------------------


def shown_in_term(plan: rules.TermPlan, term_id: str | None) -> Any:
    """The tasks a term shows: those that belong to it (`rules.TermPlan`) and those that belong
    to no term, so none is hidden from every term. For None, those that belong to no term."""
    return _in_term(plan.scope(term_id))


def view_condition(
    ctx: SyncCtx,
    program_id: str,
    term_id: str | None,
    *,
    list_id: str | Literal["each"] | None = None,
    plan: rules.TermPlan | None = None,
) -> Any:
    """The filter of a page's view by term and list (M05 §5.1), the one rule its rows, its
    counts, "clear completed" and the "left this page" answer (`left_for`) share; None (no
    filter) without either. A term's view shows the tasks `shown_in_term`. A list's view
    (`list_id`; `"each"` is every list as its own view, for counts grouped by list) also shows
    every task of the term's own lists, also one that belongs to another term (a full-year
    course's, due in the next term), since it was filed there; a Program-wide list still shows
    only the term's tasks."""
    of_list = None if list_id in (None, "each") else TasksItem.list_id == list_id
    if term_id is None:
        return of_list
    shown = shown_in_term(plan or term_plan(ctx, program_id), term_id)
    if list_id is None:
        return shown
    own = select(TasksList.id).where(TasksList.user_id == ctx.user_id, TasksList.term_id == term_id)
    in_term = or_(shown, TasksItem.list_id.in_(own))
    return in_term if of_list is None else and_(of_list, in_term)


def page_shows(
    ctx: SyncCtx, task_id: str, viewing: TaskViewing, plan: rules.TermPlan | None = None
) -> bool:
    """Whether the term page `viewing` shows the task, by its term and open list (not by the
    list's other filters, such as Today or Flagged): `view_condition`."""
    row = get_item_row(ctx, task_id)
    shown = view_condition(ctx, row.program_id, viewing.term_id, list_id=viewing.list_id, plan=plan)
    return ctx.db.scalar(select(TasksItem.id).where(TasksItem.id == row.id, shown)) is not None


def saved(ctx: SyncCtx, task: Task, viewing: TaskViewing | None) -> SavedTask:
    """A task just created on, or edited while shown on, the term page `viewing`, with
    `left_for` (M05 §10): the term it now belongs to when that page no longer shows it because
    its term changed (`TermPlan.of`; the term's own list open on the page still shows it)."""
    out = SavedTask.model_validate({**task.model_dump(), "left_for": None})
    if viewing is None:
        return out
    terms = academics.program_terms(ctx, task.program_id)
    if all(t.id != viewing.term_id for t in terms):
        return out
    plan = plan_of(terms, academics.program_links(ctx, task.program_id))
    belongs = plan.of(task.course_id, task.due_date)
    if not belongs or viewing.term_id in belongs or page_shows(ctx, task.id, viewing, plan):
        return out
    term = next(t for t in terms if t.id == belongs[0])
    out.left_for = TaskTerm(id=term.id, name=term.name)
    return out


def program_rows(
    ctx: SyncCtx,
    program_id: str,
    *,
    term_id: str | None = None,
    open_only: bool = False,
    due_from: date | None = None,
    due_to: date | None = None,
    in_view: Any = None,
) -> list[TasksItem]:
    """Tasks of the Program. `open_only` leaves out completed ones and `due_from`/`due_to` the
    ones due outside those days (or not due at all): completed tasks pile up over the years, so
    readers that do not need them should not load them."""
    stmt = _program_query(select(TasksItem), ctx, program_id, term_id=term_id, in_view=in_view)
    if open_only:
        stmt = stmt.where(TasksItem.completed_at.is_(None))
    return list(ctx.db.scalars(_due_range(stmt, due_from, due_to)))


def _due_range[S: Select[Any]](stmt: S, due_from: date | None, due_to: date | None) -> S:
    if due_from is not None:
        stmt = stmt.where(TasksItem.due_date >= due_from)
    if due_to is not None:
        stmt = stmt.where(TasksItem.due_date <= due_to)
    return stmt


def _program_query[S: Select[Any]](
    stmt: S,
    ctx: SyncCtx,
    program_id: str,
    *,
    term_id: str | None = None,
    course_id: str | None = None,
    in_view: Any = None,
) -> S:
    """`in_view` is `view_condition`, made by a caller with a list or that runs several
    queries; otherwise it is made here for `term_id`."""
    stmt = stmt.where(TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id)
    if in_view is None:
        in_view = view_condition(ctx, program_id, term_id)
    if in_view is not None:
        stmt = stmt.where(in_view)
    if course_id is not None:
        stmt = stmt.where(TasksItem.course_id == course_id)
    return stmt


def _view_where(view: View, today: date, *, open_: bool, done: bool) -> Any:
    """The SQL condition of a view: its unfinished tasks (`open_`) and/or the finished ones it
    would show had they not been finished (`done`). `today` keeps its finished tasks whatever
    their date, like `scheduled`."""
    if view == "completed":
        return TasksItem.completed_at.is_not(None)
    match view:
        case "today":
            shared, unfinished = TasksItem.due_date.is_not(None), TasksItem.due_date <= today
        case "scheduled":
            shared, unfinished = TasksItem.due_date.is_not(None), true()
        case "inbox":
            shared, unfinished = TasksItem.list_id.is_(None), true()
        case "flagged":
            shared, unfinished = TasksItem.flagged.is_(True), true()
        case _:
            shared, unfinished = true(), true()
    parts = []
    if open_:
        parts.append(and_(TasksItem.completed_at.is_(None), unfinished))
    if done:
        parts.append(TasksItem.completed_at.is_not(None))
    return and_(shared, or_(*parts))


_PRIORITY_RANK = case(rules.PRIORITY_RANK, value=TasksItem.priority, else_=len(rules.PRIORITY_RANK))
# Earliest first, undated last, a date without a time before the timed ones.
_DUE_ORDER = (
    TasksItem.due_date.is_(None),
    TasksItem.due_date,
    TasksItem.due_time.is_not(None),
    TasksItem.due_time,
)


def _order_by(sort: str, view: View) -> tuple[Any, ...]:
    if view == "completed":
        return (TasksItem.completed_at.desc(), TasksItem.id.desc())
    match sort:
        case "due":
            return (*_DUE_ORDER, TasksItem.position, TasksItem.id)
        case "priority":
            return (_PRIORITY_RANK, *_DUE_ORDER, TasksItem.position, TasksItem.id)
        case "created":
            return (TasksItem.created_at.desc(), TasksItem.id.desc())
    return (TasksItem.position, TasksItem.created_at, TasksItem.id)


def _sorted(rows: list[TasksItem], sort: str, view: View) -> list[TasksItem]:
    """Python order, for what SQL cannot sort the same way (titles, compared normalized)."""
    if sort == "title" and view != "completed":
        return sorted(rows, key=lambda r: (academic_rules.normalize(r.title), r.id))
    return rows


def query_tasks(ctx: SyncCtx, inp: TaskQueryInput) -> TaskPage:
    """Filters, orders and pages in SQL; only a fuzzy search or the title order (both
    normalized in Python) read every matching row."""
    program = academics.get_program_row(ctx, inp.program_id)
    now_local = _now_local(ctx, program)
    stmt = _program_query(
        select(TasksItem),
        ctx,
        program.id,
        course_id=inp.course_id,
        in_view=view_condition(ctx, program.id, inp.term_id, list_id=inp.list_id),
    )
    if inp.view != "completed":
        stmt = stmt.where(
            _view_where(
                inp.view,
                now_local.date(),
                open_=inp.completed != "only",
                done=inp.completed != "exclude",
            )
        )
    else:
        stmt = stmt.where(_view_where("completed", now_local.date(), open_=False, done=True))
    if inp.source_refs is not None:
        stmt = stmt.where(
            TasksItem.source_kind == inp.source_kind, TasksItem.source_ref.in_(inp.source_refs)
        )
    stmt = _due_range(stmt, inp.due_from, inp.due_to).order_by(*_order_by(inp.sort, inp.view))
    offset = cursor_offset(inp.cursor)
    if inp.search or (inp.sort == "title" and inp.view != "completed"):
        wanted = list(ctx.db.scalars(stmt))
        if inp.search:
            search = inp.search
            wanted = [r for r in wanted if rules.match_score(search, r.title, r.notes) >= 0.35]
        wanted = _sorted(wanted, inp.sort, inp.view)
        total = len(wanted)
        page = wanted[offset : offset + inp.limit]
    else:
        total = ctx.db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
        total = total or 0
        page = list(ctx.db.scalars(stmt.offset(offset).limit(inp.limit)))
    more = offset + inp.limit < total
    return TaskPage(
        items=[task_out(r, now_local) for r in page],
        next_cursor=str(offset + inp.limit) if more else None,
        total=total,
        next_change_in=next_change_in(ctx, program, now_local),
    )


def find_tasks(ctx: SyncCtx, inp: TaskFindInput) -> TaskCandidates:
    program_id = inp.program_id or academics.default_program_id(ctx)
    if program_id is None:
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["program_id"], "code": "missing"}]
        )
    academics.get_program_row(ctx, program_id)
    scored = [
        (rules.match_score(inp.query, r.title, r.notes), r)
        for r in program_rows(ctx, program_id, open_only=not inp.include_completed)
    ]
    best = sorted(
        ((s, r) for s, r in scored if s >= 0.35), key=lambda pair: (-pair[0], pair[1].id)
    )[: inp.limit]
    return TaskCandidates(
        items=[
            TaskCandidate(
                task_id=r.id,
                title=r.title,
                course_id=r.course_id,
                due_date=r.due_date,
                completed=r.completed_at is not None,
                source_kind=r.source_kind,  # pyright: ignore[reportArgumentType]
                assessment_id=r.assessment_id,
                score=s,
            )
            for s, r in best
        ]
    )


def counts(
    ctx: SyncCtx, program_id: str, term_id: str | None, course_id: str | None = None
) -> TaskCounts:
    program = academics.get_program_row(ctx, program_id)
    now_local = _now_local(ctx, program)
    today = now_local.date()
    open_ = TasksItem.completed_at.is_(None)
    due = TasksItem.due_date.is_not(None)
    now_time = now_local.time().replace(tzinfo=None)
    overdue = or_(
        TasksItem.due_date < today,
        and_(TasksItem.due_date == today, TasksItem.due_time < now_time),
    )

    def n(*where: Any) -> Any:
        return func.count().filter(*where)

    columns: Any = select(
        n(open_, due, TasksItem.due_date <= today),
        n(open_, overdue),
        n(open_, due),
        n(open_),
        n(open_, TasksItem.list_id.is_(None)),
        n(open_, TasksItem.flagged),
        n(TasksItem.completed_at.is_not(None)),
    )
    plan = term_plan(ctx, program.id) if term_id is not None else None
    in_term = view_condition(ctx, program.id, term_id, plan=plan)
    stmt = _program_query(columns, ctx, program.id, course_id=course_id, in_view=in_term)
    totals = tuple((ctx.db.execute(stmt)).one())

    def per(column: Any, shown: Any) -> dict[str, int]:
        grouped: Any = select(column, func.count())
        stmt: Any = _program_query(grouped, ctx, program.id, course_id=course_id, in_view=shown)
        stmt = stmt.where(open_, column.is_not(None)).group_by(column)
        result: Any = ctx.db.execute(stmt)
        return dict(result.all())

    # Each list counts what its view shows.
    lists = per(
        TasksItem.list_id, view_condition(ctx, program.id, term_id, list_id="each", plan=plan)
    )
    courses = per(TasksItem.course_id, in_term)
    today_n, overdue_n, scheduled_n, all_n, inbox_n, flagged_n, completed_n = totals
    return TaskCounts(
        today=today_n,
        overdue=overdue_n,
        scheduled=scheduled_n,
        all=all_n,
        inbox=inbox_n,
        flagged=flagged_n,
        completed=completed_n,
        lists=lists,
        courses=courses,
        next_change_in=next_change_in(ctx, program, now_local),
    )


# --- cleanup after academic changes ---------------------------------------------------------


def detach_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    """The courses' own tasks stay, without them. Their assessments go with them (in one
    statement, without `grading.assessment.deleted`) and their tasks with them; they are deleted
    here so the deletion is announced (the foreign key would take them silently)."""
    managed = list(
        ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id,
                TasksItem.course_id.in_(course_ids),
                TasksItem.assessment_id.is_not(None),
            )
        )
    )
    if managed:
        delete_rows(ctx, managed[0].program_id, managed)
    ctx.db.execute(
        update(TasksItem)
        .where(TasksItem.user_id == ctx.user_id, TasksItem.course_id.in_(course_ids))
        .values(course_id=None, updated_at=ctx.now)
    )


def remove_terms(ctx: SyncCtx, term_ids: Sequence[str]) -> None:
    """The terms' lists go and their tasks land in the inbox. Which term a task belongs to is
    derived (`rules.TermPlan`), so the terms' other tasks need nothing."""
    lists = list(
        ctx.db.scalars(
            select(TasksList).where(
                TasksList.user_id == ctx.user_id, TasksList.term_id.in_(term_ids)
            )
        )
    )
    for list_row in lists:
        items = ctx.db.scalars(select(TasksItem).where(TasksItem.list_id == list_row.id))
        _to_inbox(ctx, items)
        ctx.db.delete(list_row)
    ctx.db.flush()


PROGRAM_USAGE_KINDS = ("items", "lists")


def program_usage(ctx: SyncCtx, program_id: str) -> dict[str, int]:
    """What `remove_program` deletes: every todo and list of the Program."""
    counts = [
        ctx.db.scalar(
            select(func.count()).where(model.user_id == ctx.user_id, model.program_id == program_id)
        )
        or 0
        for model in (TasksItem, TasksList)
    ]
    return dict(zip(PROGRAM_USAGE_KINDS, counts, strict=True))


def remove_program(ctx: SyncCtx, program_id: str) -> None:
    ctx.db.execute(
        delete(TasksItem).where(
            TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id
        )
    )
    ctx.db.execute(
        delete(TasksList).where(
            TasksList.user_id == ctx.user_id, TasksList.program_id == program_id
        )
    )
