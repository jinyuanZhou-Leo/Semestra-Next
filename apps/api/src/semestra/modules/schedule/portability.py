"""M13 export/import adapter: class types, sections with their meetings and the meetings'
exceptions, one-off events.

Subscription links are not exported: their token is a credential. They go with the account.

Version 1 (up to 1.15) had no sections: each meeting carried its section's type, code,
instructor and weeks. `_v1_to_v2` groups them into sections the way migration 0037 does.
Backups made before migration 0081 get the built-in office hours type (`_0081`); before 0084,
events read from a text or timetable image get the source kind `syllabus` (`_0084`); before
0095, an all-day event was kept as the moments of its local midnights, which `_0095` reads as its
days in the Program's zone. Before 0113 a Program could miss its built-in types (written after
commit then); `_0113` adds the missing ones after its own, as the migration does.
"""

from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from semestra.core.db import new_id
from semestra.modules.portability import Table, table_adapter
from semestra.modules.portability.registry import OlderArchive, register_reshape
from semestra.modules.schedule.event_types import BUILTIN_TYPES
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleFeed,
    ScheduleMeeting,
    ScheduleMeetingException,
    ScheduleSection,
)

# What a version 1 meeting held for its section.
_SECTION = (
    "course_id", "term_id", "type_code", "section_code", "instructor", "recurrence",
    "anchor_week", "start_week", "end_week", "skip_breaks",
)  # fmt: skip


def _weeks(m: dict[str, Any]) -> tuple[Any, ...]:
    biweekly = m.get("recurrence") == "biweekly"
    return (
        m.get("recurrence"),
        m.get("anchor_week") if biweekly else None,
        m.get("start_week"),
        m.get("end_week"),
        bool(m.get("skip_breaks")),
    )


def _v1_to_v2(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """No class moves: meetings with a code that run in the same weeks become one section per
    course, term, type, code and weeks. When a code's times run in different weeks, the weeks
    with the most times keep the code (on a tie, those of the first time by weekday and start);
    the others become sections without one, their times titled with the code. A meeting without
    a code is a section of its own. A section takes the first instructor any of its times had.
    Meeting ids stay, so their exceptions still point at them."""
    del archive
    old = [m for m in payload.get("meetings") or [] if isinstance(m, dict)]
    old.sort(key=lambda m: (m.get("weekday") or 0, m.get("start_time") or "", m.get("id") or ""))
    groups: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
    for m in old:
        code = m.get("section_code") or ""
        named = (m.get("course_id"), m.get("term_id"), m.get("type_code"), code)
        groups.setdefault((*named, _weeks(m)) if code else (m.get("id"),), []).append(m)
    # A code -> the weeks that keep it: the largest group, the first one on a tie.
    keeper: dict[tuple[Any, ...], tuple[Any, ...]] = {}
    best: dict[tuple[Any, ...], int] = {}
    for key, times in groups.items():
        if len(key) == 5 and len(times) > best.get(key[:4], 0):
            best[key[:4]] = len(times)
            keeper[key[:4]] = key[4]
    sections: list[dict[str, Any]] = []
    meetings: list[dict[str, Any]] = []
    for key, times in groups.items():
        first = times[0]
        code = first.get("section_code") or ""
        keeps_code = bool(code) and keeper.get(key[:4]) == key[4]
        section = {
            "id": new_id(),
            **{name: first.get(name) for name in _SECTION},
            "section_code": code if keeps_code else "",
            "instructor": next((m["instructor"] for m in times if m.get("instructor")), None),
            "created_at": min(m.get("created_at") or "" for m in times),
            "updated_at": max(m.get("updated_at") or "" for m in times),
        }
        sections.append(section)
        for m in times:
            meeting = {k: v for k, v in m.items() if k not in _SECTION}
            if code and not keeps_code:
                meeting["title"] = m.get("title") or code
            meetings.append({**meeting, "section_id": section["id"]})
    return {**payload, "sections": sections, "meetings": meetings}


def _0081(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """Every Program gets the built-in type OH after its other types, as migration 0081 does; a
    Program with an OH type of its own keeps it."""
    types = [t for t in payload.get("event_types") or [] if isinstance(t, dict)]
    last: dict[str, int] = {}
    has_oh: set[str] = set()
    for t in types:
        program_id = str(t.get("program_id") or "")
        last[program_id] = max(last.get(program_id, -1), int(t.get("position") or 0))
        if t.get("code") == "OH":
            has_oh.add(program_id)
    academics = archive.payload("academics") or {}
    programs = [
        str(p.get("id") or "") for p in academics.get("programs") or [] if isinstance(p, dict)
    ]
    added = [
        {
            "id": new_id(),
            "program_id": program_id,
            "code": "OH",
            "name": "Office hours",
            "color": None,
            "icon": "door-open",
            "builtin": True,
            "position": last.get(program_id, -1) + 1,
        }
        for program_id in dict.fromkeys([*programs, *last])
        if program_id and program_id not in has_oh
    ]
    return {**payload, "event_types": [*types, *added]}


register_reshape("0081", "schedule", _0081)


def _0084(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """Events read from a pasted text or a timetable image get the source kind `syllabus`, as
    migration 0084 does."""
    del archive
    events = [
        {**e, "source_kind": "syllabus"}
        if isinstance(e, dict) and e.get("source_kind") in ("text", "timetable_image")
        else e
        for e in payload.get("events") or []
    ]
    return {**payload, "events": events}


register_reshape("0084", "schedule", _0084)


def _zone(name: Any) -> ZoneInfo:
    try:
        return ZoneInfo(str(name))
    except ZoneInfoNotFoundError, ValueError:
        return ZoneInfo("UTC")


def _days(start: Any, end: Any, zone: ZoneInfo) -> tuple[str | None, str | None]:
    """An all-day event's first and last day, from the moments it was kept as: the day it starts
    in the Program's zone, and as many days as it lasts (as migration 0095's `_days_long`: whole
    days from midnight to midnight in the zone it was made in, an older import's ending at noon
    of its last day)."""
    try:
        start_at = datetime.fromisoformat(str(start))
        end_at = datetime.fromisoformat(str(end))
    except ValueError:
        return None, None
    first = start_at.astimezone(zone).date()
    days = max(1, (end_at - start_at + timedelta(hours=13)) // timedelta(days=1))
    return first.isoformat(), (first + timedelta(days=days - 1)).isoformat()


def _0095(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """All-day events keep their days, timed ones their moments (as migration 0095)."""
    academics = archive.payload("academics") or {}
    zones = {
        p.get("id"): _zone(p.get("timezone"))
        for p in academics.get("programs") or []
        if isinstance(p, dict)
    }
    events: list[Any] = []
    for e in payload.get("events") or []:
        if isinstance(e, dict) and "start_date" not in e:
            if e.get("all_day"):  # pyright: ignore[reportUnknownMemberType]
                zone = zones.get(e.get("program_id"), ZoneInfo("UTC"))  # pyright: ignore[reportUnknownMemberType]
                first, last = _days(e.get("start_at"), e.get("end_at"), zone)  # pyright: ignore[reportUnknownMemberType]
                e = {**e, "start_at": None, "end_at": None, "start_date": first, "end_date": last}
            else:
                e = {**e, "start_date": None, "end_date": None}
        events.append(e)
    return {**payload, "events": events}


register_reshape("0095", "schedule", _0095)


def _0113(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """Every Program gets the built-in types it lacks (by code), after its own, as migration
    0113 does."""
    types = [t for t in payload.get("event_types") or [] if isinstance(t, dict)]
    codes: dict[str, set[str]] = {}
    last: dict[str, int] = {}
    for t in types:
        program_id = str(t.get("program_id") or "")
        codes.setdefault(program_id, set()).add(str(t.get("code")))
        last[program_id] = max(last.get(program_id, -1), int(t.get("position") or 0))
    academics = archive.payload("academics") or {}
    added: list[dict[str, Any]] = []
    for p in academics.get("programs") or []:
        program_id = str(p.get("id") or "") if isinstance(p, dict) else ""
        if not program_id:
            continue
        for code, name, icon in BUILTIN_TYPES:
            if code in codes.get(program_id, set()):
                continue
            last[program_id] = last.get(program_id, -1) + 1
            added.append(
                {
                    "id": new_id(),
                    "program_id": program_id,
                    "code": code,
                    "name": name,
                    "color": None,
                    "icon": icon,
                    "builtin": True,
                    "position": last[program_id],
                }
            )
    return {**payload, "event_types": [*types, *added]}


register_reshape("0113", "schedule", _0113)


ADAPTER = table_adapter(
    module="schedule",
    schema_version=2,
    upgrades={1: _v1_to_v2},
    depends_on=("academics",),
    tables=(
        Table(ScheduleEventType, "event_types", refs={"program_id": "required"}),
        Table(ScheduleSection, "sections", refs={"course_id": "required", "term_id": "required"}),
        Table(ScheduleMeeting, "meetings", refs={"section_id": "required"}),
        Table(ScheduleMeetingException, "meeting_exceptions", refs={"meeting_id": "required"}),
        Table(
            ScheduleEvent,
            "events",
            refs={"program_id": "required", "term_id": "optional", "course_id": "optional"},
        ),
        Table(ScheduleFeed, "feeds", exported=False),
    ),
)
