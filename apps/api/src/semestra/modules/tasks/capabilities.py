"""Task capabilities (M05 §4)."""

from semestra.core.agent_output import CHANGED
from semestra.core.capability import Http, capability
from semestra.core.context import SyncCtx
from semestra.core.errors import agent_hints
from semestra.core.labels import owned_row
from semestra.modules.tasks import service
from semestra.modules.tasks.models import TasksItem, TasksList
from semestra.modules.tasks.schemas import (
    ProgramRef,
    SavedTask,
    Task,
    TaskCandidates,
    TaskClearInput,
    TaskClearResult,
    TaskCompleteInput,
    TaskCounts,
    TaskCountsInput,
    TaskCreateInput,
    TaskCreateManyInput,
    TaskCreateManyResult,
    TaskDeleted,
    TaskFindInput,
    TaskList,
    TaskListCreateInput,
    TaskListDeleteInput,
    TaskListDeleteResult,
    TaskListOrderInput,
    TaskListOut,
    TaskListUpdateInput,
    TaskMoveInput,
    TaskPage,
    TaskQueryInput,
    TaskRef,
    TaskUpdateInput,
)

TAGS = ("tasks",)

# What agents get back (M00 §3.6): no positions, import refs or timestamps.
_TASK_FIELDS = (
    "id", "course_id", "list_id", "title", "notes", "location", "due_date",
    "due_time", "priority", "flagged", "completed_at", "overdue", "repeat", "source_kind",
)  # fmt: skip

# --- lists ----------------------------------------------------------------------------------


agent_hints(
    {
        "tasks.invalid_due": "A due_time needs a due_date; add the date or drop the time.",
        "tasks.repeat_needs_due": "A repeat needs a due_date: the first task is due then.",
        "tasks.repeat_ends_before_due": "A repeat's until is its last due date; it cannot be "
        "before the task's due_date. To move the date past it, send a later until (or "
        "repeat: null) in the same update.",
        "tasks.repeat_needs_open": "Only an open task can repeat; a completed task of a repeat "
        "already made the next one.",
        "tasks.repeat_continues": "This repeat goes on in a later task (task_id); change that "
        "task instead.",
        "tasks.list_name_conflict": "Another list here already has this name; pick a different "
        "name or use that list.",
        "tasks.course_not_in_program": "The course belongs to another Program; use a course from "
        "this Program.",
        "tasks.managed_by_assessment": "This task follows a gradebook assessment; change the "
        "assessment instead (the listed fields follow it).",
    }
)


@capability(
    name="tasks.list.list",
    summary="List the task lists of a Program (term lists and Program-wide lists).",
    description="""Use to find a list id before creating or moving tasks. Tasks without a list are
in the inbox, which is not a list row.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/task-lists"),
    tags=TAGS,
    agent_output_fields=("items.id", "items.term_id", "items.name"),
)
def list_list(ctx: SyncCtx, inp: ProgramRef) -> TaskListOut:
    return service.list_lists(ctx, inp.program_id)


@capability(
    name="tasks.list.create",
    summary="Create a task list, for one term or for the whole Program.",
    description="""Use when the user wants a named list such as 'Errands'. Names are unique within
a term (or within the Program-wide lists). Do not create a list just to file one task: leave
tasks in the inbox unless the user names a list.""",
    effect="write",
    http=Http("POST", "/programs/{program_id}/task-lists"),
    tags=TAGS,
    agent_output_fields=("id", "name", "term_id"),
)
def list_create(ctx: SyncCtx, inp: TaskListCreateInput) -> TaskList:
    return service.create_list(ctx, inp)


@capability(
    name="tasks.list.update",
    record=("list_id", owned_row(TasksList)),
    summary="Rename a task list or change its color or icon.",
    description="""Partial update: only the fields that are sent change. Get the id from
tasks.list.list. Tasks are moved between lists with tasks.item.move.""",
    effect="write",
    http=Http("PATCH", "/task-lists/{list_id}"),
    tags=TAGS,
    agent_output_fields=("id", "name", CHANGED),
)
def list_update(ctx: SyncCtx, inp: TaskListUpdateInput) -> TaskList:
    return service.update_list(ctx, inp)


@capability(
    name="tasks.list.delete",
    summary="Delete a task list; its tasks move to the inbox unless told otherwise.",
    description="""With `delete_tasks` true the list's tasks are deleted for good, so only use
it when the user asked for that. By default the tasks are kept in the inbox.""",
    effect="destructive",
    http=Http("DELETE", "/task-lists/{list_id}"),
    preview=service.preview_list_delete,
    tags=TAGS,
)
def list_delete(ctx: SyncCtx, inp: TaskListDeleteInput) -> TaskListDeleteResult:
    return service.delete_list(ctx, inp.list_id, delete_tasks=inp.delete_tasks)


@capability(
    name="tasks.list.reorder",
    summary="Set the display order of a Program's task lists.",
    description="Lists not named keep their relative order after the named ones.",
    effect="write",
    expose=("http",),  # only the UI reorders
    http=Http("PUT", "/programs/{program_id}/task-list-order"),
    tags=TAGS,
)
def list_reorder(ctx: SyncCtx, inp: TaskListOrderInput) -> TaskListOut:
    return service.reorder_lists(ctx, inp.program_id, inp.list_ids)


# --- tasks ----------------------------------------------------------------------------------


@capability(
    name="tasks.item.query",
    summary="List a Program's tasks by view: today, scheduled, all, completed, inbox, flagged.",
    description="""Use for 'what do I have to do'. `today` includes overdue tasks. For questions
about what is due this week prefer calendar.occurrence.list, which merges tasks with assessment
deadlines and classes. Filter with list_id, term_id, course_id, search and due_from/due_to;
completed tasks are hidden unless the view is `completed` or `completed` is include or only.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/tasks"),
    tags=TAGS,
    agent_core=True,
    agent_default_fields=(
        "title",
        "due_date",
        "due_time",
        "priority",
        "flagged",
        "list_id",
        "course_id",
        "overdue",
        "completed_at",
    ),
)
def item_query(ctx: SyncCtx, inp: TaskQueryInput) -> TaskPage:
    return service.query_tasks(ctx, inp)


@capability(
    name="tasks.item.get",
    summary="Get one task with its notes, due date, priority and source.",
    description="Use when you need the full details of a task you already know the id of.",
    effect="read",
    http=Http("GET", "/tasks/{task_id}"),
    tags=TAGS,
    agent_output_fields=_TASK_FIELDS,
)
def item_get(ctx: SyncCtx, inp: TaskRef) -> Task:
    return service.item_out(ctx, service.get_item_row(ctx, inp.task_id))


@capability(
    name="tasks.item.create",
    summary="Create a task (a to-do or reminder), optionally with a due date, course and list.",
    description="""Always pass the course and due date when the user's words or the current scope
give them. Dates are in the Program's time zone; a time needs a date. The term is inferred from
the course and due date. Omit list_id to put the task in the inbox. For something done regularly
('every Friday', 'weekly reading') create one task with `repeat` and the first due date, not one
task per week. Use tasks.item.create_many for several tasks.""",
    effect="write",
    http=Http("POST", "/programs/{program_id}/tasks"),
    tags=TAGS,
    agent_output_fields=("id", "title", "due_date", "list_id", "course_id"),
    check=service.check_create,
)
def item_create(ctx: SyncCtx, inp: TaskCreateInput) -> SavedTask:
    return service.saved(ctx, service.create_task(ctx, inp.program_id, inp), inp.viewing)


@capability(
    name="tasks.item.create_many",
    summary="Create several tasks at once; items with an already known source are skipped.",
    description="""Use for a list of tasks the user dictates or pastes; tasks in a document go
through imports.session.create. Items whose source_kind and source_ref match an existing task
are skipped and returned with that task's id, so repeating an import does not duplicate them.""",
    effect="write",
    confirm=("items",),
    http=Http("POST", "/programs/{program_id}/tasks:batch"),
    tags=TAGS,
    agent_output_fields=("created.id", "created.title", "created.due_date", "skipped"),
    check=service.check_create_many,
)
def item_create_many(ctx: SyncCtx, inp: TaskCreateManyInput) -> TaskCreateManyResult:
    return service.create_tasks(ctx, inp.program_id, inp.items)


@capability(
    name="tasks.item.update",
    record=("task_id", owned_row(TasksItem)),
    summary="Change a task's title, notes, due date and time, repeat, priority, flag, list or "
    "course.",
    description="""Partial update: only the fields that are sent change; null clears the nullable
ones (due_date, due_time, repeat, course_id, list_id); clearing the due date also ends
the repeat. Use tasks.item.complete to finish a task
and tasks.item.move to reorder it. A task with an assessment_id takes its title, due date and
course from the assessment: changing those is refused (tasks.managed_by_assessment); change the
assessment instead.""",
    effect="write",
    http=Http("PATCH", "/tasks/{task_id}"),
    tags=TAGS,
    agent_output_fields=("id", "title", CHANGED),
    check=service.check_update,
)
def item_update(ctx: SyncCtx, inp: TaskUpdateInput) -> SavedTask:
    # Only a task the page showed can leave it (one opened from a link may be another term's).
    viewing = inp.viewing
    if viewing is not None and not service.page_shows(ctx, inp.task_id, viewing):
        viewing = None
    return service.saved(ctx, service.update_task(ctx, inp), viewing)


@capability(
    name="tasks.item.complete",
    summary="Mark a task done, or reopen it with completed=false.",
    description="""Completing a task never changes grades, even if it came from an assessment.
Completing a repeating task creates the next one (same fields, next due date) that carries the
repeat on; the completed task no longer repeats.""",
    effect="write",
    http=Http("POST", "/tasks/{task_id}:complete"),
    tags=TAGS,
    agent_output_fields=("id", "title", "completed_at"),
)
def item_complete(ctx: SyncCtx, inp: TaskCompleteInput) -> Task:
    return service.set_completed(ctx, inp.task_id, inp.completed)


@capability(
    name="tasks.item.move",
    record=("task_id", owned_row(TasksItem)),
    summary="Move a task to another list (or the inbox) and/or to a place within the list.",
    description="""Send list_id (null = inbox) to change list; leave it out to reorder inside the
current one. before_task_id places the task right before that task, otherwise it goes last.""",
    effect="write",
    http=Http("POST", "/tasks/{task_id}:move"),
    tags=TAGS,
    agent_output_fields=("id", "title", "course_id", "list_id"),
)
def item_move(ctx: SyncCtx, inp: TaskMoveInput) -> Task:
    return service.move_task(ctx, inp)


@capability(
    name="tasks.item.delete",
    summary="Delete a task for good.",
    description="""Irreversible. To finish a task use tasks.item.complete instead; delete only when
the user asks to remove it. A task made from an assessment comes back when the assessment
changes.""",
    effect="destructive",
    http=Http("DELETE", "/tasks/{task_id}"),
    preview=service.preview_item_delete,
    tags=TAGS,
)
def item_delete(ctx: SyncCtx, inp: TaskRef) -> TaskDeleted:
    service.delete_task(ctx, inp.task_id)
    return TaskDeleted()


@capability(
    name="tasks.item.clear_completed",
    summary="Delete the completed tasks of a Program, optionally of one list, term or course.",
    description="""Irreversible; returns how many were deleted. Use only when the user asks to clear
or clean up completed tasks.""",
    effect="destructive",
    http=Http("POST", "/programs/{program_id}/tasks:clear-completed"),
    preview=service.preview_clear_completed,
    tags=TAGS,
)
def item_clear_completed(ctx: SyncCtx, inp: TaskClearInput) -> TaskClearResult:
    return service.clear_completed(ctx, inp)


@capability(
    name="tasks.item.find",
    summary="Find tasks by words of their title ('that lab report').",
    description="""Use whenever the user refers to a task in words and you need its id. If the two
best candidates score similarly, ask which one is meant.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/task-matches"),
    tags=TAGS,
)
def item_find(ctx: SyncCtx, inp: TaskFindInput) -> TaskCandidates:
    return service.find_tasks(ctx, inp)


@capability(
    name="tasks.item.count",
    summary="Counts of unfinished tasks per smart list, list and course (sidebar badges).",
    description="Cheap overview: today, overdue, scheduled, all, inbox, flagged and completed.",
    effect="read",
    http=Http("GET", "/programs/{program_id}/task-counts"),
    tags=TAGS,
)
def counts(ctx: SyncCtx, inp: TaskCountsInput) -> TaskCounts:
    return service.counts(ctx, inp.program_id, inp.term_id, inp.course_id)
