"""M09 LMS 集成: LMS connections through providers (Canvas for now), Program bindings, course
links, imports through M08, the background course sync, the `lms.events` calendar source and a
platform-neutral read API.

A new platform is a new provider (`providers/`, registered in `providers/__init__.py`); the
module, its tables and its UI stay as they are.
"""

from datetime import timedelta

from fastapi import FastAPI

from semestra.core.context import SyncCtx
from semestra.core.events import events
from semestra.core.jobs import periodic
from semestra.modules.academics.service import register_course_source
from semestra.modules.lms import (  # noqa: F401  (registers on import)
    agent_tools,
    announcement_changes,
    announcements,
    calendar,
    capabilities,
    imports,
    labels,
    material_items,
    models,
    older_backups,
    portability,
    reads,
    subscribers,
)
from semestra.modules.lms.connection.cache import runtime
from semestra.modules.lms.connection.link_rows import linked_course_ids
from semestra.modules.lms.settings import LmsSettings, MaterialSettings, offered
from semestra.modules.lms.sync import engine, schedule  # noqa: F401  (registers on import)
from semestra.modules.lms.sync.status import forget_old_changes
from semestra.modules.settings import register_settings

register_course_source("lms", linked_course_ids)
# Allowing writes widens what Sem and MCP clients may do on the platform: only the user flips it.
# The sync intervals offered stop at the server's lower bound (`SEMESTRA_LMS_SYNC_MIN_INTERVAL`).
register_settings(
    namespace="lms",
    schema=LmsSettings,
    levels=("account",),
    agent_writable=False,
    adapt=offered,
)
register_settings(namespace="lms.materials", schema=MaterialSettings, levels=("program", "course"))


@periodic("lms.cleanup", every=timedelta(hours=6))
def _cleanup(ctx: SyncCtx) -> None:
    forget_old_changes(ctx)


events.declare(
    "lms.announcement.updated",
    "lms.assignments.updated",
    *(f"lms.connection.{v}" for v in ("created", "updated", "deleted", "status_changed")),
    "lms.course.imports_recorded",
    "lms.course.link_updated",
    "lms.course.linked",
    "lms.course.synced",
    "lms.course.unlinked",
    "lms.program.bound",
    "lms.sync.updated",
)
events.declare("lms.course.unlinking", in_transaction=True)


def register(app: FastAPI) -> None:
    from semestra.modules.lms.routes import router

    runtime(app.state)
    app.include_router(router)
