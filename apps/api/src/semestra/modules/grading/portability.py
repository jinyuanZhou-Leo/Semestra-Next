"""M13 export/import adapter: grade scales, course results, categories and assessments.

Version 2 names a scale's switch `hide_grades` (it hides every grade figure, migration 0047);
version 1 (up to 2.0 beta) called it `hide_gpa`, and `_v1_to_v2` renames it. Backups made before
migration 0095 keep an assessment's deadline as a moment (`due_at`, `due_has_time`); `_0095`
reads it as a date and time in its Program's zone, as the migration does. Backups made before
migration 0097 could switch a course's gradebook off and keep a hand-entered `manual_percentage`;
`_0097` makes it the course's final grade, as the migration does.
"""

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from semestra.modules.grading.models import (
    GradingAssessment,
    GradingCategory,
    GradingCourseResult,
    GradingScale,
)
from semestra.modules.portability import Table, table_adapter
from semestra.modules.portability.registry import OlderArchive, register_reshape


def _v1_to_v2(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    scales = [
        {
            **{k: v for k, v in scale.items() if k != "hide_gpa"},
            "hide_grades": scale.get("hide_gpa", False),
        }
        if isinstance(scale, dict)
        else scale
        for scale in payload.get("scales") or []
    ]
    return {**payload, "scales": scales}


def _zone(name: Any) -> ZoneInfo:
    try:
        return ZoneInfo(str(name))
    except ZoneInfoNotFoundError, ValueError:
        return ZoneInfo("UTC")


def course_zones(archive: OlderArchive) -> dict[str, ZoneInfo]:
    """Each course's Program's time zone in the archive, by course id."""
    academics = archive.payload("academics") or {}
    programs = {
        p.get("id"): _zone(p.get("timezone"))
        for p in academics.get("programs") or []
        if isinstance(p, dict)
    }
    return {
        c["id"]: programs.get(c.get("program_id"), ZoneInfo("UTC"))
        for c in academics.get("courses") or []
        if isinstance(c, dict) and c.get("id")
    }


def local_due(raw: Any, has_time: bool, zone: ZoneInfo) -> tuple[str | None, str | None]:
    """A deadline kept as a moment, as the date and time it reads as in `zone` (ISO strings):
    a date-only one was stored as 23:59 of its day there."""
    if not isinstance(raw, str) or not raw:
        return None, None
    try:
        local = datetime.fromisoformat(raw).astimezone(zone)
    except ValueError:
        return None, None
    clock = local.time().replace(second=0, microsecond=0, tzinfo=None)
    return local.date().isoformat(), clock.isoformat() if has_time else None


def _todo_days(archive: OlderArchive) -> dict[Any, str]:
    """The day each assessment's to-do is due (the earliest, ISO), by assessment id."""
    days: dict[Any, str] = {}
    for t in (archive.payload("tasks") or {}).get("items") or []:
        day = t.get("due_date") if isinstance(t, dict) else None
        if isinstance(day, str) and t.get("assessment_id"):
            key = t["assessment_id"]
            days[key] = min(day, days.get(key, day))
    return days


def _0095(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """As migration 0095: a deadline reads in its Program's zone, except a date-only one that has
    a to-do, which takes the to-do's day (the one shown before the zone changed)."""
    zones = course_zones(archive)
    todo_days = _todo_days(archive)
    assessments: list[Any] = []
    for a in payload.get("assessments") or []:
        if isinstance(a, dict) and "due_at" in a:
            rest: dict[str, Any] = {
                k: v
                for k, v in a.items()  # pyright: ignore[reportUnknownVariableType]
                if k not in ("due_at", "due_has_time")
            }
            zone = zones.get(str(rest.get("course_id")), ZoneInfo("UTC"))
            has_time = bool(a.get("due_has_time"))  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType]
            day, clock = local_due(a.get("due_at"), has_time, zone)  # pyright: ignore[reportUnknownArgumentType, reportUnknownMemberType]
            if day is not None and not has_time:
                day = todo_days.get(rest.get("id"), day)
            a = {**rest, "due_date": day, "due_time": clock}
        assessments.append(a)
    return {**payload, "assessments": assessments}


register_reshape("0095", "grading", _0095)


def _0097(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    results: list[Any] = []
    for r in payload.get("course_results") or []:
        if isinstance(r, dict) and ("manual_percentage" in r or "gradebook_enabled" in r):
            rest: dict[str, Any] = {
                k: v
                for k, v in r.items()  # pyright: ignore[reportUnknownVariableType]
                if k not in ("manual_percentage", "gradebook_enabled")
            }
            manual = r.get("manual_percentage")  # pyright: ignore[reportUnknownMemberType]
            if (
                r.get("gradebook_enabled") is False  # pyright: ignore[reportUnknownMemberType]
                and manual is not None
                and rest.get("basis", "percentage") == "percentage"
            ):
                rest["final_override_percentage"] = manual
            r = rest
        results.append(r)
    return {**payload, "course_results": results}


register_reshape("0097", "grading", _0097)


ADAPTER = table_adapter(
    module="grading",
    schema_version=2,
    upgrades={1: _v1_to_v2},
    depends_on=("academics",),
    tables=(
        Table(GradingScale, "scales", refs={"program_id": "required"}),
        Table(
            GradingCourseResult, "course_results", id_column=None, refs={"course_id": "required"}
        ),
        Table(GradingCategory, "categories", refs={"course_id": "required"}),
        Table(
            GradingAssessment,
            "assessments",
            refs={"course_id": "required", "category_id": "optional"},
        ),
    ),
)
