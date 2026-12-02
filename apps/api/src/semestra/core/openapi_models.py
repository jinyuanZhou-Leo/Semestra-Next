"""Models published in the OpenAPI schema although no route names them (M00 §4.2): the front end
reads the limits of fields it edits from the generated schemas (`@semestra/api-client/schemas`),
never from numbers of its own. A module publishes them at import time, under names of its own
(`publish_schema("ImportTaskFields", TaskFields)`), so two modules' models never collide."""

from typing import Any, cast

from fastapi import FastAPI
from pydantic import BaseModel

_published: dict[str, type[BaseModel]] = {}


def publish_schema(name: str, model: type[BaseModel]) -> None:
    if _published.setdefault(name, model) is not model:
        raise ValueError(f"OpenAPI schema {name!r} is already published for another model")


def _shape(schema: Any) -> Any:
    """A schema without its defaults: FastAPI leaves some out where a model is only returned."""
    if isinstance(schema, dict):
        items = cast("dict[str, Any]", schema).items()
        return {key: _shape(value) for key, value in items if key != "default"}
    if isinstance(schema, list):
        return [_shape(value) for value in cast("list[Any]", schema)]
    return schema


def _add(components: dict[str, Any], name: str, part: dict[str, Any]) -> None:
    """Adds a schema, refusing one that would make an existing name point to another model."""
    existing = components.setdefault(name, part)
    if existing is not part and _shape(existing) != _shape(part):
        raise ValueError(f"Two different OpenAPI schemas are named {name!r}")


def install(app: FastAPI) -> None:
    """Adds the published models to the app's OpenAPI components."""
    build = app.openapi

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is not None:
            return app.openapi_schema
        schema = build()
        components = schema.setdefault("components", {}).setdefault("schemas", {})
        for name, model in sorted(_published.items()):
            body = model.model_json_schema(ref_template="#/components/schemas/{model}")
            for nested, part in body.pop("$defs", {}).items():
                _add(components, nested, part)
            _add(components, name, body | {"title": name})
        app.openapi_schema = schema
        return schema

    app.openapi = openapi
