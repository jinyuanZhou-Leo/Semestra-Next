"""The data a benchmark runs on: a fresh data directory with the `pnpm dev:demo` account.

The app runs in this process. While seeding, uvicorn serves it on a free port so `devtools/seed.py`
can fill it over HTTP the way it fills the demo, the job worker runs (the first LMS sync, file
processing, titles), and the fake Canvas and the fake model server run as subprocesses. Once every
job is done the worker and the server stop; the benchmark then calls the app as ASGI, with the
fakes still up for the LMS sync rounds.
"""

import asyncio
import contextlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import IO, Any

import httpx
import uvicorn
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from sqlalchemy import func, select

from devtools import catalog
from devtools.seed import Account, Session, _course, seed
from semestra.core.config import Settings
from semestra.core.context import own_session
from semestra.core.db import utcnow
from semestra.core.events import drain
from semestra.core.jobs import CoreJob
from semestra.main import create_app

API_DIR = Path(__file__).resolve().parents[2]
LARGE_COURSE = ("APS360H1", "Applied Fundamentals of Deep Learning")


class Clock:
    """The app's clock (`app.state.now`): real time, moved ahead when a case needs time to pass
    (a sync round comes `ON_OPEN` after the last one)."""

    def __init__(self) -> None:
        self.offset = timedelta()

    def __call__(self) -> datetime:
        return utcnow() + self.offset

    def advance(self, **kw: float) -> None:
        self.offset += timedelta(**kw)


@dataclass
class World:
    app: FastAPI
    origin: str
    canvas: str  # the fake Canvas's address
    ai: str  # the fake model server's address (without /v1)
    scenario: str
    data: Path
    cookies: dict[str, str]
    ids: dict[str, str] = field(default_factory=dict)
    clock: Clock = field(default_factory=Clock)
    notes: list[str] = field(default_factory=list)  # what went wrong while seeding
    seconds: float = 0.0  # how long seeding took


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _wait(url: str, proc: subprocess.Popen[bytes], seconds: float = 60) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise SystemExit(f"a fake server exited before {url} answered")
        with contextlib.suppress(httpx.TransportError):
            if httpx.get(url, timeout=1).status_code < 500:
                return
        time.sleep(0.2)
    raise SystemExit(f"{url} did not answer within {seconds:.0f} s")


def _start_fakes(
    scenario: str, canvas_port: int, ai_port: int, log: IO[bytes]
) -> list[subprocess.Popen[bytes]]:
    python = [sys.executable, "-m", "devtools"]
    canvas = [*python, "fake-canvas", "--port", str(canvas_port), "--scenario", scenario]
    ai = [*python, "fake-ai", "--port", str(ai_port)]
    return [
        subprocess.Popen(args, cwd=API_DIR, stdout=log, stderr=log)  # noqa: S603
        for args in (canvas, ai)
    ]


def _migrate(database_url: str) -> None:
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = database_url
    command.upgrade(cfg, "head")


def _extra(origin: str, made: dict[str, Any], scenario: str, canvas: str) -> dict[str, Any]:
    """What the demo seed leaves out but the pages and rounds measured here need."""
    s = Session(origin)
    s.post("/auth/password/login", {"email": Account.email, "password": Account.password})
    pid, term = made["program_id"], made["term_id"]
    s.put("/plugins/canvas-tab/installation")  # the course Canvas page
    ids: dict[str, Any] = {}
    if scenario == "large":
        # The fake Canvas's big course has no namesake in the seed: add it and link it.
        code, title = LARGE_COURSE
        course = _course(s, pid, term, code, title, 11)
        state = httpx.get(f"{canvas}/_fake/state", timeout=10).json()
        external = next(str(c["id"]) for c in state["courses"] if c["code"] == code)
        s.put(f"/courses/{course['id']}/lms-link", {"external_course_id": external})
        s.post(f"/programs/{pid}/lms/sync", {"force": True, "course_id": course["id"]})
        ids["large_course"] = course["id"]
    # A Sem conversation with two answered turns (the fake model answers).
    session = s.post(
        "/agent/sessions",
        {"scope": {"type": "program", "program_id": pid}, "client_key": "bench-session-0001"},
    )
    for text in ("What is due this week?", "总结一下我这学期的成绩"):
        headers = {"x-semestra-csrf": s.http.cookies.get("semestra_csrf") or ""}
        with s.http.stream(
            "POST",
            f"/agent/sessions/{session['id']}/messages",
            json={"text": text},
            headers=headers,
        ) as r:
            if r.is_error:
                raise SystemExit(f"Sem turn: {r.status_code} {r.read()[:300]!r}")
            for _ in r.iter_lines():
                pass
    ids["session"] = session["id"]
    feed = s.post(f"/programs/{pid}/calendar-feed", {})
    ids["feed_token"] = feed["url"].rsplit("/", 1)[-1].removesuffix(".ics")
    ids["caldav_password"] = s.post(f"/programs/{pid}/caldav-connections")["password"]
    ids["cookies"] = dict(s.http.cookies.items())
    return ids


async def _idle_jobs(app: FastAPI, notes: list[str], limit: float = 1800) -> None:
    """Waits until no job is due or running (the worker runs meanwhile)."""
    deadline, quiet, last_print = time.monotonic() + limit, 0, 0.0
    while time.monotonic() < deadline:
        await drain(app.state)
        now = app.state.now() + timedelta(seconds=1)
        busy = await own_session(
            app.state,
            lambda db, now=now: db.scalar(
                select(func.count())
                .select_from(CoreJob)
                .where(
                    (CoreJob.status == "running")
                    | ((CoreJob.status == "pending") & (CoreJob.run_after <= now))
                )
            ),
        )
        quiet = quiet + 1 if not busy else 0
        if quiet >= 3:
            break
        if busy and time.monotonic() - last_print > 10:
            print(f"  waiting for {busy} job(s)…", flush=True)
            last_print = time.monotonic()
        await asyncio.sleep(0.5)
    else:
        notes.append(f"jobs still running after {limit:.0f} s of seeding")
    failed = await own_session(
        app.state,
        lambda db: db.execute(
            select(CoreJob.kind, func.count())
            .where(CoreJob.status == "failed")
            .group_by(CoreJob.kind)
        ).all(),
    )
    if failed:
        notes.append("jobs that failed while seeding: " + ", ".join(f"{k} ×{n}" for k, n in failed))


@contextlib.asynccontextmanager
async def build(scenario: str, keep: bool) -> AsyncIterator[World]:
    started = time.monotonic()
    data = Path(tempfile.mkdtemp(prefix="semestra-bench-"))
    canvas_port, ai_port, api_port = _free_port(), _free_port(), _free_port()
    canvas, ai = f"http://127.0.0.1:{canvas_port}", f"http://127.0.0.1:{ai_port}"
    origin = f"http://127.0.0.1:{api_port}"
    log = (data / "fakes.log").open("wb")
    procs = _start_fakes(scenario, canvas_port, ai_port, log)
    try:
        await asyncio.to_thread(_wait, f"{canvas}/_fake/state", procs[0])
        await asyncio.to_thread(_wait, f"{ai}/v1/models", procs[1])
        settings = Settings(
            env="dev",
            log_level="WARNING",
            data_dir=data,
            database_url=f"sqlite:///{data}/semestra.db",
            storage_local_root=data / "storage",
            email_backend="console",
            public_api_origin=origin,
            # The fakes listen on 127.0.0.1, which the outbound client refuses by default.
            allow_private_egress=True,
            jobs_autostart=False,
            # Importing the AI SDKs in a thread after start slows the first seconds 2-3 times.
            ai_warm_up=False,
            caldav=True,
            # The sync-on-open request every page sends stays a no-op for the whole run (the
            # rounds measured here are forced).
            lms_sync_min_interval="1d",
        )
        await asyncio.to_thread(_migrate, settings.database_url)
        app = create_app(settings)
        async with app.router.lifespan_context(app):
            print(f"Seeding the demo account ({scenario})…", flush=True)
            app.state.jobs.start()
            config = uvicorn.Config(
                app, host="127.0.0.1", port=api_port, lifespan="off", log_level="warning"
            )
            server = uvicorn.Server(config)
            serving = asyncio.create_task(server.serve())
            while not server.started:
                if serving.done():
                    serving.result()
                await asyncio.sleep(0.05)
            notes: list[str] = []
            try:
                made = await asyncio.to_thread(
                    seed, origin, data / "dev-outbox.jsonl", Account(), canvas, f"{ai}/v1"
                )
                extra = await asyncio.to_thread(_extra, origin, made, scenario, canvas)
                await _idle_jobs(app, notes)
            finally:
                await app.state.jobs.stop()
                server.should_exit = True
                await serving
            cookies = extra.pop("cookies")
            course_ids: dict[str, str] = made["course_ids"]
            current = [course_ids[c.code] for c in catalog.COURSES]
            target = extra.get("large_course") or course_ids[catalog.COURSES[0].code]
            ids = {
                "program": made["program_id"],
                "term": made["term_id"],
                "course": target,
                # The course page also reads its neighbour (the previous course in the term).
                "other_course": current[-1],
                **extra,
            }
            world = World(app, origin, canvas, ai, scenario, data, cookies, ids, notes=notes)
            app.state.now = world.clock
            world.seconds = time.monotonic() - started
            print(f"Seeded in {world.seconds:.0f} s ({data}).", flush=True)
            yield world
    finally:
        for p in procs:
            p.terminate()
        for p in procs:
            with contextlib.suppress(subprocess.TimeoutExpired):
                p.wait(timeout=5)
        log.close()
        if keep:
            print(f"Kept the data directory: {data}")
        else:
            shutil.rmtree(data, ignore_errors=True)
