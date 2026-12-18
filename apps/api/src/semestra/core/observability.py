"""Optional Sentry error tracking and performance tracing. Disabled when `SEMESTRA_SENTRY_DSN` is
empty. Nothing a user wrote or that identifies them leaves: no request content, URLs, headers,
SQL parameters, prompts or outputs (see `_scrub`, `_scrub_span`)."""

import contextlib
import re
import sys
from collections.abc import Generator
from typing import Any, cast
from urllib.parse import urlsplit

from semestra import __version__
from semestra.core.config import Settings

_REQUEST_FIELDS_TO_DROP = ("url", "data", "cookies", "headers", "query_string", "env")
# Spans that start a trace: a request, or a background job (`job_span`). Anything else without a
# parent (a query of the idle job worker, a periodic task) is not worth a trace of its own.
_JOB_OP = "queue.process"
_ROOT_OPS = frozenset({"http.server", "websocket.server", _JOB_OP})
# Health checks, streams that stay open for minutes (their span would only measure that), and the
# built SPA's files (`webapp.py`), dozens per page.
_UNTRACED_PATH = re.compile(
    r"/(healthz|readyz|events/stream|agent/sessions/[^/]+/events|(assets|icons|pdfjs)/.+)"
)
# Error text that carries user data: SQLAlchemy's bound values, Pydantic's rejected input.
_SQL_PARAMETERS = re.compile(r"\[parameters: .*?(?=\n\(Background on this error|\Z)", re.DOTALL)
_INPUT_VALUE = re.compile(r"input_value=.*?(?=, input_type=|\]\n|\]\Z)", re.DOTALL)
# Span attributes that are or may contain addresses, headers or model/tool content.
_SPAN_DROP_PREFIXES = (
    "url.",
    "http.url",
    "http.query",
    "http.fragment",
    "http.target",
    "http.request.header.",
    "http.response.header.",
    "client.",
    "user.",
    "user_agent.",
    "process.command_args",
)
_SPAN_DROP_CONTAINS = ("messages", "argument", "result", "instructions", "response.text")
# Requests served by a plain Starlette route, which the SDK cannot name by template.
_FIXED_PATHS = frozenset({"/mcp"})
# What stays of an outgoing request: where it went and how it ended.
_CLIENT_KEEP = ("http.request.method", "http.response.status_code")
# The structlog keys that go along with a reported log line: identifiers, never user content.
_LOG_TAGS = (
    "kind",
    "task",
    "capability",
    "provider",
    "template",
    "event_type",
    "request_id",
    "job_id",
)

_active = False


def traces_sample_rate(settings: Settings) -> float:
    """Errors only unless a rate is set: tracing spends the project's span quota."""
    return settings.sentry_traces_sample_rate or 0.0


def _clean_text(text: str) -> str:
    if "[parameters:" in text:
        text = _SQL_PARAMETERS.sub("[parameters: removed]", text)
    if "input_value=" in text:
        text = _INPUT_VALUE.sub("input_value=<removed>", text)
    return text


def _dict(value: Any) -> dict[str, Any]:
    return cast("dict[str, Any]", value) if isinstance(value, dict) else {}


def _scrub(event: Any, hint: Any) -> Any:
    """Never ship request bodies, URLs, cookies, headers or user identity, bound SQL values or
    rejected input: only the error and stack."""
    request = _dict(event.get("request"))
    for field in _REQUEST_FIELDS_TO_DROP:
        request.pop(field, None)
    event.pop("user", None)
    event.pop("breadcrumbs", None)
    _dict(event.get("extra")).pop("sys.argv", None)
    source = _dict(event.get("transaction_info")).get("source")
    if source == "url":  # named after the raw path when no route matched: anything
        event["transaction"] = "<unmatched>"
    elif source not in ("route", "component") and not str(event.get("transaction")).startswith(
        "job "
    ):
        # An error logged outside a request or job picks up the query an idle worker ran last.
        event.pop("transaction", None)
    values = cast("list[dict[str, Any]]", _dict(event.get("exception")).get("values") or [])
    for value in values:
        if isinstance(value.get("value"), str):
            value["value"] = _clean_text(value["value"])
    if isinstance(event.get("message"), str):
        event["message"] = _clean_text(event["message"])
    entry = _dict(event.get("logentry"))
    for field in ("message", "formatted"):
        if isinstance(entry.get(field), str):
            entry[field] = _clean_text(entry[field])
    entry.pop("params", None)
    return event


def _scrub_span(span: Any, hint: Any) -> Any:
    """A span keeps its route (the name of a request), timing, status and SQL text with
    placeholders: no paths or query strings, headers, error text with values, or AI content."""
    attributes: dict[str, Any] = span.get("attributes") or {}
    if attributes.get("sentry.op") == "http.client":
        method = attributes.get("http.request.method", "")
        host = urlsplit(str(attributes.get("url.full", ""))).hostname or ""
        span["name"] = f"{method} {host}".strip()
        attributes = {
            k: v for k, v in attributes.items() if k.startswith("sentry.") or k in _CLIENT_KEEP
        }
        attributes["server.address"] = host
    else:
        path = attributes.get("url.path")
        attributes = {
            k: _clean_text(v) if isinstance(v, str) else v
            for k, v in attributes.items()
            if not k.startswith(_SPAN_DROP_PREFIXES)
            and not any(p in k for p in _SPAN_DROP_CONTAINS)
        }
        if attributes.get("sentry.segment.name.source") == "url":
            # Named after the raw path, which may be anything: only the routes that are not
            # matched by a route object (Starlette `Route`s) keep theirs.
            name = path if path in _FIXED_PATHS else "<unmatched>"
            span["name"] = f"{attributes.get('http.request.method', '')} {name}".strip()
        if span.get("is_segment"):
            attributes["sentry.segment.name"] = span["name"]
        elif str(attributes.get("sentry.segment.name", "")).startswith(("http://", "https://")):
            attributes["sentry.segment.name"] = "<unmatched>"
    span["attributes"] = attributes
    return span


def _sample(rate: float, follow_parent: bool) -> Any:
    def sample(context: dict[str, Any]) -> float:
        if context["transaction_context"].get("op") not in _ROOT_OPS:
            return 0
        asgi = context.get("asgi_scope")
        if asgi is not None and _UNTRACED_PATH.fullmatch(asgi.get("path", "")):
            return 0
        # A frontend's trace continues with its decision, but only one served from here: anyone
        # can send the header, and elsewhere it would let a request choose to be traced.
        parent = context.get("parent_sampled") if follow_parent else None
        return float(parent) if parent is not None else rate

    return sample


def init_sentry(settings: Settings) -> bool:
    global _active
    if not settings.sentry_dsn:
        return False
    import logging

    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration

    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        release=f"semestra@{__version__}",
        environment=settings.env,
        # Collect nothing about the user or the request beyond the error and its stack; every
        # category defaults to on in sentry-sdk 3.
        data_collection={
            "user_info": False,
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "off"}},
            "http_bodies": [],
            "url_query_params": {"mode": "off"},
            "graphql": {"document": False, "variables": False},
            "gen_ai": {"inputs": False, "outputs": False},
            "mcp": {"inputs": False, "outputs": False},
            "database_query_data": False,
            "queues": False,
            "stack_frame_variables": False,
        },
        max_request_body_size="never",
        # Not `traces_sample_rate`: only requests and jobs may start a trace (`_sample`).
        traces_sampler=_sample(traces_sample_rate(settings), settings.serve_web),
        # Third parties (the LMS, model providers) get no trace headers.
        trace_propagation_targets=[],
        before_send=_scrub,
        before_send_span=_scrub_span,
        # Request paths in access logs and the like: none of it is sent.
        before_breadcrumb=lambda crumb, hint: None,
        # Standard-library errors (uvicorn, libraries) become events, as before 3.0 turned the
        # integration off by default; no Sentry Logs.
        integrations=[
            LoggingIntegration(level=None, event_level=logging.ERROR, breadcrumb_level=None)
        ],
    )
    _active = True
    return True


def report_log_error(event_dict: Any) -> None:
    """Sends a structlog line of level error or above (`core/logging.py`): its exception, or
    else its event name. Plain strings and identifiers only: the line's other values may hold
    user content. The SDK's dedupe drops an exception that was already reported."""
    if not _active:
        return
    try:
        import sentry_sdk

        from semestra.core.errors import AppError

        exc = event_dict.get("exc_info")
        if exc is True:
            exc = sys.exception()
        elif isinstance(exc, tuple):
            exc = exc[1]  # pyright: ignore[reportUnknownVariableType]
        if not isinstance(exc, BaseException):
            exc = None
        if isinstance(exc, AppError) and exc.status < 500:
            return  # an expected answer, not a fault
        name = str(event_dict.get("event"))
        tags = {"log_event": name[:200]}
        for key in _LOG_TAGS:
            if (value := event_dict.get(key)) is not None:
                tags[key] = str(value)[:200]
        level = "fatal" if event_dict.get("level") == "critical" else "error"
        if exc is not None:
            sentry_sdk.capture_exception(exc, level=level, tags=tags)
        else:
            sentry_sdk.capture_message(name[:200], level=level, tags=tags)
    except Exception:  # noqa: S110  # reporting must never break the caller
        pass


def job_span(kind: str) -> contextlib.AbstractContextManager[Any]:
    """A trace for one run of a background job, named by its kind. Its queries are children of
    it (the database threads run in a copy of the caller's context). No cost when off."""
    if not _active:
        return contextlib.nullcontext()
    return _job_span(kind)


@contextlib.contextmanager
def _job_span(kind: str) -> Generator[None]:
    import sentry_sdk

    # Its own scope: the workers share the one they were started with, where the span of a job
    # would become the parent of whatever runs next.
    with sentry_sdk.isolation_scope():
        sentry_sdk.new_trace()  # one trace per run, not one for the whole process
        with sentry_sdk.start_span(
            name=f"job {kind}",
            attributes={"sentry.op": _JOB_OP, "sentry.origin": "manual"},
            parent_span=None,
        ):
            yield
