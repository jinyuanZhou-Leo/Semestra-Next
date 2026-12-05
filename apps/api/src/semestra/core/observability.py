"""Optional Sentry error tracking. Disabled when `SEMESTRA_SENTRY_DSN` is empty."""

from typing import Any

from semestra.core.config import Settings

_REQUEST_FIELDS_TO_DROP = ("data", "cookies", "headers", "query_string", "env")


def _scrub(event: Any, hint: Any) -> Any:
    """Never ship request bodies, cookies, headers or user identity: only the error and stack."""
    request: Any = event.get("request")
    if isinstance(request, dict):
        for field in _REQUEST_FIELDS_TO_DROP:
            request.pop(field, None)  # pyright: ignore[reportUnknownMemberType]
    event.pop("user", None)
    return event


def init_sentry(settings: Settings) -> bool:
    if not settings.sentry_dsn:
        return False
    import logging

    import sentry_sdk
    from sentry_sdk.integrations.logging import LoggingIntegration

    sentry_sdk.init(
        dsn=settings.sentry_dsn,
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
        traces_sample_rate=0,
        before_send=_scrub,
        # Standard-library errors (uvicorn, libraries) become events, as before 3.0 turned the
        # integration off by default; no Sentry Logs.
        integrations=[
            LoggingIntegration(level=None, event_level=logging.ERROR, breadcrumb_level=logging.INFO)
        ],
    )
    return True
