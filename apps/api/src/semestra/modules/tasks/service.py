"""Lists and tasks (M05). Capabilities, subscribers and the auto-task sync call into here."""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any, cast
from zoneinfo import ZoneInfo

from sqlalchemy import (
    CursorResult,
    Select,
    and_,
    case,
    delete,
    func,
    or_,
    select,
    true,
    tuple_,
    update,
)
from sqlalchemy.orm.attributes import set_committed_value

from semestra.core.context import Ctx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import rules as academic_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.settings import service as settings_service
from semestra.modules.tasks import rules
from semestra.modules.tasks.models import TasksItem, TasksList
from semestra.modules.tasks.schemas import (
    Repeat,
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
    TaskUpdateInput,
    View,
)
from semestra.modules.tasks.settings import TasksSettings

# --- loading --------------------------------------------------------------------------------


async def get_item_row(ctx: Ctx, task_id: str) -> TasksItem:
    row = await ctx.db.get(TasksItem, task_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("task", task_id)
    return row


async def get_list_row(ctx: Ctx, list_id: str) -> TasksList:
    row = await ctx.db.get(TasksList, list_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("list", list_id)
    return row


# Targets for the assistant's confirmation cards of deletes (M12 §3.5): what goes, by name.


async def preview_item_delete(ctx: Ctx, inp: TaskRef) -> dict[str, Any]:
    row = await get_item_row(ctx, inp.task_id)
    return {"target": row.title, "changes": []}


async def preview_list_delete(ctx: Ctx, inp: TaskListDeleteInput) -> dict[str, Any]:
    row = await get_list_row(ctx, inp.list_id)
    return {"target": row.name, "changes": [{"field": "delete_tasks", "after": inp.delete_tasks}]}


async def program_settings(ctx: Ctx, program_id: str) -> TasksSettings:
    resolved = await settings_service.get_values(ctx, "tasks", "program", program_id)
    return TasksSettings.model_validate(resolved.values)


def _now_local(ctx: Ctx, program: AcademicsProgram) -> datetime:
    return ctx.now.astimezone(ZoneInfo(program.timezone))


def repeat_out(text: str | None) -> Repeat | None:
    rule = rules.parse_rule(text) if text else None
    if rule is None:
        return None
    return Repeat(
        frequency=rule.frequency,  # pyright: ignore[reportArgumentType]
        interval=rule.interval,
        weekdays=list(rule.weekdays),  # pyright: ignore[reportArgumentType]
        until=rule.until,
    )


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
        term_id=row.term_id,
        course_id=row.course_id,
        list_id=row.list_id,
        title=row.title,
        notes=row.notes,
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


async def item_out(ctx: Ctx, row: TasksItem) -> Task:
    program = await academics.get_program_row(ctx, row.program_id)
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


async def announce_item(
    ctx: Ctx, kind: str, row: TasksItem, *, calendar: bool, changed: Sequence[str] = ()
) -> None:
    data = {
        "task_id": row.id,
        "program_id": row.program_id,
        "course_id": row.course_id,
        "changed": list(changed),
    }
    await events.publish(ctx, f"tasks.item.{kind}", data)
    if calendar:
        await events.publish(ctx, "calendar.changed", {"program_id": row.program_id})


# --- lists ----------------------------------------------------------------------------------


async def _program_lists(ctx: Ctx, program_id: str) -> list[TasksList]:
    rows = await ctx.db.scalars(
        select(TasksList)
        .where(TasksList.user_id == ctx.user_id, TasksList.program_id == program_id)
        .order_by(TasksList.position, TasksList.created_at, TasksList.id)
    )
    return list(rows)


async def list_lists(ctx: Ctx, program_id: str) -> TaskListOut:
    await academics.get_program_row(ctx, program_id)
    return TaskListOut(items=[_list_out(r) for r in await _program_lists(ctx, program_id)])


async def _ensure_unique_name(
    ctx: Ctx, program_id: str, term_id: str | None, name: str, exclude_id: str | None = None
) -> None:
    wanted = academic_rules.normalize(name)
    for other in await _program_lists(ctx, program_id):
        if (
            other.id != exclude_id
            and other.term_id == term_id
            and academic_rules.normalize(other.name) == wanted
        ):
            raise AppError("tasks.list_name_conflict", 409, name=name)


async def create_list(ctx: Ctx, inp: TaskListCreateInput) -> TaskList:
    program = await academics.get_program_row(ctx, inp.program_id)
    if inp.term_id is not None:
        term = await academics.get_term_row(ctx, inp.term_id)
        if term.program_id != program.id:
            raise not_found()
    await _ensure_unique_name(ctx, program.id, inp.term_id, inp.name)
    existing = await _program_lists(ctx, program.id)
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
    await ctx.db.flush()
    await events.publish(ctx, "tasks.list.created", {"list_id": row.id, "program_id": program.id})
    return _list_out(row)


async def update_list(ctx: Ctx, inp: TaskListUpdateInput) -> TaskList:
    row = await get_list_row(ctx, inp.list_id)
    sent = inp.model_fields_set - {"list_id"}
    if "name" in sent:
        if inp.name is None:
            raise AppError(
                "common.validation", 422, errors=[{"loc": ["name"], "code": "none_not_allowed"}]
            )
        await _ensure_unique_name(ctx, row.program_id, row.term_id, inp.name, row.id)
        row.name = inp.name
    if "color" in sent:
        row.color = inp.color
    if "icon" in sent:
        row.icon = inp.icon
    row.updated_at = ctx.now
    await ctx.db.flush()
    await events.publish(
        ctx, "tasks.list.updated", {"list_id": row.id, "program_id": row.program_id}
    )
    return _list_out(row)


async def delete_list(ctx: Ctx, list_id: str, *, delete_tasks: bool) -> TaskListDeleteResult:
    row = await get_list_row(ctx, list_id)
    items = list(await ctx.db.scalars(select(TasksItem).where(TasksItem.list_id == row.id)))
    # An assessment's task goes only with its assessment, so it moves to the inbox instead.
    doomed = [r for r in items if r.assessment_id is None] if delete_tasks else []
    kept = [r for r in items if r not in doomed]
    result = TaskListDeleteResult(deleted_task_count=len(doomed), moved_task_count=len(kept))
    await delete_rows(ctx, row.program_id, doomed)
    await to_inbox(ctx, kept)
    await ctx.db.delete(row)
    await ctx.db.flush()
    await events.publish(
        ctx, "tasks.list.deleted", {"list_id": list_id, "program_id": row.program_id}
    )
    return result


async def delete_rows(ctx: Ctx, program_id: str, rows: Sequence[TasksItem]) -> None:
    """Deletes tasks in one statement and announces them as one `tasks.item.deleted` with
    `task_ids` (the LMS module forgets what it imported as those tasks)."""
    if not rows:
        return
    ids = [r.id for r in rows]
    await ctx.db.execute(delete(TasksItem).where(TasksItem.id.in_(ids)))
    await events.publish(
        ctx, "tasks.item.deleted", {"task_ids": ids, "program_id": program_id, "changed": []}
    )
    if any(r.due_date for r in rows):
        await events.publish(ctx, "calendar.changed", {"program_id": program_id})


async def to_inbox(ctx: Ctx, items: Iterable[TasksItem]) -> None:
    """Moves tasks to the end of the Program's inbox, keeping their relative order."""
    ordered = sorted(items, key=lambda i: (i.position, i.created_at))
    if not ordered:
        return
    top = await ctx.db.scalar(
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
    await ctx.db.flush()


async def reorder_lists(ctx: Ctx, program_id: str, list_ids: Sequence[str]) -> TaskListOut:
    await academics.get_program_row(ctx, program_id)
    rows = await _program_lists(ctx, program_id)
    by_id = {r.id: r for r in rows}
    missing = next((i for i in list_ids if i not in by_id), None)
    if missing is not None:
        raise not_found("list", missing)
    named = list(dict.fromkeys(list_ids))
    order = [by_id[i] for i in named] + [r for r in rows if r.id not in set(named)]
    for position, row in enumerate(order):
        row.position = position
    await ctx.db.flush()
    await events.publish(ctx, "tasks.list.updated", {"list_id": None, "program_id": program_id})
    return TaskListOut(items=[_list_out(r) for r in order])


# --- creating and changing tasks -----------------------------------------------------------


def _clean_time(value: time | None) -> time | None:
    return None if value is None else value.replace(second=0, microsecond=0, tzinfo=None)


async def _next_position(
    ctx: Ctx, program_id: str, list_id: str | None, *, exclude: str | None = None
) -> float:
    stmt = select(func.max(TasksItem.position)).where(
        TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id
    )
    stmt = stmt.where(TasksItem.list_id == list_id if list_id else TasksItem.list_id.is_(None))
    if exclude:
        stmt = stmt.where(TasksItem.id != exclude)
    top = await ctx.db.scalar(stmt)
    return rules.position_between(top, None)


@dataclass(frozen=True)
class TermLookup:
    """A Program's terms and which of them some courses run in, loaded once for a batch."""

    terms: Sequence[AcademicsTerm]
    course_terms: dict[str, set[str]]
    today: date

    def infer(self, course_id: str, due: date | None) -> str | None:
        """The course's term that contains the due date, else the one running today, else its
        earliest term (M05 §3). Year-long tasks therefore follow their due date."""
        own = self.course_terms.get(course_id, set())
        terms = [t for t in self.terms if t.id in own]
        if not terms:
            return None
        for day in (due, self.today):
            if day is not None:
                for term in terms:
                    if term.start_date <= day <= term.end_date:
                        return term.id
        return terms[0].id

    def runs_in(self, course_id: str, term_id: str | None) -> bool:
        return term_id is not None and term_id in self.course_terms.get(course_id, set())


_UNSET: Any = object()


def settle(
    terms: TermLookup | None,
    course_id: str | None,
    due: date | None,
    *,
    list_term: str | None,
    current: str | None,
    refresh: bool = False,
) -> tuple[str | None, bool]:
    """The one rule of a task's term (M05 §3), as `(term_id, stays_in_list)`: a term's list puts
    its tasks in that term; a course's task is in one of the course's terms (the one it is in, or
    inferred from the due date when `refresh` or it is not in one); other tasks keep theirs. A
    course's task cannot stay in a term's list of a term the course is not in. `terms` covers
    `course_id`."""
    if list_term is not None and (
        course_id is None or (terms and terms.runs_in(course_id, list_term))
    ):
        return list_term, True
    if course_id is None or terms is None:
        return current, list_term is None
    if not refresh and terms.runs_in(course_id, current):
        return current, list_term is None
    return terms.infer(course_id, due), list_term is None


def placed_term(
    terms: TermLookup | None,
    course_id: str | None,
    due: date | None,
    *,
    list_term: str | None,
    current: str | None,
    asked: str | None = _UNSET,
    refresh: bool = False,
) -> str | None:
    """`settle` for a write the user (or Sem) asked for: a term or list that contradicts the
    rule is refused, never swapped for another one."""
    if asked is not _UNSET and list_term is not None and asked != list_term:
        raise AppError("tasks.list_in_other_term", 422, term_id=asked, list_term_id=list_term)
    if course_id is not None and terms is not None:
        for term_id in (asked if asked is not _UNSET else None, list_term):
            if term_id is not None and not terms.runs_in(course_id, term_id):
                raise AppError(
                    "tasks.course_not_in_term", 422, course_id=course_id, term_id=term_id
                )
    if asked is not _UNSET:
        if course_id is not None and asked is None:
            raise AppError("tasks.course_not_in_term", 422, course_id=course_id, term_id=None)
        current, refresh = asked, False
    return settle(terms, course_id, due, list_term=list_term, current=current, refresh=refresh)[0]


async def term_lookup(ctx: Ctx, program: AcademicsProgram, course_ids: Iterable[str]) -> TermLookup:
    rows = await academics.courses_by_id(ctx, list(dict.fromkeys(course_ids)))
    courses = await academics.courses_out(ctx, program, rows)
    return TermLookup(
        terms=await academics.program_terms(ctx, program.id),
        course_terms={c.id: set(c.term_ids) for c in courses},
        today=academics.program_today(ctx, program),
    )


async def _lookup_for(
    ctx: Ctx, program: AcademicsProgram, course_id: str | None
) -> TermLookup | None:
    return None if course_id is None else await term_lookup(ctx, program, [course_id])


async def list_term_of(ctx: Ctx, list_id: str | None) -> str | None:
    row = await ctx.db.get(TasksList, list_id) if list_id else None
    return row.term_id if row is not None else None


async def _check_refs(
    ctx: Ctx,
    program: AcademicsProgram,
    *,
    term_id: str | None,
    course_id: str | None,
    list_id: str | None,
) -> TasksList | None:
    """Every referenced entity must exist and belong to the Program. Returns the list row."""
    if term_id is not None:
        term = await academics.get_term_row(ctx, term_id)
        if term.program_id != program.id:
            raise not_found()
    if course_id is not None:
        course = await academics.get_course_row(ctx, course_id)
        if course.program_id != program.id:
            raise AppError("tasks.course_not_in_program", 422, course_id=course_id)
    if list_id is None:
        return None
    row = await get_list_row(ctx, list_id)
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


async def create_task_row(
    ctx: Ctx,
    program: AcademicsProgram,
    fields: TaskFields,
    *,
    default_priority: str,
    completed_at: datetime | None = None,
    terms: TermLookup | None = None,
) -> TasksItem:
    """Validates and inserts one task (no events). Shared by the capabilities and auto tasks.
    A batch passes `terms` loaded once for all its courses."""
    repeat_rule = repeat_text(fields.repeat, fields.due_date)
    _check_due(fields.due_date, fields.due_time, repeat_rule)
    if repeat_rule is not None and completed_at is not None:
        raise AppError("tasks.repeat_needs_open", 409)
    list_row = await _check_refs(
        ctx, program, term_id=fields.term_id, course_id=fields.course_id, list_id=fields.list_id
    )
    if terms is None:
        terms = await _lookup_for(ctx, program, fields.course_id)
    term_id = placed_term(
        terms,
        fields.course_id,
        fields.due_date,
        list_term=list_row.term_id if list_row is not None else None,
        current=None,
        asked=fields.term_id if fields.term_id is not None else _UNSET,
    )
    row = TasksItem(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=program.id,
        term_id=term_id,
        course_id=fields.course_id,
        list_id=fields.list_id,
        title=fields.title,
        notes=fields.notes,
        due_date=fields.due_date,
        due_time=_clean_time(fields.due_time),
        priority=fields.priority or default_priority,
        flagged=fields.flagged,
        completed_at=completed_at,
        repeat_rule=repeat_rule,
        repeat_series=new_id() if repeat_rule is not None else None,
        position=await _next_position(ctx, program.id, fields.list_id),
        source_kind=fields.source_kind,
        source_ref=fields.source_ref,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    await ctx.db.flush()
    return row


# LMS tasks are made by the import, which tracks them; the assistant or an MCP client must not
# make one.
_APP_SOURCES = {"lms"}


def _caller_source(ctx: Ctx, fields: TaskFields, loc: list[str | int]) -> TaskFields:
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


async def check_create(ctx: Ctx, inp: TaskCreateInput) -> None:
    _caller_source(ctx, inp, [])


async def check_create_many(ctx: Ctx, inp: TaskCreateManyInput) -> None:
    for i, fields in enumerate(inp.items):
        _caller_source(ctx, fields, ["items", i])


async def check_update(ctx: Ctx, inp: TaskUpdateInput) -> None:
    _guard_managed(await get_item_row(ctx, inp.task_id), inp)


async def create_task(ctx: Ctx, program_id: str, fields: TaskFields) -> Task:
    fields = _caller_source(ctx, fields, [])
    program = await academics.get_program_row(ctx, program_id)
    defaults = await program_settings(ctx, program.id)
    row = await create_task_row(ctx, program, fields, default_priority=defaults.default_priority)
    await announce_item(ctx, "created", row, calendar=row.due_date is not None)
    return task_out(row, _now_local(ctx, program))


async def existing_by_source(
    ctx: Ctx, keys: Iterable[tuple[str, str]]
) -> dict[tuple[str, str], TasksItem]:
    """The ctx user's tasks with these (source kind, source ref) pairs, in one query."""
    wanted = set(keys)
    if not wanted:
        return {}
    rows = await ctx.db.scalars(
        select(TasksItem).where(
            TasksItem.user_id == ctx.user_id,
            tuple_(TasksItem.source_kind, TasksItem.source_ref).in_(wanted),
        )
    )
    return {
        (r.source_kind, r.source_ref): r
        for r in rows
        if r.source_kind is not None and r.source_ref is not None
    }


async def create_tasks(
    ctx: Ctx, program_id: str, items: Sequence[TaskFields]
) -> TaskCreateManyResult:
    items = [_caller_source(ctx, f, ["items", i]) for i, f in enumerate(items)]
    program = await academics.get_program_row(ctx, program_id)
    defaults = await program_settings(ctx, program.id)
    now_local = _now_local(ctx, program)
    created: list[TasksItem] = []
    skipped: list[TaskSkipped] = []
    seen = {
        key: row.id
        for key, row in (
            await existing_by_source(
                ctx, ((f.source_kind, f.source_ref) for f in items if f.source_ref is not None)
            )
        ).items()
    }
    terms = await term_lookup(ctx, program, (f.course_id for f in items if f.course_id))
    for index, fields in enumerate(items):
        key = (fields.source_kind, fields.source_ref) if fields.source_ref is not None else None
        if key is not None and key in seen:
            skipped.append(TaskSkipped(index=index, task_id=seen[key]))
            continue
        row = await create_task_row(
            ctx, program, fields, default_priority=defaults.default_priority, terms=terms
        )
        if key is not None:
            seen[key] = row.id
        created.append(row)
    for row in created:
        await announce_item(ctx, "created", row, calendar=row.due_date is not None)
    return TaskCreateManyResult(created=[task_out(r, now_local) for r in created], skipped=skipped)


_REQUIRED = {"title", "notes", "priority", "flagged"}
_EDITABLE = {"title", "notes", "due_date", "due_time", "priority", "flagged"}


async def update_task(ctx: Ctx, inp: TaskUpdateInput) -> Task:
    row = await get_item_row(ctx, inp.task_id)
    program = await academics.get_program_row(ctx, row.program_id)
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
    term_id = inp.term_id if "term_id" in sent else row.term_id
    list_row = await _check_refs(
        ctx,
        program,
        term_id=inp.term_id if "term_id" in sent else None,
        course_id=inp.course_id if "course_id" in sent else None,
        list_id=inp.list_id if "list_id" in sent else None,
    )
    had_due = row.due_date is not None
    changed: list[str] = []
    for name in sorted(sent & _EDITABLE - {"due_date", "due_time"}):
        value = getattr(inp, name)
        if getattr(row, name) != value:
            setattr(row, name, value)
            changed.append(name)
    if (row.due_date, row.due_time) != (due_date, due_time):
        row.due_date, row.due_time = due_date, due_time
        changed.append("due")
    if row.repeat_rule != repeat_rule:
        if row.repeat_rule is None:
            row.repeat_series = await _resumed_series(ctx, row)
        row.repeat_rule = repeat_rule
        changed.append("repeat")
    if sent & {"term_id", "course_id", "list_id"} or "due" in changed:
        term_id = placed_term(
            await _lookup_for(ctx, program, course_id),
            course_id,
            due_date,
            list_term=list_row.term_id
            if list_row is not None
            else await list_term_of(ctx, list_id),
            current=row.term_id,
            asked=inp.term_id if "term_id" in sent else _UNSET,
            # A new course or date: the term follows them again.
            refresh="course_id" in sent or "due" in changed,
        )
    for name, value in (("term_id", term_id), ("course_id", course_id)):
        if getattr(row, name) != value:
            setattr(row, name, value)
            changed.append(name)
    if row.list_id != list_id:
        row.list_id = list_id
        row.position = await _next_position(ctx, row.program_id, list_id, exclude=row.id)
        changed.append("list_id")
    if changed:
        row.updated_at = ctx.now
        await ctx.db.flush()
        await announce_item(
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


async def _resumed_series(ctx: Ctx, row: TasksItem) -> str:
    """The repeat a task without one takes up: its own repeat again (one of its tasks may hold it
    only while no later task does, M05 §3.4), or a new one. A done task has none."""
    if row.completed_at is not None:
        raise AppError("tasks.repeat_needs_open", 409)
    if row.repeat_series is None:
        return new_id()
    going_on = await ctx.db.scalar(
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


async def set_completed(ctx: Ctx, task_id: str, completed: bool) -> Task:
    row = await get_item_row(ctx, task_id)
    if completed and row.completed_at is None:
        await _finish(ctx, [row])
    elif not completed and row.completed_at is not None:
        row.completed_at = None
        row.updated_at = ctx.now
        await ctx.db.flush()
        await announce_item(
            ctx, "updated", row, calendar=row.due_date is not None, changed=["completed_at"]
        )
    return await item_out(ctx, row)


async def _finish(ctx: Ctx, rows: Sequence[TasksItem]) -> None:
    """Completes open tasks. A repeating one hands its repeat to a new task due on the next
    repeat date (M05 §3.4), so the completed one stays as it was done."""
    following: list[TasksItem] = []
    for row in rows:
        rule = await _take_repeat(ctx, row)
        row.completed_at = row.updated_at = ctx.now
        if rule is not None:
            next_row = await _next_occurrence(ctx, row, rule)
            if next_row is not None:
                following.append(next_row)
    await ctx.db.flush()
    for row in rows:
        await announce_item(
            ctx, "completed", row, calendar=row.due_date is not None, changed=["completed_at"]
        )
    for row in following:
        await announce_item(ctx, "created", row, calendar=True)


async def _take_repeat(ctx: Ctx, row: TasksItem) -> str | None:
    """Takes the repeat off a task being completed, in one statement that only one completion
    can win: the rule, or None when the task had none (or another completion took it)."""
    if row.repeat_rule is None:
        return None
    taken = await ctx.db.execute(
        update(TasksItem)
        .where(TasksItem.id == row.id, TasksItem.repeat_rule == row.repeat_rule)
        .values(repeat_rule=None)
        .execution_options(synchronize_session=False)
    )
    rule = row.repeat_rule if cast(CursorResult[Any], taken).rowcount == 1 else None
    set_committed_value(row, "repeat_rule", None)
    return rule


async def _next_occurrence(ctx: Ctx, row: TasksItem, text: str) -> TasksItem | None:
    """The task after `row` in its repeat, or None once the repeat has ended."""
    rule = rules.parse_rule(text)
    if rule is None or row.due_date is None:
        return None
    program = await academics.get_program_row(ctx, row.program_id)
    due = rules.next_due(rule, row.due_date, _now_local(ctx, program).date())
    if due is None:
        return None
    # The next task keeps the month-end anchor of this one (Feb 28 still returns to the 31st).
    rule = rules.anchored(rule, row.due_date, rule)
    text = rules.rule_text(rules.anchored(rule, due, rule))
    term_id, _ = settle(
        await _lookup_for(ctx, program, row.course_id),
        row.course_id,
        due,
        list_term=await list_term_of(ctx, row.list_id),
        current=row.term_id,
        refresh=True,
    )
    next_row = TasksItem(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=row.program_id,
        term_id=term_id,
        course_id=row.course_id,
        list_id=row.list_id,
        title=row.title,
        notes=row.notes,
        due_date=due,
        due_time=row.due_time,
        priority=row.priority,
        flagged=row.flagged,
        repeat_rule=text,
        repeat_series=row.repeat_series or new_id(),
        position=await _next_position(ctx, row.program_id, row.list_id),
        # An import matches its own item once; the next task is the user's own.
        source_kind="manual" if row.source_kind == "lms" else row.source_kind,
        source_ref=None,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(next_row)
    return next_row


async def complete_open(
    ctx: Ctx, *, task_ids: Sequence[str] = (), assessment_ids: Sequence[str] = ()
) -> None:
    """Finishes the open ones among these tasks and the tasks of these assessments (for M09,
    when the platform shows the assignments handed in)."""
    if not task_ids and not assessment_ids:
        return
    rows = await ctx.db.scalars(
        select(TasksItem).where(
            TasksItem.user_id == ctx.user_id,
            TasksItem.completed_at.is_(None),
            or_(TasksItem.id.in_(task_ids), TasksItem.assessment_id.in_(assessment_ids)),
        )
    )
    await _finish(ctx, list(rows))


async def move_task(ctx: Ctx, inp: TaskMoveInput) -> Task:
    row = await get_item_row(ctx, inp.task_id)
    program = await academics.get_program_row(ctx, row.program_id)
    list_id = inp.list_id if "list_id" in inp.model_fields_set else row.list_id
    list_row = await _check_refs(ctx, program, term_id=None, course_id=None, list_id=list_id)
    siblings = sorted(
        (
            await ctx.db.scalars(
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
        term_id = placed_term(
            await _lookup_for(ctx, program, row.course_id),
            row.course_id,
            row.due_date,
            list_term=list_row.term_id if list_row is not None else None,
            current=row.term_id,
        )
        if row.term_id != term_id:
            row.term_id = term_id
            changed.append("term_id")
    row.position = position
    row.updated_at = ctx.now
    await ctx.db.flush()
    await announce_item(ctx, "updated", row, calendar=False, changed=[*changed, "position"])
    return task_out(row, _now_local(ctx, program))


async def delete_task(ctx: Ctx, task_id: str) -> None:
    row = await get_item_row(ctx, task_id)
    if row.assessment_id is not None:
        # It goes with its assessment (or when the assessment loses its due date).
        raise AppError(
            "tasks.managed_by_assessment", 409, assessment_id=row.assessment_id, fields=["delete"]
        )
    had_due = row.due_date is not None
    await ctx.db.delete(row)
    await ctx.db.flush()
    await announce_item(ctx, "deleted", row, calendar=had_due)


async def _completed_rows(ctx: Ctx, inp: TaskClearInput) -> list[TasksItem]:
    """The completed tasks `clear_completed` deletes (its card counts the same rows)."""
    term_id = inp.term_id
    stmt = _program_query(
        select(TasksItem),
        ctx,
        inp.program_id,
        term_id=term_id,
        course_id=inp.course_id,
        list_id=inp.list_id,
    ).where(TasksItem.completed_at.is_not(None), TasksItem.assessment_id.is_(None))
    return list(await ctx.db.scalars(stmt.order_by(TasksItem.completed_at.desc())))


async def preview_clear_completed(ctx: Ctx, inp: TaskClearInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): how many tasks go, the latest by title."""
    await academics.get_program_row(ctx, inp.program_id)
    titles = [r.title for r in await _completed_rows(ctx, inp)]
    return {
        "changes": [{"field": "tasks", "before": titles[:10], "after": None, "count": len(titles)}]
    }


async def clear_completed(ctx: Ctx, inp: TaskClearInput) -> TaskClearResult:
    program = await academics.get_program_row(ctx, inp.program_id)
    rows = await _completed_rows(ctx, inp)
    await delete_rows(ctx, program.id, rows)
    return TaskClearResult(deleted=len(rows))


# --- reading tasks --------------------------------------------------------------------------


def _term_filter(term_id: str | None) -> Any:
    """A term's view includes tasks that belong to no term, so none is hidden from every term."""
    if term_id is None:
        return None
    return (TasksItem.term_id == term_id) | TasksItem.term_id.is_(None)


async def program_rows(
    ctx: Ctx,
    program_id: str,
    *,
    term_id: str | None = None,
    course_id: str | None = None,
    list_id: str | None = None,
    open_only: bool = False,
    due_from: date | None = None,
    due_to: date | None = None,
) -> list[TasksItem]:
    """Tasks of the Program. `open_only` leaves out completed ones and `due_from`/`due_to` the
    ones due outside those days (or not due at all): completed tasks pile up over the years, so
    readers that do not need them should not load them."""
    stmt = _program_query(
        select(TasksItem), ctx, program_id, term_id=term_id, course_id=course_id, list_id=list_id
    )
    if open_only:
        stmt = stmt.where(TasksItem.completed_at.is_(None))
    return list(await ctx.db.scalars(_due_range(stmt, due_from, due_to)))


def _due_range[S: Select[Any]](stmt: S, due_from: date | None, due_to: date | None) -> S:
    if due_from is not None:
        stmt = stmt.where(TasksItem.due_date >= due_from)
    if due_to is not None:
        stmt = stmt.where(TasksItem.due_date <= due_to)
    return stmt


def _program_query[S: Select[Any]](
    stmt: S,
    ctx: Ctx,
    program_id: str,
    *,
    term_id: str | None = None,
    course_id: str | None = None,
    list_id: str | None = None,
) -> S:
    stmt = stmt.where(TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id)
    if (cond := _term_filter(term_id)) is not None:
        stmt = stmt.where(cond)
    if course_id is not None:
        stmt = stmt.where(TasksItem.course_id == course_id)
    if list_id is not None:
        stmt = stmt.where(TasksItem.list_id == list_id)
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


async def query_tasks(ctx: Ctx, inp: TaskQueryInput) -> TaskPage:
    """Filters, orders and pages in SQL; only a fuzzy search or the title order (both
    normalized in Python) read every matching row."""
    program = await academics.get_program_row(ctx, inp.program_id)
    now_local = _now_local(ctx, program)
    term_id = inp.term_id
    stmt = _program_query(
        select(TasksItem),
        ctx,
        program.id,
        term_id=term_id,
        course_id=inp.course_id,
        list_id=inp.list_id,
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
    offset = int(inp.cursor) if inp.cursor and inp.cursor.isdigit() else 0
    if inp.search or (inp.sort == "title" and inp.view != "completed"):
        wanted = list(await ctx.db.scalars(stmt))
        if inp.search:
            search = inp.search
            wanted = [r for r in wanted if rules.match_score(search, r.title, r.notes) >= 0.35]
        wanted = _sorted(wanted, inp.sort, inp.view)
        total = len(wanted)
        page = wanted[offset : offset + inp.limit]
    else:
        total = await ctx.db.scalar(
            select(func.count()).select_from(stmt.order_by(None).subquery())
        )
        total = total or 0
        page = list(await ctx.db.scalars(stmt.offset(offset).limit(inp.limit)))
    more = offset + inp.limit < total
    return TaskPage(
        items=[task_out(r, now_local) for r in page],
        next_cursor=str(offset + inp.limit) if more else None,
        total=total,
    )


async def find_tasks(ctx: Ctx, inp: TaskFindInput) -> TaskCandidates:
    program_id = inp.program_id or (ctx.scope.program_id if ctx.scope else None)
    if program_id is None:
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["program_id"], "code": "missing"}]
        )
    await academics.get_program_row(ctx, program_id)
    scored = [
        (rules.match_score(inp.query, r.title, r.notes), r)
        for r in await program_rows(ctx, program_id, open_only=not inp.include_completed)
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


async def counts(
    ctx: Ctx, program_id: str, term_id: str | None, course_id: str | None = None
) -> TaskCounts:
    program = await academics.get_program_row(ctx, program_id)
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
    stmt = _program_query(columns, ctx, program.id, term_id=term_id, course_id=course_id)
    totals = tuple((await ctx.db.execute(stmt)).one())

    async def per(column: Any) -> dict[str, int]:
        grouped: Any = select(column, func.count())
        stmt: Any = _program_query(grouped, ctx, program.id, term_id=term_id, course_id=course_id)
        stmt = stmt.where(open_, column.is_not(None)).group_by(column)
        result: Any = await ctx.db.execute(stmt)
        return dict(result.all())

    lists = await per(TasksItem.list_id)
    courses = await per(TasksItem.course_id)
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
    )


# --- cleanup after academic changes ---------------------------------------------------------


async def detach_course(ctx: Ctx, course_id: str) -> None:
    """The course's own tasks stay, without it. Its assessments go with it (in one statement,
    without `grading.assessment.deleted`) and their tasks with them; they are deleted here so
    the deletion is announced (the foreign key would take them silently)."""
    managed = list(
        await ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id,
                TasksItem.course_id == course_id,
                TasksItem.assessment_id.is_not(None),
            )
        )
    )
    if managed:
        await delete_rows(ctx, managed[0].program_id, managed)
    await ctx.db.execute(
        update(TasksItem)
        .where(TasksItem.user_id == ctx.user_id, TasksItem.course_id == course_id)
        .values(course_id=None, updated_at=ctx.now)
    )


async def settle_rows(
    ctx: Ctx, program: AcademicsProgram, rows: Sequence[TasksItem]
) -> list[TasksItem]:
    """Brings these tasks of one Program back in line with the rule of a task's term (`settle`)
    after something outside the tasks changed under them; returns the ones it changed. A task
    whose course left the term of its list goes to the inbox (as when a term is deleted)."""
    terms = await term_lookup(ctx, program, (r.course_id for r in rows if r.course_id))
    list_ids = {r.list_id for r in rows if r.list_id}
    list_terms = (
        dict(
            (
                await ctx.db.execute(
                    select(TasksList.id, TasksList.term_id).where(TasksList.id.in_(list_ids))
                )
            ).all()
        )
        if list_ids
        else {}
    )
    changed: list[TasksItem] = []
    unfiled: list[TasksItem] = []
    for row in rows:
        term_id, stays = settle(
            terms,
            row.course_id,
            row.due_date,
            list_term=list_terms.get(row.list_id) if row.list_id else None,
            current=row.term_id,
        )
        if not stays:
            unfiled.append(row)
        if term_id != row.term_id or not stays:
            row.term_id = term_id
            row.updated_at = ctx.now
            changed.append(row)
    await to_inbox(ctx, unfiled)
    await ctx.db.flush()
    return changed


async def follow_course_terms(ctx: Ctx, course_id: str, program_id: str) -> None:
    """A course's terms changed (M05 §3): its tasks in a term it left move to one of its terms,
    and those in a list of such a term to the inbox. Runs after the academics commit, so each
    change is announced."""
    rows = list(
        await ctx.db.scalars(
            select(TasksItem).where(
                TasksItem.user_id == ctx.user_id, TasksItem.course_id == course_id
            )
        )
    )
    if not rows:
        return
    program = await academics.get_program_row(ctx, program_id)
    for row in await settle_rows(ctx, program, rows):
        # A term's calendar shows the term's tasks.
        await announce_item(
            ctx, "updated", row, calendar=row.due_date is not None, changed=["term_id", "list_id"]
        )


async def settle_account(ctx: Ctx) -> None:
    """Every task of the user in line with the rule of a task's term (after a backup import,
    which may hold tasks written before the rule)."""
    rows = list(await ctx.db.scalars(select(TasksItem).where(TasksItem.user_id == ctx.user_id)))
    by_program: dict[str, list[TasksItem]] = {}
    for row in rows:
        by_program.setdefault(row.program_id, []).append(row)
    for program_id, group in by_program.items():
        await settle_rows(ctx, await academics.get_program_row(ctx, program_id), group)


async def remove_term(ctx: Ctx, term_id: str) -> None:
    """The term's lists go; their tasks (and the term's other tasks) lose the term and the
    former land in the inbox."""
    lists = list(await ctx.db.scalars(select(TasksList).where(TasksList.term_id == term_id)))
    for list_row in lists:
        items = await ctx.db.scalars(select(TasksItem).where(TasksItem.list_id == list_row.id))
        await to_inbox(ctx, items)
        await ctx.db.delete(list_row)
    await ctx.db.execute(
        update(TasksItem)
        .where(TasksItem.user_id == ctx.user_id, TasksItem.term_id == term_id)
        .values(term_id=None, updated_at=ctx.now)
    )
    await ctx.db.flush()


async def remove_program(ctx: Ctx, program_id: str) -> None:
    await ctx.db.execute(
        delete(TasksItem).where(
            TasksItem.user_id == ctx.user_id, TasksItem.program_id == program_id
        )
    )
    await ctx.db.execute(
        delete(TasksList).where(
            TasksList.user_id == ctx.user_id, TasksList.program_id == program_id
        )
    )
