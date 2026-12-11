"""Reactions to other modules' events (M05 §4)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.modules.tasks import auto, service


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_course_deleting(ctx: SyncCtx, event: Event) -> None:
    service.detach_courses(ctx, event.data["course_ids"])


@events.subscribe("academics.term.deleting", in_transaction=True)
def on_term_deleting(ctx: SyncCtx, event: Event) -> None:
    service.remove_terms(ctx, event.data["term_ids"])


@events.subscribe("academics.program.deleting", in_transaction=True)
def on_program_deleting(ctx: SyncCtx, event: Event) -> None:
    service.remove_program(ctx, event.data["program_id"])


def _on_assessment(ctx: SyncCtx, event: Event) -> None:
    auto.sync(ctx, event.data["assessment_ids"], event.data.get("changes") or {})


@events.subscribe("grading.assessment.deleting", in_transaction=True)
def on_assessment_deleting(ctx: SyncCtx, event: Event) -> None:
    """The tasks go in the same transaction, announced (the foreign key would take them too, but
    silently: that is only the fallback for bulk deletes)."""
    auto.drop(ctx, event.data["assessment_ids"])


# In the transaction: the task exists once the assessment does, so a reader right after the
# commit (M09 finishing the to-dos of handed-in assignments) finds it.
for _kind in ("created", "updated"):
    events.subscribe(f"grading.assessment.{_kind}", in_transaction=True)(_on_assessment)
