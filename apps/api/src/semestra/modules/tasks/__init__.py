"""M05 待办: task lists and tasks per Program, smart lists, tasks generated from assessments."""

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.events import events
from semestra.modules.academics.service import register_program_usage
from semestra.modules.settings import register_settings
from semestra.modules.tasks import (  # noqa: F401  (registers)
    calendar,
    capabilities,
    labels,
    models,
    portability,
    service,
    subscribers,
)
from semestra.modules.tasks.settings import TasksSettings

register_program_usage("tasks", service.PROGRAM_USAGE_KINDS, service.program_usage)
register_settings(namespace="tasks", schema=TasksSettings, levels=("program",))

events.declare(
    *(f"tasks.item.{v}" for v in ("created", "updated", "completed", "deleted")),
    *(f"tasks.list.{v}" for v in ("created", "updated", "deleted")),
)


def register(app: FastAPI) -> None:
    del app  # capabilities are mounted by the core
    registry.set_id_source("task_id", "tasks.item.find")
    registry.set_id_source("list_id", "tasks.list.list")
