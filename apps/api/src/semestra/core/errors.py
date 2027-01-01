from collections.abc import Mapping, Sequence
from typing import Any

import structlog
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from semestra.core.db import is_duplicate
from semestra.core.webapp import SPA_ROUTE_NAME

log = structlog.get_logger()


class ErrorBody(BaseModel):
    code: str
    params: dict[str, Any] = {}
    request_id: str | None = None


class ErrorResponse(BaseModel):
    error: ErrorBody


class AppError(Exception):
    """Domain error. `code` is dotted and module-prefixed; the frontend translates it."""

    def __init__(self, code: str, status: int = 400, **params: Any) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.params = params


# What an agent or MCP client should do about an error, by code: one English sentence the model
# reads next to the code (`agent.outcome`). The UI translates the code instead; HTTP responses never
# carry it. Each module registers hints for the codes it raises whose params do not say enough.
_AGENT_HINTS: dict[str, str] = {}


def agent_hints(hints: Mapping[str, str]) -> None:
    _AGENT_HINTS.update(hints)


agent_hints(
    {
        "common.internal": "A bug on the server, not a mistake in your arguments: the same "
        "call fails again however you word it. Get what you needed another way (a list tool "
        "instead of a find tool, a broader read) and carry on; if nothing else gives it, tell "
        "the user this step failed and quote `request_id` so they can report it.",
        "common.not_found": "The id is wrong or the item was deleted (params name which one). "
        "Look it up again with a find or list tool; never guess an id.",
        "common.conflict": "Someone changed this at the same time. Read it again, then retry once.",
        "common.rate_limited": "Too many calls in a short time. Wait `retry_after_seconds`, then "
        "go on; ask for more in one call where a tool takes several ids or items.",
        "common.quota_exceeded": "The user's storage is full. Tell them; do not retry.",
        "plugins.not_installed": "The plugin is not installed; the user installs it in settings.",
    }
)


def agent_hint(code: str) -> str | None:
    return _AGENT_HINTS.get(code)


def not_found(kind: str | None = None, id: str | None = None) -> AppError:
    """`kind` and `id` name what was not found (`("course", "01…")`), so an agent that passed
    several ids can tell which one was wrong."""
    if kind is None:
        return AppError("common.not_found", 404)
    return AppError("common.not_found", 404, kind=kind, id=id)


def field_errors(errors: Sequence[Any], prefix: Sequence[str | int] = ()) -> list[dict[str, Any]]:
    """Pydantic errors as `{loc, code, msg, ctx}`. The message and its limits (the allowed values,
    `le`, the pattern) tell an agent how to fix its call; the rejected input is left out, it can
    be large."""
    out: list[dict[str, Any]] = []
    for e in errors:
        err: dict[str, Any] = {"loc": [*prefix, *e["loc"]], "code": e["type"], "msg": e["msg"]}
        limits = e.get("ctx")
        if limits:
            err["ctx"] = {
                k: v if v is None or isinstance(v, str | int | float | bool) else str(v)
                for k, v in limits.items()
            }
        out.append(err)
    return out


def validation_error(exc: ValidationError, prefix: Sequence[str | int] = ()) -> AppError:
    return AppError("common.validation", 422, errors=field_errors(exc.errors(), prefix))


_HTTP_CODES = {404: "common.not_found", 405: "common.method_not_allowed"}


def _response(
    request: Request,
    code: str,
    status: int,
    params: dict[str, Any],
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    request_id = getattr(request.state, "request_id", None)
    body = ErrorResponse(error=ErrorBody(code=code, params=params, request_id=request_id))
    return JSONResponse(body.model_dump(), status_code=status, headers=headers)


class Faults:
    """Answers a fault (an exception no handler below takes) with the error envelope, and lets
    it go on to the server's log and Sentry. The innermost middleware: Starlette's own last
    resort is the outermost one, whose plain-text answer has no CORS headers, so the hosted web
    app could not even read its status and said the network was down."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = False

        async def noted(message: Message) -> None:
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, receive, noted)
        except Exception:
            if not started:
                answer = _response(Request(scope), "common.internal", 500, {})
                await answer(scope, receive, send)
            raise


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:  # pyright: ignore[reportUnusedFunction]
        return _response(request, exc.code, exc.status, exc.params)

    @app.exception_handler(IntegrityError)
    async def _integrity(request: Request, exc: IntegrityError) -> JSONResponse:  # pyright: ignore[reportUnusedFunction]
        if not is_duplicate(exc):
            raise exc
        log.warning("duplicate_row_refused", exc_info=exc)
        return _response(request, "common.conflict", 409, {})

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:  # pyright: ignore[reportUnusedFunction]
        errors = field_errors(exc.errors())
        return _response(request, "common.validation", 422, {"errors": errors})

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException) -> JSONResponse:  # pyright: ignore[reportUnusedFunction]
        # A client mistake is not "a bug on the server": 404 and 405 have their own codes, the
        # other 4xx (not raised by our own code, which uses `AppError`) are a bad request.
        code = _HTTP_CODES.get(exc.status_code)
        # With the SPA served from this process its catch-all GET route only partly matches any
        # path no real route knows (Starlette notes the first partial match in `scope["route"]`),
        # which makes a POST there a 405. No API route knows the path, so it is the 404 an
        # API-only instance gives (and no `Allow` header: the catch-all's is not the path's).
        headers = exc.headers
        if (
            exc.status_code == 405
            and getattr(request.scope.get("route"), "name", None) == SPA_ROUTE_NAME
        ):
            return _response(request, "common.not_found", 404, {})
        if code is None:
            code = "common.bad_request" if exc.status_code < 500 else "common.internal"
        return _response(request, code, exc.status_code, {}, headers)
