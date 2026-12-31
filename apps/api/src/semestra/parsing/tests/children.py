"""Stand-ins for the child processes that read files (`parsing/child.py`), for the tests of
`modules/files/isolated.py`. A module of their own, as light to import as the real ones: in a test
module they would load the whole application before they run."""

import sys
import time
from typing import Any

from semestra.parsing import child
from semestra.parsing.child import Digest, Recognized


def hang(*_args: object) -> None:
    time.sleep(60)


def die(*_args: object) -> None:
    """What a crash in C code does; the memory limit is no less sudden."""
    import faulthandler

    faulthandler._read_null()  # pyright: ignore[reportAttributeAccessIssue]


def run_out_of_memory(conn: object, *_args: object) -> None:
    def explode(*_a: object, **_k: object) -> None:
        raise MemoryError

    child.parse = explode  # pyright: ignore[reportAttributeAccessIssue]
    child.parse_child(conn, *_args)  # pyright: ignore[reportArgumentType]


def slow_to_load(conn: Any, model: str, data: bytes, pdf: bool) -> None:
    """An OCR child whose engine takes 2 s to load on the first page it reads."""
    loaded = False
    while (request := conn.recv()) is not None:
        digest_only, pages = request
        for index, _page in enumerate(pages):
            if digest_only:
                conn.send(Digest(index, f"page-{index}"))
                continue
            if not loaded:
                time.sleep(2)
                loaded = True
            conn.send(Recognized(index, [], f"page-{index}"))
        conn.send(None)


def exits(conn: object) -> None:
    del conn
    sys.exit(1)


def exits_when_asked(conn: Any, *_args: object) -> None:
    conn.recv()
    sys.exit(1)
