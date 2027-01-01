"""Reading back the positions this server handed out: a list's `cursor`, a stream's
`Last-Event-ID`."""

import re

from semestra.core.errors import AppError

# ASCII digits only: `str.isdigit` also accepts "²", which `int` refuses. At most 18, so that
# the number (and a page size added to it) still fits SQLite's 64-bit integer.
_POSITION = re.compile(r"[0-9]{1,18}")


def position(text: str) -> int | None:
    """`text` as a position; None when it is none."""
    return int(text) if _POSITION.fullmatch(text) else None


def cursor_offset(cursor: str | None) -> int:
    """The offset a `next_cursor` stands for (the start without one); 422 for anything else."""
    if not cursor:
        return 0
    offset = position(cursor)
    if offset is None:
        raise AppError("common.validation", 422, errors=[{"loc": ["cursor"], "code": "cursor"}])
    return offset
