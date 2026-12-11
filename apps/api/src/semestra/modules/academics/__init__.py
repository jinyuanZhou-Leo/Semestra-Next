"""M02 学业结构与导航: Programs, terms and courses (year-long courses span several terms)."""

from fastapi import FastAPI

from semestra.core.agent_output import set_zone_resolver
from semestra.core.capability import registry
from semestra.core.events import events
from semestra.modules.academics import (  # noqa: F401  (registers on import)
    capabilities,
    labels,
    models,
    portability,
)
from semestra.modules.academics.scopes import resolve_scopes
from semestra.modules.academics.service import default_program_id
from semestra.modules.academics.zone import output_zone
from semestra.modules.settings import set_scope_resolver

events.declare(
    *(
        f"academics.{e}.{v}"
        for e in ("program", "term", "course")
        for v in ("created", "updated", "deleted")
    ),
    "academics.course.terms_changed",
)
events.declare(
    # A new Program's and course's rows that cannot be missing are written with them (M00 §3.8).
    "academics.program.created",
    "academics.course.created",
    "academics.program.deleting",
    "academics.program.updated",
    "academics.term.deleting",
    "academics.course.deleting",
    "academics.course.terms_removing",
    in_transaction=True,
)


def register(app: FastAPI) -> None:
    del app  # capabilities are mounted by the core
    registry.set_id_source("term_id", "academics.term.list")
    registry.set_id_source("course_id", "academics.course.find")
    set_scope_resolver(resolve_scopes)
    set_zone_resolver(output_zone)
    registry.set_context_default(
        "program_id",
        default_program_id,
        {
            "agent": "Leave it out for the Program the user is in.",
            "mcp": (
                "Leave it out when the user has only one Program; else from academics.program.list."
            ),
        },
    )
