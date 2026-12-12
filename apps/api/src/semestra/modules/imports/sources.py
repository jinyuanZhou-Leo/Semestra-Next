"""What each kind of import is (M08 §3): one row per `source_kind`, so a new kind is one new row
here, and a kind without one fails at import time instead of being missed somewhere."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, cast, get_args

from semestra.modules import ai
from semestra.modules.imports.schemas import ReadMode, SourceKind


@dataclass(frozen=True)
class Source:
    # The model that reads it; None: there is nothing to read (an ICS file, the platform's
    # assignments, what Sem adds itself).
    purpose: ai.Purpose | None
    # The `source_kind` of the to-dos, events and assessments it writes, which an import read
    # again looks up: what is read from a document or text is one source (`syllabus`), so the
    # midterm a pasted announcement moves is the syllabus's.
    task: str
    event: str
    assessment: str = "syllabus"
    # The text it is given is kept with the session and read.
    reads_text: bool = False
    # Started only by another module (M09), with what it keeps for its commit hook.
    module: bool = False


SOURCES: dict[SourceKind, Source] = {
    "ics": Source(None, task="syllabus", event="ics"),
    "syllabus": Source("extraction", task="syllabus", event="syllabus"),
    "timetable_image": Source("vision", task="syllabus", event="syllabus"),
    "text": Source("extraction", task="syllabus", event="syllabus", reads_text=True),
    # Text pasted into a new to-do (`paste.py`): its to-dos are the user's own, with no source,
    # so nothing read later is ever matched to them.
    "paste": Source("extraction", task="manual", event="syllabus", reads_text=True),
    "lms": Source(None, task="lms", event="lms", assessment="lms", module=True),
    "lms_announcement": Source(None, task="syllabus", event="lms_announcement", module=True),
    "agent": Source(None, task="agent", event="agent"),
}


@dataclass(frozen=True)
class ReadModeSpec:
    """What a `source_meta.only` value means (M08 §4.4), so no code compares the string."""

    # The source kinds that can be read this way; None: any.
    kinds: tuple[SourceKind, ...] | None = None
    # Reads only the deadlines (as to-dos) and dated events, by `extraction.extract_dates`; the
    # Program's today gives the year of a day written without one.
    dates_only: bool = False
    # Keeps only the field changes of the target course ("update course info from syllabus").
    course_fields_only: bool = False


READ_MODES: dict[ReadMode, ReadModeSpec] = {
    "course_info": ReadModeSpec(course_fields_only=True),
    "dates": ReadModeSpec(kinds=("text", "syllabus"), dates_only=True),
}


def read_mode(source_meta: Mapping[str, Any]) -> ReadModeSpec | None:
    """The mode a session's `source_meta` (stored as JSON) asks for, None for the default."""
    only = source_meta.get("only")
    return None if only is None else READ_MODES[cast(ReadMode, only)]


def source(kind: str) -> Source:
    """The row of a session's `source_kind` (stored as text)."""
    return SOURCES[cast(SourceKind, kind)]


if set(SOURCES) != set(get_args(SourceKind)):
    raise RuntimeError("imports.sources.SOURCES must have one row per SourceKind")
if set(READ_MODES) != set(get_args(ReadMode)):
    raise RuntimeError("imports.sources.READ_MODES must have one row per ReadMode")
