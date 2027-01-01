"""What the chat shows for a tool call (M12 §6.1): names instead of ids, and a few counts; and
the confirmation card of a write without its own preview (M12 §3.5): what changes, before → after.

The model never sees this. Labels are the user's own data (a term's name, a course code, a
file name); the UI words the line in its language around them. A call whose ids cannot be
resolved simply shows fewer details: never an id.
"""

import re
from dataclasses import asdict
from datetime import date, datetime, time
from decimal import Decimal
from enum import Enum
from typing import Any

import structlog
from pydantic import BaseModel

from semestra.core.capability import Capability, offered, registry
from semestra.core.context import Ctx
from semestra.core.errors import AppError
from semestra.core.labels import lookup

# A `*_ref` value that points at a record: `course:<id>`, `term:<id>`, or an import's `item:<id>`.
log = structlog.get_logger()

_REF = re.compile(r"^(course|term|item):(.+)$")


def _ref(value: Any) -> tuple[str, str] | None:
    found = _REF.match(value) if isinstance(value, str) else None
    return (found.group(1), found.group(2)) if found else None


def _id_fields(args: dict[str, Any]) -> list[tuple[str, list[str]]]:
    """(argument name without `_id`/`_ids`, ids) for every id argument, nested ones included, in
    argument order. A top-level `id` counts as field `id`; a `*_ref` value as its kind."""
    found: list[tuple[str, list[str]]] = []
    if isinstance(args.get("id"), str):
        found.append(("id", [args["id"]]))

    def walk(value: Any) -> None:
        if isinstance(value, list):
            for each in value:  # pyright: ignore[reportUnknownVariableType]
                walk(each)
            return
        if not isinstance(value, dict):
            return
        for key, inner in value.items():  # pyright: ignore[reportUnknownVariableType]
            name = str(key)  # pyright: ignore[reportUnknownArgumentType]
            if name.endswith("_id") and isinstance(inner, str):
                found.append((name.removesuffix("_id"), [inner]))
            elif name.endswith("_ids") and isinstance(inner, list):
                ids = [str(i) for i in inner if isinstance(i, str)]  # pyright: ignore[reportUnknownVariableType]
                found.append((name.removesuffix("_ids"), ids))
            elif name.endswith("_ref") and (ref := _ref(inner)) is not None:
                found.append((ref[0], [ref[1]]))
            else:
                walk(inner)

    walk(args)
    return found


async def _names_of(
    ctx: Ctx, capability: str, field: str, ids: list[str], args: dict[str, Any]
) -> dict[str, str]:
    """The names behind `ids`, the one way a resolver is called: a name that cannot be read
    leaves out only itself, never the rest of the card."""
    fn = lookup(capability, field)
    if fn is None or not ids:
        return {}
    try:
        return await ctx.call(fn, ids, args)
    except Exception:
        log.exception("agent_display_failed", capability=capability, field=field)
        return {}


async def labels(ctx: Ctx, capability: str, args: dict[str, Any]) -> list[str]:
    """The names behind the id arguments of a call, in argument order, without repeats. The
    Program a call works in goes without saying (Sem works in the current one); it is named only
    by the calls that are about the Program itself."""
    own_program = capability.startswith("academics.program.")
    out: list[str] = []
    for field, ids in _id_fields(args):
        if field == "program" and not own_program:
            continue
        found = await _names_of(ctx, capability, field, ids, args)
        out += [found[i] for i in ids if i in found and found[i] not in out]
    return out


def named(payload: Any) -> str | None:
    """A created or read object's own name (`{name}`, or `{term: {name}}`)."""
    if not isinstance(payload, dict):
        return None
    for key in ("code", "name", "title"):
        value = payload.get(key)  # pyright: ignore[reportUnknownMemberType]
        if isinstance(value, str) and value:
            return value
    objects = [v for v in payload.values() if isinstance(v, dict)]  # pyright: ignore[reportUnknownVariableType]
    return named(objects[0]) if len(objects) == 1 else None  # pyright: ignore[reportUnknownArgumentType]


async def describe(ctx: Ctx, capability: str, args: dict[str, Any], payload: Any) -> dict[str, Any]:
    """`target`: what the call was about, by name; `count`: how many items it read; and, for
    imports, the session's counts. Keys with nothing to say are left out."""
    out: dict[str, Any] = {}
    names = await labels(ctx, capability, args)
    own = named(payload)
    if own and own not in names:
        names.append(own)
    if names:
        out["target"] = names
    if isinstance(payload, dict):
        items = payload.get("items")  # pyright: ignore[reportUnknownMemberType]
        if isinstance(items, list):
            out["count"] = len(items)  # pyright: ignore[reportUnknownArgumentType]
        for key in ("changed", "created", "updated", "failed"):
            value = payload.get(key)  # pyright: ignore[reportUnknownMemberType]
            if isinstance(value, int) and not isinstance(value, bool):
                out[key] = value
        summary = payload.get("summary")  # pyright: ignore[reportUnknownMemberType]
        if isinstance(summary, dict) and isinstance(summary.get("accepted"), dict):  # pyright: ignore[reportUnknownMemberType]
            out["accepted"] = summary["accepted"]
            out["issues"] = sum(int(n) for n in (summary.get("issues") or {}).values())  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType, reportUnknownVariableType]
    return out


# --- confirmation cards of writes without their own preview (M12 §3.5) -----------------------

# Writes that change one existing record: the card shows its values before → after.
_CHANGES_ONE = ("update", "move")


def _value(value: Any) -> Any:
    """A stored value as the card shows it, in the form the model sends it."""
    if isinstance(value, time):
        return value.isoformat(timespec="minutes" if not value.second else "seconds")
    if isinstance(value, date | datetime):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, Enum):
        return value.value
    return value


def _same(before: Any, after: Any) -> bool:
    """Whether a sent value is what is stored: the same moment in another offset is no change."""
    if isinstance(before, str) and isinstance(after, str) and "T" in before and "T" in after:
        try:
            return datetime.fromisoformat(before) == datetime.fromisoformat(after)
        except ValueError:
            pass
    return before == after


# Ids of things in the app's catalog, not records: shown as values the UI names (a kind of card).
_CATALOG = {"card_id": "card"}


def _is_id(key: str) -> bool:
    return key not in _CATALOG and (key in ("id", "fields") or key.endswith(("_id", "_ids")))


# Bookkeeping of where a record came from (an importer and its id there), never shown.
_BOOKKEEPING = ("source_kind", "source_ref")


async def _shown(
    ctx: Ctx,
    capability: str,
    value: Any,
    args: dict[str, Any],
    per_row: frozenset[str] = frozenset(),
    named: set[str] | None = None,
) -> Any:
    """An argument's value as people read it: without ids (the card names them in `target`),
    `*_ref` values by name (`course: APS105`) and internal refs left out; None when nothing is
    left (an object that only held ids and its `kind`).

    In a list of records, an id that differs between them (each task's course) is named on its
    own record instead (`course: APS105`); the names shown that way go into `named`."""
    if isinstance(value, dict):
        kept: dict[str, Any] = {}
        for k, v in value.items():  # pyright: ignore[reportUnknownVariableType]
            key = str(k)  # pyright: ignore[reportUnknownArgumentType]
            if key in per_row and isinstance(v, str):
                field = key.removesuffix("_id")
                found = await _name_of(ctx, capability, field, v, args)
                if found:
                    kept[field] = found
                    if named is not None:
                        named.add(found)
                continue
            if _is_id(key) or key in _BOOKKEEPING:
                continue
            if key.endswith("_ref"):
                ref = _ref(v)
                found = await _name_of(ctx, capability, ref[0], ref[1], args) if ref else None
                if found:
                    kept[key.removesuffix("_ref")] = found
                continue
            shown = await _shown(ctx, capability, v, args, named=named)
            if shown is not None:
                kept[key] = shown
        return kept if set(kept) - {"kind"} else None
    if isinstance(value, list):
        records = [v for v in value if isinstance(v, dict)]  # pyright: ignore[reportUnknownVariableType]
        keys = {str(k) for r in records for k in r if str(k).endswith("_id")}  # pyright: ignore[reportUnknownVariableType, reportUnknownArgumentType]
        differ = frozenset(
            k
            for k in keys
            if len({repr(r.get(k)) for r in records}) > 1  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
        )
        items = [await _shown(ctx, capability, v, args, differ, named) for v in value]  # pyright: ignore[reportUnknownVariableType]
        kept_items = [v for v in items if v is not None]
        return kept_items if kept_items or not value else None
    return value


def _resolve(schema: dict[str, Any] | None, root: dict[str, Any]) -> dict[str, Any]:
    """A JSON schema with its `$ref` followed and the `null` of an optional field dropped."""
    if not schema:
        return {}
    if "$ref" in schema:
        return _resolve(root.get("$defs", {}).get(schema["$ref"].split("/")[-1]), root)
    options = [s for s in schema.get("anyOf", []) if s.get("type") != "null"]
    return _resolve(options[0], root) if len(options) == 1 else schema


def _without_defaults(value: Any, schema: dict[str, Any] | None, root: dict[str, Any]) -> Any:
    """A new record without the fields it would have anyway (a class time shown in the
    calendar, a section skipping breaks): what is left is what the call decides."""
    own = _resolve(schema, root)
    if isinstance(value, list):
        return [_without_defaults(v, own.get("items"), root) for v in value]  # pyright: ignore[reportUnknownVariableType]
    if not isinstance(value, dict):
        return value
    props: dict[str, Any] = own.get("properties") or {}
    kept: dict[str, Any] = {}
    for k, v in value.items():  # pyright: ignore[reportUnknownVariableType]
        field = _resolve(props.get(k), root)
        if "default" in field and field["default"] == v:
            continue
        kept[str(k)] = _without_defaults(v, props.get(k), root)  # pyright: ignore[reportUnknownArgumentType]
    return kept


async def _name_of(ctx: Ctx, capability: str, field: str, id_: Any, args: dict[str, Any]) -> Any:
    if not isinstance(id_, str):
        return None
    return (await _names_of(ctx, capability, field, [id_], args)).get(id_)


async def preview(ctx: Ctx, capability: str, args: dict[str, Any]) -> dict[str, Any]:
    """The card of a write without its own preview: each argument as a change, ids by name.

    For an update (or move) of one record, each sent field shows its stored value before → the
    new one; null shows as cleared, and a changed id (`list_id`) as the names before → after.
    A reorder shows the new order by name. `target` names the remaining ids."""
    verb = capability.rsplit(".", 1)[-1]
    try:
        cap = registry.get(capability)
    except AppError:
        cap = None
    record = cap.record if cap else None
    schema = cap.input_model.model_json_schema() if cap else {}
    primary, load = record or (None, None)
    row: Any = None
    if verb in _CHANGES_ONE and primary and load and isinstance(args.get(primary), str):
        row = await ctx.call(load, args[primary])
    changes: list[dict[str, Any]] = []
    named: set[str] = set()  # id arguments shown as changes, so not in `target`
    on_rows: set[str] = set()  # names shown on the records of a list, so not in `target`
    for key, value in args.items():
        if key == primary or key == "fields" or key in _BOOKKEEPING:
            continue
        if key == "scope_type" and "scope_id" in args:
            continue  # the scope's kind only says how `target` names it
        if key in _CATALOG:
            changes.append({"field": _CATALOG[key], "after": value})
            named.add(key)
            continue
        if key.endswith("_ids") and verb == "reorder" and isinstance(value, list):
            field = key.removesuffix("_ids")
            names = [await _name_of(ctx, capability, field, v, args) for v in value]  # pyright: ignore[reportUnknownVariableType]
            changes.append({"field": "order", "after": [n for n in names if n]})
            named.add(key)
            continue
        if _is_id(key):
            if row is None or not hasattr(row, key):
                continue
            field = key.removesuffix("_id")
            before = await _name_of(ctx, capability, field, getattr(row, key), args)
            after = await _name_of(ctx, capability, field, value, args)
            named.add(key)
            if value is not None and after is None:
                continue  # an id that names nothing: the card has nothing to say about it
            if value != getattr(row, key):
                changes.append({"field": field, "before": before, "after": after})
            continue
        if value is None:
            # Clearing a value of a record; elsewhere null only means "not given".
            if row is not None:
                change: dict[str, Any] = {"field": key, "after": None}
                if hasattr(row, key):
                    change["before"] = _value(getattr(row, key))
                changes.append(change)
            continue
        if key.endswith("_ref"):
            # `course:<id>` by name; other refs (`source_ref`) are bookkeeping.
            ref = _ref(value)
            name = await _name_of(ctx, capability, ref[0], ref[1], args) if ref else None
            if name:
                changes.append({"field": key.removesuffix("_ref"), "after": name})
            named.add(key)
            continue
        if row is None:
            value = _without_defaults(value, schema.get("properties", {}).get(key), schema)
        shown = await _shown(ctx, capability, value, args, named=on_rows)
        if shown is None:
            continue
        change = {"field": key, "after": shown}
        if row is not None and hasattr(row, key):
            before = _value(getattr(row, key))
            if not _same(before, shown):
                change["before"] = before
        changes.append(change)
    out: dict[str, Any] = {"changes": changes}
    rest = {k: v for k, v in args.items() if k not in named}
    # The names a list shows on its records are not repeated above them.
    names = [n for n in await labels(ctx, capability, rest) if n not in on_rows]
    if names:
        out["target"] = " · ".join(names)
    return out


def shown_fields(cap: Capability) -> set[str]:
    """The field names a card of this write without its own preview can show, each named by
    `assistant_field_<name>` in the web app: its arguments without ids and bookkeeping, catalog
    ids by what they are (`card`), refs and per-record ids by their kind (`course`), and a day
    with its time (`due_date`, `due_time`) also as the moment (`due_at`) the UI reads them as."""
    root = cap.input_model.model_json_schema()
    found: set[str] = set()

    def walk(schema: dict[str, Any] | None, nested: bool, seen: frozenset[str]) -> None:
        if schema and "$ref" in schema:
            name = schema["$ref"].split("/")[-1]
            if name in seen:
                return
            seen = seen | {name}
        own = _resolve(schema, root)
        for option in own.get("anyOf", []):
            walk(option, nested, seen)
        if isinstance(own.get("items"), dict):
            walk(own["items"], nested, seen)
        props: dict[str, Any] = own.get("properties") or {}
        for key, inner in props.items():
            if key in _BOOKKEEPING or not offered(inner, "agent"):
                continue  # an app-only argument is not offered to the assistant
            if key in _CATALOG:
                found.add(_CATALOG[key])
            elif key.endswith("_ref") or (nested and key.endswith("_id")):
                found.add(key.removesuffix("_ref").removesuffix("_id"))
            elif not _is_id(key):
                found.add(key)
                if key.endswith("_date") and f"{key.removesuffix('_date')}_time" in props:
                    found.add(f"{key.removesuffix('_date')}_at")
            walk(inner, True, seen)

    walk(root, False, frozenset())
    return found


async def _target(ctx: Ctx, cap: Capability, args: dict[str, Any]) -> dict[str, Any]:
    """What the card is about, by name: the ids in the arguments are never shown."""
    try:
        names = await labels(ctx, cap.name, args)
    except Exception:
        log.exception("agent_display_failed", capability=cap.name)
        names = []
    return {"target": " · ".join(names)} if names else {}


def _plain(value: Any) -> Any:
    """An argument without ids, refs and bookkeeping, needing no lookup."""
    if isinstance(value, dict):
        return {
            str(k): _plain(v)  # pyright: ignore[reportUnknownArgumentType]
            for k, v in value.items()  # pyright: ignore[reportUnknownVariableType]
            if not (_is_id(str(k)) or str(k) in _BOOKKEEPING or str(k).endswith("_ref"))  # pyright: ignore[reportUnknownArgumentType]
        }
    if isinstance(value, list):
        return [_plain(v) for v in value]  # pyright: ignore[reportUnknownVariableType]
    return value


async def _generic_preview(ctx: Ctx, cap: Capability, args: dict[str, Any]) -> dict[str, Any]:
    """Each argument as a change, before → after for an update, ids by name.
    A failure here leaves the card with the arguments as sent (without ids): an empty list
    would read as "nothing changes"."""
    try:
        return await preview(ctx, cap.name, args)
    except Exception:
        log.exception("agent_display_failed", capability=cap.name)
        changes = [
            {"field": _CATALOG.get(key, key), "after": value}
            for key, value in _plain(args).items()
            if value is not None
        ]
        return {"changes": changes, **await _target(ctx, cap, args)}


async def make_preview(ctx: Ctx, cap: Capability, args: dict[str, Any]) -> dict[str, Any]:
    """The capability's own `preview` (changes with before → after, a link), else the
    arguments as a list. Raises `common.validation` for arguments the model got wrong, and the
    capability's own `check` errors, before the card is shown."""
    inp = await registry.validate(ctx, cap, args, "agent")
    out: dict[str, Any] = {"changes": []}
    if cap.preview is not None:
        own = await ctx.call(cap.preview, inp)
        if isinstance(own, BaseModel):
            out = own.model_dump(mode="json")
        elif isinstance(own, dict):
            out = dict(own)  # pyright: ignore[reportUnknownArgumentType]
    else:
        out = await _generic_preview(ctx, cap, args)
    if cap.conflicts is not None:
        # Where it meets what the user has: each one a choice on the card (M12 §3.5).
        out["conflicts"] = [asdict(c) for c in await ctx.call(cap.conflicts, inp)]
    if cap.preview is not None and not out.get("target"):
        # A capability's own preview may leave the names to the arguments; the generic one
        # decides its own (`preview`).
        out |= await _target(ctx, cap, args)
    return out
