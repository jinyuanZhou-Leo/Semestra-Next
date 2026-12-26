"""Every capability's REST route is reached at its own path (`core/capability.py` groups the
routes by their first path segment, so a request only tries its own group)."""

import re

from fastapi import FastAPI
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

from semestra.core.capability import CapabilityRoutes, registry


async def test_every_capability_route_is_reached(client: AsyncClient) -> None:
    unreached = []
    for cap in registry.list(expose="http"):
        if cap.http is None:
            continue
        path = re.sub(r"{[^}]+}", "x", cap.http.path)
        r = await client.request(cap.http.method, path)
        # Anonymous: refused (401) or its body or query refused (422), never "no such route".
        if r.status_code in (404, 405):
            unreached.append(f"{cap.http.method} {cap.http.path}: {r.status_code}")
    assert unreached == []


async def test_a_route_is_made_by_its_first_request() -> None:
    # Making all ~320 took a third of the time the server needs to start.
    caps = [c for c in registry.list(expose="http") if c.http is not None]
    routes = CapabilityRoutes(caps, registry)
    app = FastAPI()
    app.router.routes.append(routes)

    def made() -> list[str]:
        each = [vars(route).get("api_route") for route in routes._routes]  # pyright: ignore[reportPrivateUsage]
        return [route.path for route in each if isinstance(route, APIRoute)]

    assert made() == []
    async with AsyncClient(transport=ASGITransport(app), base_url="http://test") as client:
        assert (await client.request("PROPFIND", "/programs")).status_code == 405
    assert made() == ["/programs"]


async def test_a_wrong_method_on_a_capability_path_is_a_405(client: AsyncClient) -> None:
    assert (await client.put("/programs")).status_code == 405
