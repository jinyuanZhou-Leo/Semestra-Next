"""Calls the app as raw ASGI in this process, so a timing is the server's work only (no client,
socket or HTTP parsing), and counts the SQL statements each call runs."""

import asyncio
import gc
import statistics
import time
from collections.abc import Awaitable, Callable, MutableMapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI
from sqlalchemy import event

from semestra.core.events import drain


@dataclass
class Req:
    """One request: built with httpx (JSON, multipart) and sent as ASGI."""

    method: str
    path: str  # with the query string
    body: bytes = b""
    headers: list[tuple[bytes, bytes]] = field(default_factory=list)
    scheme: str = "http"
    auth: bool = True  # send the session cookies and CSRF header

    @classmethod
    def build(cls, method: str, path: str, **kw: Any) -> Req:
        """`json=`, `files=`, `data=`, `content=`, `headers=` as for httpx."""
        scheme = kw.pop("scheme", "http")
        auth = kw.pop("auth", True)
        request = httpx.Request(method, f"http://bench{path}", **kw)
        body = request.read()
        headers = [
            (k.lower(), v)
            for k, v in request.headers.raw
            if k.lower() not in (b"host", b"content-length")
        ]
        if body:
            headers.append((b"content-length", str(len(body)).encode()))
        return cls(method, path, body, headers, scheme, auth)


@dataclass
class Response:
    status: int
    headers: dict[str, str]
    body: bytes


@dataclass
class Sample:
    ms: float  # wall time of the measured part
    cpu_ms: float  # process CPU time over it (all threads: the event loop and aiosqlite's)
    stmts: int
    bg_ms: float = 0.0  # event subscribers that ran after the response (`core.events`)
    bg_stmts: int = 0


@dataclass
class Stats:
    runs: int
    p50: float
    p95: float
    mean: float
    cpu_p50: float
    stmts: int  # median per run
    bg_p50: float
    bg_stmts: int
    error: str | None = None

    def as_json(self) -> dict[str, Any]:
        return {k: (round(v, 3) if isinstance(v, float) else v) for k, v in vars(self).items()}


def summarize(samples: list[Sample]) -> Stats:
    ms = [s.ms for s in samples]
    p95 = statistics.quantiles(ms, n=20, method="inclusive")[18] if len(ms) > 1 else ms[0]
    return Stats(
        runs=len(samples),
        p50=statistics.median(ms),
        p95=p95,
        mean=statistics.fmean(ms),
        cpu_p50=statistics.median(s.cpu_ms for s in samples),
        stmts=round(statistics.median(s.stmts for s in samples)),
        bg_p50=statistics.median(s.bg_ms for s in samples),
        bg_stmts=round(statistics.median(s.bg_stmts for s in samples)),
    )


class Driver:
    def __init__(self, app: FastAPI, origin: str, cookies: dict[str, str]):
        self.app = app
        netloc = urlsplit(origin).netloc
        host, _, port = netloc.partition(":")
        self.host = netloc.encode()
        self.server = (host, int(port or 80))
        self.cookie = "; ".join(f"{k}={v}" for k, v in cookies.items()).encode()
        self.csrf = cookies.get("semestra_csrf", "").encode()
        self.counting = False
        self.stmts = 0
        event.listen(app.state.engine.sync_engine, "before_cursor_execute", self._count)

    def _count(self, *_: Any) -> None:
        if self.counting:
            self.stmts += 1

    async def send(self, req: Req) -> Response:
        path, _, query = req.path.partition("?")
        headers = [(b"host", self.host), (b"accept", b"application/json"), *req.headers]
        if req.auth:
            headers += [(b"cookie", self.cookie), (b"x-semestra-csrf", self.csrf)]
        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": req.method,
            "scheme": req.scheme,
            "path": path,
            "raw_path": path.encode(),
            "query_string": query.encode(),
            "root_path": "",
            "headers": headers,
            "client": ("127.0.0.1", 50000),
            "server": self.server,
            "state": {},
        }
        sent = False

        async def receive() -> dict[str, Any]:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": req.body, "more_body": False}
            await asyncio.Event().wait()  # never disconnects; a streaming response cancels this
            raise AssertionError

        status, out_headers, chunks = 0, {}, []

        async def send(message: MutableMapping[str, Any]) -> None:
            nonlocal status, out_headers
            if message["type"] == "http.response.start":
                status = message["status"]
                out_headers = {k.decode().lower(): v.decode() for k, v in message["headers"]}
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))

        await self.app(scope, receive, send)
        return Response(status, out_headers, b"".join(chunks))

    async def measure[T](self, fn: Callable[[], Awaitable[T]]) -> tuple[T, Sample]:
        """Times `fn`, then lets the event subscribers it started finish (counted apart)."""
        self.stmts, self.counting = 0, True
        cpu, start = time.process_time(), time.perf_counter()
        try:
            result = await fn()
        except BaseException:
            self.counting = False
            raise
        ms = (time.perf_counter() - start) * 1000
        cpu_ms = (time.process_time() - cpu) * 1000
        stmts, self.stmts = self.stmts, 0
        start = time.perf_counter()
        await drain(self.app.state)
        bg_ms = (time.perf_counter() - start) * 1000
        self.counting = False
        return result, Sample(ms, cpu_ms, stmts, bg_ms, self.stmts)


class Failed(Exception):
    pass


async def repeat(
    once: Callable[[int], Awaitable[Sample]], *, runs: int, warmup: int
) -> tuple[Stats | None, str | None]:
    """Warm-up runs, then `runs` measured ones (iteration numbers continue across both)."""
    gc.collect()
    try:
        for i in range(warmup):
            await once(i)
        samples = [await once(warmup + i) for i in range(runs)]
    except Failed as exc:
        return None, str(exc)
    return summarize(samples), None


def check(response: Response, req: Req, ok: tuple[int, ...] = (200, 201, 204, 207, 304)) -> None:
    if response.status not in ok:
        raise Failed(f"{req.method} {req.path} → {response.status}: {response.body[:300]!r}")
