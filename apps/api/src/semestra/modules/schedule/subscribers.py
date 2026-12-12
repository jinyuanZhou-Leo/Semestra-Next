"""Clean-up and set-up on academics events (M04 §4)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.modules.schedule import cleanup, event_types
from semestra.modules.schedule.calendar import CALENDAR_CHANGED, unchanged


@events.subscribe("academics.program.created", in_transaction=True)
def on_program_created(ctx: SyncCtx, event: Event) -> None:
    """In the creating transaction: a Program can be given classes from the moment it exists."""
    event_types.create_builtin_types(ctx, event.data["program_id"])


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_course_deleting(ctx: SyncCtx, event: Event) -> None:
    cleanup.delete_for_courses(ctx, event.data["course_ids"])
    # Their classes, events and to-dos leave the calendar (and their reminders go).
    events.publish(ctx, CALENDAR_CHANGED, {"program_id": event.data["program_id"]})


@events.subscribe("academics.term.deleting", in_transaction=True)
def on_term_deleting(ctx: SyncCtx, event: Event) -> None:
    cleanup.delete_for_terms(ctx, event.data["term_ids"])
    events.publish(ctx, CALENDAR_CHANGED, {"program_id": event.data["program_id"]})


@events.subscribe("academics.program.deleting", in_transaction=True)
def on_program_deleting(ctx: SyncCtx, event: Event) -> None:
    cleanup.delete_for_program(ctx, event.data["program_id"])
    unchanged(
        ctx, *cleanup.PROGRAM_TABLES
    )  # the Program goes with its calendar (and its reminders, by foreign key)


@events.subscribe("academics.course.terms_removing", in_transaction=True)
def on_terms_removing(ctx: SyncCtx, event: Event) -> None:
    data = event.data
    cleanup.unlink_course_terms(ctx, data["course_id"], data["program_id"], data["term_ids"])


# Fields that move occurrences: a class's dates follow its term's weeks and breaks, and every
# time is wall-clock in the Program's time zone.
_TERM_CALENDAR_FIELDS = {"start_date", "end_date", "breaks", "count_break_weeks"}


@events.subscribe("academics.term.created")
def on_term_created(ctx: SyncCtx, event: Event) -> None:
    # To-dos without a course due in its dates now belong to it (M05 §3): the term calendars'
    # `tasks.due` items change.
    events.publish(ctx, CALENDAR_CHANGED, {"program_id": event.data["program_id"]})


@events.subscribe("academics.term.updated")
def on_term_updated(ctx: SyncCtx, event: Event) -> None:
    if _TERM_CALENDAR_FIELDS & set(event.data.get("fields") or []):
        events.publish(ctx, CALENDAR_CHANGED, {"program_id": event.data["program_id"]})


@events.subscribe("academics.program.updated")
def on_program_updated(ctx: SyncCtx, event: Event) -> None:
    if "timezone" in (event.data.get("fields") or []):
        events.publish(ctx, CALENDAR_CHANGED, {"program_id": event.data["program_id"]})
