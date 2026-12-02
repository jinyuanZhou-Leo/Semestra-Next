import pytest
from fastapi import FastAPI
from pydantic import BaseModel

from semestra.core import openapi_models


def _part(field: str) -> type[BaseModel]:
    part = type("Part", (BaseModel,), {"__annotations__": {field: str}})
    return type(f"With{field}", (BaseModel,), {"__annotations__": {"part": part}})


@pytest.fixture
def published(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openapi_models, "_published", {})


@pytest.mark.usefixtures("published")
def test_published_models_join_the_components() -> None:
    app = FastAPI()
    openapi_models.publish_schema("FirstFields", _part("a"))
    openapi_models.install(app)
    components = app.openapi()["components"]["schemas"]
    assert components["FirstFields"]["properties"]["part"] == {"$ref": "#/components/schemas/Part"}
    assert set(components["Part"]["properties"]) == {"a"}


@pytest.mark.usefixtures("published")
def test_two_models_under_one_name_fail_instead_of_sharing_it() -> None:
    app = FastAPI()
    openapi_models.publish_schema("FirstFields", _part("a"))
    openapi_models.publish_schema("SecondFields", _part("b"))
    openapi_models.install(app)
    with pytest.raises(ValueError, match="'Part'"):
        app.openapi()
    with pytest.raises(ValueError, match="FirstFields"):
        openapi_models.publish_schema("FirstFields", _part("c"))
