"""Models published in the OpenAPI schema although no route names them (M00 §4.4): the front end
reads the limits of fields it edits from the generated schemas (`@semestra/api-client/schemas`),
never from numbers of its own. A module publishes them at import time, under names of its own
(`publish_schema("ImportTaskFields", TaskFields)`), so two modules' models never collide."""

from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel

_published: dict[str, type[BaseModel]] = {}


def publish_schema(name: str, model: type[BaseModel]) -> None:
    _published[name] = model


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
                components.setdefault(nested, part)
            components[name] = body | {"title": name}
        app.openapi_schema = schema
        return schema

    app.openapi = openapi
