"""Reactions to academics events (M03 §4)."""

from semestra.core.context import SyncCtx
from semestra.core.events import Event, events
from semestra.modules.grading import service

# `academics.programSetupFields` value of the scale picker (see the frontend extension).
SETUP_KEY = "grading_scale_preset"


# In the creating transaction (M03 §4): a Program has its scale, with the preset picked in the
# set-up, and a course its result row and categories, from the moment they exist.
@events.subscribe("academics.program.created", in_transaction=True)
def on_program_created(ctx: SyncCtx, event: Event) -> None:
    program_id = event.data["program_id"]
    setup = event.data.get("setup")
    preset = setup.get(SETUP_KEY) if isinstance(setup, dict) else None
    service.create_scale(ctx, program_id, preset if isinstance(preset, str) else None)


@events.subscribe("academics.course.created", in_transaction=True)
def on_course_created(ctx: SyncCtx, event: Event) -> None:
    service.create_course_setup(ctx, event.data["course_id"], event.data["program_id"])


@events.subscribe("academics.course.deleting", in_transaction=True)
def on_course_deleting(ctx: SyncCtx, event: Event) -> None:
    service.delete_course_data(ctx, event.data["course_ids"])


@events.subscribe("academics.program.deleting", in_transaction=True)
def on_program_deleting(ctx: SyncCtx, event: Event) -> None:
    if isinstance(program_id := event.data.get("program_id"), str):
        service.delete_program_data(ctx, program_id)
