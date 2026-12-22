"""Clean-up when what the LMS data points at goes away (M09 §6), and telling the sync panel
when the user changed an imported object (its "different" list and undo buttons depend on it)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.modules.lms.assignment_fields import rezone_program
from semestra.modules.lms.connection import link_rows
from semestra.modules.lms.sync.stage import UPDATED

# The `changed` names of the fields the sync compares (M09 §4.1).
FOLLOWED = {
    "assessment": {
        "title",
        "due_date",
        "due_time",
        "weight",
        "score_percentage",
        "points_earned",
        "points_possible",
    },
    "task": {"title", "due"},
}


def _sync_changed(ctx: SyncCtx, event: Event) -> None:
    if isinstance(program_id := event.data.get("program_id"), str):
        events.publish(ctx, UPDATED, {"program_id": program_id})


@events.subscribe("academics.program.updated", in_transaction=True)
def on_program_updated(ctx: SyncCtx, event: Event) -> None:
    """Imported deadlines read again in the Program's new zone (M09 §4.1), with the change of
    zone: they are the platform's moments, not changes from it."""
    if not event.changed("timezone"):
        return
    if isinstance(pid := event.data.get("program_id"), str) and rezone_program(ctx, pid):
        _sync_changed(ctx, event)


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_course_deleting(ctx: SyncCtx, event: Event) -> None:
    link_rows.forget_courses(ctx, event.data["course_ids"])


@events.subscribe("academics.program.deleting", in_transaction=True)
def on_program_deleting(ctx: SyncCtx, event: Event) -> None:
    if isinstance(program_id := event.data.get("program_id"), str):
        link_rows.forget_program(ctx, program_id)


@events.subscribe("grading.assessment.deleting", in_transaction=True)
def on_assessment_deleting(ctx: SyncCtx, event: Event) -> None:
    """The assignments can be imported again."""
    if link_rows.forget_targets(ctx, "assessment", _ids(event, "assessment")):
        _sync_changed(ctx, event)


@events.subscribe("tasks.item.deleted")
def on_task_deleted(ctx: SyncCtx, event: Event) -> None:
    """M05 announces deleted tasks after commit (no `deleting` event yet)."""
    if link_rows.forget_targets(ctx, "task", _ids(event, "task")):
        _sync_changed(ctx, event)


@events.subscribe("grading.assessment.updated", in_transaction=True)
def on_assessment_updated(ctx: SyncCtx, event: Event) -> None:
    _on_updated(ctx, event, "assessment")


@events.subscribe("tasks.item.updated")
def on_task_updated(ctx: SyncCtx, event: Event) -> None:
    _on_updated(ctx, event, "task")


def _ids(event: Event, kind: str) -> list[str]:
    """The objects an event is about: a batch (`<kind>_ids`) or one (`<kind>_id`)."""
    ids = event.data.get(f"{kind}_ids") or [event.data.get(f"{kind}_id")]
    return [i for i in ids if isinstance(i, str)]


def _on_updated(ctx: SyncCtx, event: Event, kind: str) -> None:
    changed = set(event.data.get("changed") or [])
    if changed & FOLLOWED[kind] and link_rows.any_imported(ctx, kind, _ids(event, kind)):
        _sync_changed(ctx, event)
