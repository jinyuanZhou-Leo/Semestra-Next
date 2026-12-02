"""Platform content that reaches Sem and MCP is marked untrusted (M09 §6): course names, module
and item titles, announcements, file names were all written by someone on the platform. Every
LMS tool offered to them is untrusted unless its output names nothing from the platform; any
other module's tool whose output can carry an LMS item's HTML is too."""

import types
from typing import Any, Union, get_args, get_origin

from pydantic import BaseModel

from semestra.core.agent_output import ForAgents
from semestra.core.capability import registry
from semestra.main import create_app

# LMS tools whose output has only ids and counts.
NO_PLATFORM_TEXT = {
    "lms.assignment.bind",  # assessment, course and assignment ids
    "lms.assignment.unbind",
    "lms.assignment.import",  # the import session's id and how many items
    "lms.course.import",
    "lms.syllabus.import",
}


def _quotes_html(model: type[BaseModel], seen: set[type[BaseModel]]) -> bool:
    if model in seen:
        return False
    seen.add(model)
    for field in model.model_fields.values():
        if any(isinstance(meta, ForAgents) for meta in field.metadata):
            return True
        if any(_quotes_html(m, seen) for m in _models(field.annotation)):
            return True
    return False


def _models(annotation: Any) -> list[type[BaseModel]]:
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return [annotation]
    if get_origin(annotation) in (Union, types.UnionType, list, tuple, dict) or get_args(
        annotation
    ):
        return [m for arg in get_args(annotation) for m in _models(arg)]
    return []


def test_agent_tools_quoting_the_platform_are_untrusted():
    create_app()
    offered = [cap for cap in registry.list() if {"agent", "mcp"} & set(cap.expose)]
    unmarked = sorted(
        cap.name
        for cap in offered
        if not cap.untrusted
        and (
            (cap.name.startswith("lms.") and cap.name not in NO_PLATFORM_TEXT)
            or _quotes_html(cap.output_model, set())
        )
    )
    assert unmarked == []
    # No stale names in the list.
    assert NO_PLATFORM_TEXT <= {cap.name for cap in offered}
