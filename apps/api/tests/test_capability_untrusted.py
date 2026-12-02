"""Platform text that reaches Sem and MCP is marked untrusted (M09 §6): a capability offered to
them whose output can carry an LMS item's HTML says so, whatever fields it keeps for them."""

import types
from typing import Any, Union, get_args, get_origin

from pydantic import BaseModel

from semestra.core.agent_output import ForAgents
from semestra.core.capability import registry
from semestra.main import create_app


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


def test_agent_capabilities_quoting_platform_html_are_untrusted():
    create_app()
    unmarked = sorted(
        cap.name
        for cap in registry.list()
        if {"agent", "mcp"} & set(cap.expose)
        and not cap.untrusted
        and _quotes_html(cap.output_model, set())
    )
    assert unmarked == []
