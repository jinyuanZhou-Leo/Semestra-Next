import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

import anyio
import anyio.to_thread
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import text
from starlette.datastructures import State

from semestra import __version__
from semestra.core import events, jobs, openapi_models, storage
from semestra.core.app_channel import AppChannel, AppChannelOnly
from semestra.core.backup import Backups
from semestra.core.capability import mount_http
from semestra.core.config import Settings, get_settings
from semestra.core.context import DbThreads, own_session
from semestra.core.db import DB_THREADS, make_engine, make_sessionmaker, utcnow
from semestra.core.errors import AppError, ErrorResponse, Faults, install_error_handlers
from semestra.core.http import close_shared_transports
from semestra.core.logging import configure_logging
from semestra.core.memory import limit_malloc_arenas
from semestra.core.observability import init_sentry
from semestra.core.realtime import Broadcaster
from semestra.core.realtime import router as realtime_router
from semestra.core.request_id import RequestId
from semestra.core.uploads import UploadBodyLimit
from semestra.core.webapp import install_web
from semestra.modules import register_all
from semestra.modules.agent.runtime import load_loop
from semestra.modules.ai.warm_up import warm_up_sdks

# How long after the start the AI SDKs are loaded: the first page asks for its data right after
# the start, and importing at the same time would make each of those answers slower.
AI_WARM_UP_DELAY_SECONDS = 5


class Health(BaseModel):
    status: Literal["ok"]
    version: str


class Ready(BaseModel):
    status: Literal["ok"]
    database: Literal["ok"]
    # "off" when SEMESTRA_JOBS_AUTOSTART is false.
    worker: Literal["ok", "off"]


async def _warm_up_ai(state: State) -> None:
    await asyncio.sleep(AI_WARM_UP_DELAY_SECONDS)
    if await warm_up_sdks(state):
        await load_loop()


def create_app(settings: Settings | None = None, *, channel: AppChannel | None = None) -> FastAPI:
    """The API. With `channel`, it only answers the desktop app that made it (M19 §3)."""
    settings = settings or get_settings()
    # Before the database threads start, so they share the capped arenas.
    limit_malloc_arenas()
    configure_logging(settings.log_level, json=settings.is_prod)
    init_sentry(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        engine = make_engine(settings)
        app.state.engine = engine
        app.state.session_factory = make_sessionmaker(engine)
        # The threads database code runs in (`core.context.db_thread`).
        app.state.db_threads = DbThreads(DB_THREADS)
        runner = jobs.JobRunner(
            app.state,
            settings.job_concurrency,
            bulk=settings.job_bulk_concurrency,
            background=settings.job_background_concurrency,
        )
        app.state.jobs = runner
        if settings.jobs_autostart:
            runner.start()
        app.state.backups.start()
        warm_up = None
        if settings.ai_warm_up:
            warm_up = asyncio.create_task(_warm_up_ai(app.state))
        yield
        app.state.backups.stop()
        if warm_up:
            warm_up.cancel()
            await asyncio.gather(warm_up, return_exceptions=True)
        await runner.stop()
        # Assistant turns run in the background (M12): stopped here, each keeps what it did.
        if (agent := getattr(app.state, "agent", None)) is not None:
            await agent.shutdown()
        await events.drain(app.state)  # subscribers of events already committed
        # M06 writes usage and provider health in background tasks; let them land first.
        if (ai := getattr(app.state, "ai", None)) is not None:
            await ai.drain()
            await ai.engine.stop_all()
        await close_shared_transports()
        await anyio.to_thread.run_sync(engine.dispose)

    # No Swagger UI or ReDoc: /docs belongs to the docs site on the same origin, which has the API
    # reference. The schema stays at /openapi.json.
    app = FastAPI(
        title="Semestra API", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None
    )
    app.state.settings = settings
    app.state.now = utcnow  # tests replace this clock
    app.state.realtime = Broadcaster()
    app.state.backups = Backups(settings)
    app.state.storage = storage.LocalStorage(settings.storage_local_root)

    app.add_middleware(Faults)  # innermost: the others add their headers to its answer
    app.add_middleware(UploadBodyLimit)  # the limits modules declare with `limit_upload`
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        max_age=7200,  # the most Chrome keeps a preflight answer; fewer repeats for the hosted app
    )

    app.add_middleware(RequestId)  # outside the upload limits, which use its id
    app.state.app_channel = channel
    if channel is not None:
        app.add_middleware(AppChannelOnly, channel=channel)  # outermost: nothing gets past it

    install_error_handlers(app)

    @app.get("/healthz", operation_id="healthz", response_model=Health, tags=["system"])
    async def healthz() -> Health:  # pyright: ignore[reportUnusedFunction]
        return Health(status="ok", version=__version__)

    @app.get(
        "/readyz",
        operation_id="readyz",
        response_model=Ready,
        responses={503: {"model": ErrorResponse}},
        tags=["system"],
    )
    async def readyz(request: Request) -> Ready:  # pyright: ignore[reportUnusedFunction]
        await own_session(request.app.state, lambda db: db.execute(text("SELECT 1")))
        runner: jobs.JobRunner = request.app.state.jobs
        if settings.jobs_autostart and not runner.running:
            raise AppError("common.unavailable", 503, component="worker")
        return Ready(status="ok", database="ok", worker="ok" if runner.running else "off")

    app.include_router(realtime_router)
    register_all(app)
    events.events.verify()
    mount_http(app)
    openapi_models.install(app)

    # Keep last: the SPA catch-all must come after every API route.
    if settings.serve_web:
        install_web(app, settings.web_dist_dir)

    return app
