"""Text pasted into a new to-do (M05 §5.1, M08 §4.4): an import of its own kind, `paste`.

Only the app's to-do list starts one. Its text is read like any text read for its dates (the same
request to the model), but what it finds are to-dos, in the list it was pasted in: every dated
thing is one, due when it happens, and a cancelled class is left out. They are new to-dos each
time, never matched to the ones an earlier paste or import made; only one named like an event an
earlier import wrote (the syllabus's midterm) is that event, moved.

The rest of the import (its session, review, retry, commit) is the generic one: this file holds
each step's rules for pasted text, which the pipeline asks for by the session's `source_kind`.
"""

from collections import Counter
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import select

from semestra.core.context import Ctx
from semestra.core.errors import AppError, not_found
from semestra.core.events import Event, events
from semestra.modules.imports import build, deps, extraction
from semestra.modules.imports.models import ImportsSession
from semestra.modules.imports.schemas import DATA_MODELS, NewItem, SessionCreateInput
from semestra.modules.imports.service.patches import (
    as_patch,
    course_id_of,
    field_changes,
    imported_events,
)

KIND = "paste"


def _invalid(code: str, *loc: str) -> AppError:
    return AppError("common.validation", 422, errors=[{"loc": list(loc), "code": code}])


async def check(ctx: Ctx, inp: SessionCreateInput) -> None:
    """Only the app's to-do list pastes text into a new to-do: an assistant or MCP client imports
    text as `text` (M08 §4.4). Where it was pasted (`source_meta.pasted`) goes with it, and with no
    other kind; the list it was pasted in is one of the Program's."""
    meta = inp.source_meta
    if inp.source_kind != KIND:
        if meta.pasted is not None:
            raise _invalid("paste_only", "source_meta", "pasted")
        return
    if ctx.delegated:
        raise _invalid("app_only", "source_kind")
    if meta.only is not None:
        raise _invalid("paste", "source_meta", "only")
    if not (inp.text or "").strip():
        raise _invalid("missing", "text")
    list_id = meta.pasted.list_id if meta.pasted else None
    if list_id is not None:
        lists = await deps.call(ctx, "tasks.list.list", {"program_id": inp.program_id})
        if all(each["id"] != list_id for each in lists.get("items", [])):
            raise not_found("list", list_id)


def build_items(
    ext: extraction.SyllabusExtraction,
    ctx: build.BuildContext,
    builder: build.Builder,
    source: dict[str, str | None],
) -> int:
    """What the text says is dated, each a to-do of the course it names, due when it happens,
    with its place (an exam's room); a cancelled class is left out."""
    before = len(builder.items)
    refs: Counter[str] = Counter()
    for d in ext.important_dates:
        if d.kind.value == "no_class":
            continue
        item = extraction.read_dated(d, ctx, source, extraction.dated_course(d, ctx), refs)
        if item is None:
            continue
        if place := (d.location.value or "").strip():
            item.fields.put("location", d.location, place[:200])
        extraction.add_dated_task(builder, ctx, item)
    return len(builder.items) - before


# A to-do's day and time, under the names of the event it moves.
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


async def patch_imported(ctx: Ctx, row: ImportsSession, items: list[NewItem]) -> list[NewItem]:
    """A to-do named like an event an earlier import read from a document or text (the
    syllabus's midterm, by its course and title) becomes an `event_patch` of that event, or is
    left out when nothing would change. Every other one stays a new to-do."""
    wanted: dict[str, int] = {}
    for index, item in enumerate(items):
        if item.data.get("source_ref"):
            ref = build.shared_source_ref("event", item.data, "", course_id_of(item.data))
            wanted[ref] = index
    found: dict[int, NewItem | None] = {}  # None: nothing would change
    events_kind = build.written_source_kind("event", KIND)
    for index, now, event in await imported_events(ctx, row.program_id, events_kind, wanted):
        item = items[index]
        changes = field_changes(now, _task_as_event(item.data, now))
        # Where each value was read, under the event's names.
        item = item.model_copy(
            update={
                part: {TASK_AS_EVENT.get(k, k): v for k, v in getattr(item, part).items()}
                for part in ("evidence", "confidence")
            }
        )
        found[index] = (
            as_patch(
                item,
                "event_patch",
                {"event_id": event["id"], "label": event["title"], "changes": changes},
            )
            if changes
            else None
        )
    return [patch for index, item in enumerate(items) if (patch := found.get(index, item))]


def task_fields(row: ImportsSession) -> dict[str, Any]:
    """How a pasted to-do is written: into the list it was pasted in, as one the user added
    (`manual`, with no source), so nothing later is ever matched to it."""
    pasted = row.source_meta.get("pasted") or {}
    return {"list_id": pasted.get("list_id"), "source_kind": "manual", "source_ref": None}


@events.subscribe("tasks.list.deleted")
async def on_list_deleted(ctx: Ctx, event: Event) -> None:
    """A list deleted while text pasted into it waits for review: its to-dos are added without a
    list ("Unsorted"), where that list's own to-dos go when they are kept (M05 §5.1)."""
    list_id = event.data.get("list_id")
    if not isinstance(list_id, str) or ctx.user_id is None:
        return
    rows = await ctx.db.scalars(
        select(ImportsSession).where(
            ImportsSession.user_id == ctx.user_id,
            ImportsSession.program_id == event.data["program_id"],
            ImportsSession.source_kind == KIND,
            ImportsSession.status != "discarded",
        )
    )
    for row in rows:
        pasted = row.source_meta.get("pasted") or {}
        if pasted.get("list_id") == list_id:
            rest = {k: v for k, v in pasted.items() if k != "list_id"}
            row.source_meta = {**row.source_meta, "pasted": rest}
