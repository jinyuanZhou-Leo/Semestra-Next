import logging

import structlog

from semestra.core.observability import report_log_error


def _report_errors(
    logger: object, method_name: str, event_dict: structlog.typing.EventDict
) -> structlog.typing.EventDict:
    """Errors logged here never reach Sentry on their own (structlog prints directly)."""
    if event_dict.get("level") in ("error", "critical"):
        report_log_error(event_dict)
    return event_dict


def configure_logging(level: str = "INFO", *, json: bool = True) -> None:
    logging.basicConfig(level=level.upper(), format="%(message)s")
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            # Before `format_exc_info` turns the exception into text.
            _report_errors,
            # JSON has no place for a traceback unless it is rendered into the event first;
            # `log.exception` would otherwise only say `exc_info: true`.
            *(
                [structlog.processors.format_exc_info, structlog.processors.JSONRenderer()]
                if json
                else [structlog.dev.ConsoleRenderer()]
            ),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(
            logging.getLevelNamesMapping()[level.upper()]
        ),
    )
