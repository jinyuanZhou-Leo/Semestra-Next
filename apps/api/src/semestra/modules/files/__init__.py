"""M07 文件与文档管线: course files, previews and the parse → index → search pipeline.

Other modules save files with `save_bytes_as_file` and read parsed text through the
`files.document.read` / `files.document.search` capabilities. A module that keeps files of its
own in step with its source (M09's LMS materials) uses `sources` (its items, some stored
nowhere and taking no storage quota) and `sorting` (the type folders), nothing else.
"""

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.events import events
from semestra.modules.academics.service import register_course_usage
from semestra.modules.files import (  # noqa: F401  (registers on import)
    capabilities,
    jobs,
    labels,
    models,
    organize,
    portability,
    quota,
    settings,
    subscribers,
    upload,
)
from semestra.modules.files import service as files_service
from semestra.modules.files.content import register_content_source
from semestra.modules.files.items import save_bytes_as_file
from semestra.modules.files.routes import router

__all__ = ["register", "register_content_source", "save_bytes_as_file"]

register_course_usage("files", ("items",), files_service.course_usage)

events.declare(
    "files.document.failed",
    "files.document.ready",
    "files.document.status",
    "files.folder.created",
    "files.folder.deleted",
    "files.folder.updated",
    "files.item.created",
    "files.item.deleted",
    "files.item.updated",
    "files.organization.updated",
)
events.declare("files.item.deleting", in_transaction=True)


def register(app: FastAPI) -> None:
    registry.set_id_source("folder_id", "files.item.list")
    app.include_router(router)
