"""Read again (M08 §3.4): a to-do or event an earlier import made becomes an update of it."""

from collections.abc import Iterable
from datetime import datetime, time
from typing import Any, get_args
from zoneinfo import ZoneInfo

from semestra.core.context import SyncCtx
from semestra.modules.academics import service as academics
from semestra.modules.imports import build, deps
from semestra.modules.imports.models import ImportsSession
from semestra.modules.imports.schemas import (
    DATA_MODELS,
    EventPatchField,
    NewItem,
    TaskPatchField,
)

# What reading a to-do or event again can change: every field a `task_patch`/`event_patch` has
# (the schema's lists), read from the draft under the same name.
TASK_PATCH_FIELDS: frozenset[str] = frozenset(get_args(TaskPatchField))
EVENT_PATCH_FIELDS: frozenset[str] = frozenset(get_args(EventPatchField))
for _fields, _type in ((TASK_PATCH_FIELDS, "task"), (EVENT_PATCH_FIELDS, "event")):
    if missing := _fields - DATA_MODELS[_type].model_fields.keys():
        raise TypeError(f"{_type}_patch fields not in the {_type} draft: {sorted(missing)}")


def _read(type_: str, data: dict[str, Any], fields: frozenset[str]) -> dict[str, Any]:
    """The draft's values of `fields`, as JSON (a field it has no value for: None, which
    changes nothing)."""
    return DATA_MODELS[type_].model_validate(data).model_dump(mode="json", include=set(fields))


def course_id_of(data: dict[str, Any]) -> str | None:
    return str(data.get("course_ref") or "").removeprefix("course:") or None


def same_value(a: Any, b: Any) -> bool:
    """Whether a field holds the same value (a time with or without seconds is one time)."""
    if isinstance(a, str) and isinstance(b, str):
        try:  # "23:59" and "23:59:00" are one time
            return time.fromisoformat(a) == time.fromisoformat(b)
        except ValueError:
            return a == b
    return a == b


EXCEPTION_FIELDS = ("kind", "new_date", "new_start_time", "new_end_time", "new_location")


def class_day(exceptions: Iterable[Any], day: str) -> dict[str, Any] | None:
    """What one day of a weekly class already says (cancelled, or moved where), as a class
    change reads and checks it; None when the class is held as usual."""
    for exc in exceptions:
        data = exc if isinstance(exc, dict) else exc.model_dump(mode="json")
        if str(data["original_date"]) == day:
            return {name: data.get(name) for name in EXCEPTION_FIELDS}
    return None


def same_day(a: dict[str, Any] | None, b: dict[str, Any] | None) -> bool:
    """Whether two readings of a class day (`class_day`) say the same."""
    if a is None or b is None:
        return a is b
    return all(same_value(a.get(n), b.get(n)) for n in EXCEPTION_FIELDS)


def field_changes(now: dict[str, Any], new: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """The fields the import would change: one it could not read (no value) changes nothing."""
    return {
        name: {"old": now.get(name), "new": value, "apply": True}
        for name, value in new.items()
        if value is not None and not same_value(now.get(name), value)
    }


def as_patch(item: NewItem, type_: str, data: dict[str, Any]) -> NewItem:
    """The update of an existing one that `item` becomes: it keeps where each changed value was
    read, how sure the reading is, and whether the item was proposed at all (a deadline already in
    the gradebook stays unticked)."""
    changes = data["changes"]
    return NewItem(
        type=type_,  # pyright: ignore[reportArgumentType]
        data=data,
        evidence={k: v for k, v in item.evidence.items() if k in changes},
        confidence={k: v for k, v in item.confidence.items() if k in changes},
        decision=item.decision,
    )


def event_fields(event: dict[str, Any], tz: ZoneInfo) -> dict[str, Any]:
    """An event as an import names it: the Program's local day and times. `event` is an event
    as a capability returns it, in JSON (`model_dump(mode="json")`), so its values are ISO
    strings."""
    start = datetime.fromisoformat(event["start_at"]).astimezone(tz)
    end = datetime.fromisoformat(event["end_at"]).astimezone(tz)
    timed = not event.get("all_day")
    return {
        "title": event["title"],
        "date": start.date().isoformat() if timed else event["start_date"],
        "start_time": start.time().isoformat() if timed else None,
        "end_time": end.time().isoformat() if timed else None,
        "location": event.get("location"),
    }


def imported_events(
    ctx: SyncCtx, program_id: str, source_kind: str, wanted: dict[str, int]
) -> list[tuple[int, dict[str, Any], dict[str, Any]]]:
    """The events an earlier import wrote with these sources (`wanted`: source → item index):
    each with its item's index and its values as an import names them (`event_fields`)."""
    if not wanted or not deps.has_capability("schedule.event.list"):
        return []
    listed = deps.call(
        ctx,
        "schedule.event.list",
        {"program_id": program_id, "source_kind": source_kind, "source_refs": list(wanted)[:500]},
    )
    tz = ZoneInfo(academics.get_program_row(ctx, program_id).timezone)
    return [
        (wanted[event["source_ref"]], event_fields(event, tz), event)
        for event in listed.get("items", [])
        if event["source_ref"] in wanted
    ]


def patch_imported(ctx: SyncCtx, row: ImportsSession, items: list[NewItem]) -> list[NewItem]:
    """Each to-do and event item whose source an earlier import already wrote (as the commit
    writes it) becomes a `task_patch`/`event_patch` of that one, listing only what would change;
    one that would change nothing is left out. Items of a new course have nothing yet."""
    wanted: dict[str, dict[str, int]] = {"task": {}, "event": {}}
    for index, item in enumerate(items):
        if item.type not in wanted or not item.data.get("source_ref"):
            continue
        if str(item.data.get("course_ref") or "").startswith("item:"):
            continue
        ref = build.shared_source_ref(item.type, item.data, "", course_id_of(item.data))
        wanted[item.type][ref] = index
    found: dict[int, NewItem | None] = {}  # None: nothing would change
    if wanted["task"] and deps.has_capability("tasks.item.query"):
        page = deps.call(
            ctx,
            "tasks.item.query",
            {
                "program_id": row.program_id,
                "source_kind": build.written_source_kind("task", row.source_kind),
                "source_refs": list(wanted["task"])[:500],
                "completed": "include",
                "limit": 500,
            },
        )
        for task in page.get("items", []):
            index = wanted["task"].get(task["source_ref"])
            if index is None:
                continue
            new = _read("task", items[index].data, TASK_PATCH_FIELDS)
            if not new["due_date"]:  # a time means nothing without its day
                new["due_time"] = None
            changes = field_changes(task, new)
            found[index] = (
                as_patch(
                    items[index],
                    "task_patch",
                    {"task_id": task["id"], "label": task["title"], "changes": changes},
                )
                if changes
                else None
            )
    for index, now, event in imported_events(
        ctx, row.program_id, build.written_source_kind("event", row.source_kind), wanted["event"]
    ):
        new = _read("event", items[index].data, EVENT_PATCH_FIELDS)
        if not new["date"] or items[index].data.get("all_day"):  # no times of its own
            new["start_time"] = new["end_time"] = None
        changes = field_changes(now, new)
        found[index] = (
            as_patch(
                items[index],
                "event_patch",
                {"event_id": event["id"], "label": event["title"], "changes": changes},
            )
            if changes
            else None
        )
    out: list[NewItem] = []
    for index, item in enumerate(items):
        patch = found.get(index, item)
        if patch is not None:
            out.append(patch)
    return out
