"""M04 课表与日历: event types, class sections, one-off events, calendar aggregation, ICS."""

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.events import events
from semestra.modules.academics.service import (
    register_course_usage,
    register_program_usage,
    register_term_usage,
)
from semestra.modules.schedule import (  # noqa: F401  (registers on import)
    capabilities,
    cleanup,
    labels,
    models,
    portability,
    subscribers,
)
from semestra.modules.schedule.routes import router
from semestra.modules.schedule.settings import CalendarSettings
from semestra.modules.settings import register_settings

register_term_usage("schedule", cleanup.TERM_USAGE_KINDS, cleanup.term_usage)
register_course_usage("schedule", cleanup.COURSE_USAGE_KINDS, cleanup.course_usage)
register_program_usage("schedule", cleanup.PROGRAM_USAGE_KINDS, cleanup.program_usage)
register_settings(namespace="calendar", schema=CalendarSettings, levels=("account",))

events.declare(
    "calendar.changed",
    *(
        f"schedule.{entity}.{v}"
        for entity in ("event", "event_type", "section")
        for v in ("created", "updated", "deleted")
    ),
    "schedule.exception.upserted",
    "schedule.exception.deleted",
    *(f"schedule.feed.{v}" for v in ("created", "updated", "revoked")),
)


def register(app: FastAPI) -> None:
    registry.set_id_source("section_id", "schedule.section.list")
    registry.set_id_source("meeting_id", "schedule.section.list")
    registry.set_id_source("event_id", "schedule.event.list")
    registry.set_id_source("event_type_id", "schedule.event_type.list")
    app.include_router(router)
