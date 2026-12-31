"""Turning an uploaded file into per-page markdown (M07 §3.1, stages "detecting" and "parsing").

Files are read in child processes (`modules/files/isolated.py`) that import only this package, so it
is outside `modules` and imports nothing else of Semestra: importing any feature module loads the
whole application, which took a second for every file on Windows."""

from semestra.parsing.detect import Detected, decode_text, detect
from semestra.parsing.readers import (
    ParsedDocument,
    ParsedPage,
    ParseError,
    parse,
)
from semestra.parsing.render import PageRenderer

__all__ = [
    "Detected",
    "PageRenderer",
    "ParseError",
    "ParsedDocument",
    "ParsedPage",
    "decode_text",
    "detect",
    "parse",
]
