"""Every capability's REST route is reached at its own path (`core/capability.py` groups the
routes by their first path segment, so a request only tries its own group)."""

import re

from httpx import AsyncClient

from semestra.core.capability import registry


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
