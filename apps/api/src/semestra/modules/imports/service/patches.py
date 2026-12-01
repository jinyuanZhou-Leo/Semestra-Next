"""Read again (M08 §3.4): a to-do or event an earlier import made becomes an update of it."""

from collections.abc import Iterable
from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from semestra.core.context import Ctx
from semestra.modules.academics import service as academics
from semestra.modules.imports import build, deps
from semestra.modules.imports.models import ImportsSession
from semestra.modules.imports.schemas import DATA_MODELS, NewItem


def _course_id(data: dict[str, Any]) -> str | None:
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


def _changes(now: dict[str, Any], new: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """The fields the import would change: one it could not read (no value) changes nothing."""
    return {
        name: {"old": now.get(name), "new": value, "apply": True}
        for name, value in new.items()
        if value is not None and not same_value(now.get(name), value)
    }


def _patch(item: NewItem, type_: str, data: dict[str, Any]) -> NewItem:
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


def _local(value: Any, tz: ZoneInfo) -> datetime:
    at = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    return at.astimezone(tz)


def event_fields(event: dict[str, Any], tz: ZoneInfo) -> dict[str, Any]:
    """An event as an import names it: the Program's local day and times."""
    start, end = _local(event["start_at"], tz), _local(event["end_at"], tz)
    timed = not event.get("all_day")
    return {
        "title": event["title"],
        "date": start.date().isoformat(),
        "start_time": start.time().isoformat() if timed else None,
        "end_time": end.time().isoformat() if timed else None,
        "location": event.get("location"),
    }


TASK_AS_EVENT = {"due_date": "date", "due_time": "start_time"}


def _task_as_event(task: dict[str, Any], now: dict[str, Any]) -> dict[str, Any]:
    """A to-do read from pasted text, as a change of the event it is: its day and place, and when
    it has a time and the event has times, the event's start with its length kept."""
    data = DATA_MODELS["task"].model_validate(task).model_dump(mode="json")
    new: dict[str, Any] = {
        "title": data["title"],
        "date": data.get("due_date"),
        "location": data.get("location"),
    }
    at, start, end = data.get("due_time"), now.get("start_time"), now.get("end_time")
    if data.get("due_date") and at and start and end:
        length = datetime.combine(date.min, time.fromisoformat(end)) - datetime.combine(
            date.min, time.fromisoformat(start)
        )
        moved = datetime.combine(date.min, time.fromisoformat(at))
        if moved + length < datetime.combine(date.min + timedelta(days=1), time()):
            new |= {"start_time": at, "end_time": (moved + length).time().isoformat()}
    return new


def _notes_with_place(notes: str, place: str | None) -> str | None:
    """A to-do's notes once they name the place read again (an exam's new room), or None when
    they already do: notes of at most one line are the place (the import wrote it there), longer
    ones are the user's and keep it as their last line. The review shows old → new."""
    if not place or place in notes:
        return None
    return f"{notes.rstrip()}\n{place}" if "\n" in notes.strip() else place


async def patch_imported(ctx: Ctx, row: ImportsSession, items: list[NewItem]) -> list[NewItem]:
    """Each to-do and event item whose source an earlier import already wrote (as the commit
    writes it) becomes a `task_patch`/`event_patch` of that one, listing only what would change;
    one that would change nothing is left out. Items of a new course have nothing yet."""
    wanted: dict[str, dict[str, int]] = {"task": {}, "event": {}}
    for index, item in enumerate(items):
        if item.type not in wanted or not item.data.get("source_ref"):
            continue
        if str(item.data.get("course_ref") or "").startswith("item:"):
            continue
        ref = build.shared_source_ref(item.type, item.data, "", _course_id(item.data))
        wanted[item.type][ref] = index
    found: dict[int, NewItem | None] = {}  # None: nothing would change
    if wanted["task"] and deps.has_capability("tasks.item.query"):
        page = await deps.call(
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
            data = DATA_MODELS["task"].model_validate(items[index].data).model_dump(mode="json")
            new = {"title": data["title"]}
            if data.get("due_date"):  # a time means nothing without its day
                new |= {"due_date": data["due_date"], "due_time": data.get("due_time")}
            if notes := _notes_with_place(task.get("notes") or "", data.get("location")):
                new["notes"] = notes
            changes = _changes(task, new)
            found[index] = (
                _patch(
                    items[index],
                    "task_patch",
                    {"task_id": task["id"], "label": task["title"], "changes": changes},
                )
                if changes
                else None
            )
    # Text pasted into the to-do list reads everything as to-dos (M05 §5.1); one that an earlier
    # import wrote as an event (the syllabus's midterm) is still that event, moved.
    if row.source_meta.get("only") == "dates":
        for ref, index in wanted["task"].items():
            if index not in found:
                wanted["event"].setdefault(ref, index)
    if wanted["event"] and deps.has_capability("schedule.event.list"):
        listed = await deps.call(
            ctx,
            "schedule.event.list",
            {
                "program_id": row.program_id,
                "source_kind": build.written_source_kind("event", row.source_kind),
                "source_refs": list(wanted["event"])[:500],
            },
        )
        events = listed.get("items", [])
        tz = ZoneInfo((await academics.get_program_row(ctx, row.program_id)).timezone)
        for event in events:
            index = wanted["event"].get(event["source_ref"])
            if index is None:
                continue
            now = event_fields(event, tz)
            item = items[index]
            if item.type == "task":
                new = _task_as_event(item.data, now)
                # Where each value was read, under the event's names.
                item = item.model_copy(
                    update={
                        part: {TASK_AS_EVENT.get(k, k): v for k, v in getattr(item, part).items()}
                        for part in ("evidence", "confidence")
                    }
                )
            else:
                data = DATA_MODELS["event"].model_validate(items[index].data)
                data = data.model_dump(mode="json")
                new = {k: data.get(k) for k in ("title", "date", "location")}
                if data.get("date") and not data.get("all_day"):
                    new |= {"start_time": data.get("start_time"), "end_time": data.get("end_time")}
            changes = _changes(now, new)
            found[index] = (
                _patch(
                    item,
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
