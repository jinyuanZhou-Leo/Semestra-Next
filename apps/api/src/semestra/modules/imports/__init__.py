"""M08 导入中心与智能抽取: import drafts, review and commit; ICS, syllabus and timetable extraction.

Other modules (M09 LMS, M12 assistant) write into imports with `imports.session.create` and
`imports.item.add_many`, and hook into the commit with `register_commit_hook`.
"""

from datetime import timedelta
from typing import get_args

from fastapi import FastAPI

from semestra.core.context import SyncCtx
from semestra.core.events import events
from semestra.core.jobs import periodic
from semestra.modules.imports import (  # noqa: F401
    capabilities,
    jobs,
    labels,
    models,
    paste,
    portability,
    subscribers,
)
from semestra.modules.imports.schemas import SessionStatus
from semestra.modules.imports.service import CommitHook, cleanup, register_commit_hook

__all__ = ["CommitHook", "register", "register_commit_hook"]


@periodic("imports.cleanup", every=timedelta(hours=6))
def _cleanup(ctx: SyncCtx) -> None:
    cleanup(ctx)


events.declare(
    *(f"imports.session.{status}" for status in get_args(SessionStatus) if status != "committing")
)
# A commit always goes on to `imports.session.committed`, which is what pages refetch on.
events.declare("imports.session.committing", browser=False)


def register(app: FastAPI) -> None:
    from semestra.modules.imports.routes import router

    app.include_router(router)
