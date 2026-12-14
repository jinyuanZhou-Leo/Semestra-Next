"""How a write's values read on its confirmation (M12 §3.5): the one place that decides it, for
Sem's card and the MCP form alike (`mcp_elicit`), so the two read the same.

A preview keeps the values the way the call sends them (they are stored with the proposal and
the step). On the way out (`present`), each change and conflict gets `shown`: the same values as
tokens that say what they are, and how values read together: a weekday with its times is one
weekly time, a day with its time one moment, a record its name and then its details, a fixed
value of a field (a priority, an import decision) the message that words it. Both sides only
word the tokens in the user's language; neither decides what a value is.

Tokens (`k`):

- `text` (`v`): the user's own text, or a number, as is.
- `word` (`key`, `v`): a message of the web app, the one its own pages use for that value
  (`tasks_priority_high`, `schedule_recurrence_weekly`, `assistant_value_yes`, ...); `v`, when
  there is one, is the value it words, shown as is where no message words it.
- `none`: no value.
- `date`, `time`, `moment` (`v`): a calendar day, a clock time, an instant (ISO).
- `day_time` (`date`, `time`): a day and its local time, read as one moment.
- `dates`, `moments` (`from`, `to`): a range; `to` is null when it is a single one.
- `weekday` (`v`: 1 to 7, Monday first); `weekly` (`weekday`, `from`, `to`): a weekly time
  ("Tue 17:00 to 18:00").
- `weeks` (`from`, `to`): term weeks.
- `color` (`v`): a palette slot (`subject-3`) or `#rrggbb`.
- `repeat` (`key`, `count`, `on`, `weekdays`, `until`): a task's repeat rule as the tasks page
  words it: `key` its frequency (`tasks_repeat_weekly`, or `tasks_repeat_every_weeks` with
  `count`), `on` the message that adds its weekdays (1 to 7) to it, `until` its last day.
- `error` (`code`): an error or issue code.
- `usage` (`items`: `[{kind, count}]`): what leaving a term deletes.
- `list` (`items`, `more`): values; `more` when the preview lists only the first ones.
- `record` (`name`, `parts`, `lists`): a record by name, then its details (`{label, v}`:
  `label` a field name to word, `v` a token; either may be missing), then its own lists of
  records (`{field, records}`).
- `records` (`records`, `count`): new records, a row each.

The tokens are typed (`Shown`) and published in the OpenAPI schema (`ShownValue`): the web app
words exactly the kinds this module produces, and `mcp_elicit.token_text` is tested on each.
"""

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel

from semestra.core.openapi_models import publish_schema

# Fields with fixed values: the prefix of the web app's messages that word them, the ones its
# own pages use (`mcp_texts/labels.json` is the backend's copy; `WORD_PREFIXES` in the web
# app's `scripts/message-groups.mjs` exports them, a test checks the two agree).
_WORDS = {
    "decision": "assistant_value_decision_",  # an import item's decision
    "exception": "schedule_exception_",  # a class cancelled or moved
    "priority": "tasks_priority_mark_",  # `!` low, `!!` medium, `!!!` high, as on the to-do page
    "recurrence": "schedule_recurrence_",
    "type": "imports_type_",  # an import item's type
}
# Values worded by a message of their own: no priority has no marks.
_OWN = {"priority": {"none": "tasks_priority_none_short"}}
# What an empty value means for a field: a task without a list is unsorted, a file without a
# folder at the course's root, a class without a change as scheduled.
_EMPTY = {
    "list": "tasks_view_inbox",
    "folder": "assistant_value_root_folder",
    "exception": "assistant_value_as_scheduled",
}
# A repeat as the tasks page words it (`repeatWording` in `tasks/repeat.ts`): its presets by
# name, else every `interval` units, then its weekdays. Both are tested against the same cases
# (`tasks/repeat-wording.cases.json`).
_WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
_WORKDAYS = {"mo", "tu", "we", "th", "fr"}
_EVERY = {
    "daily": "tasks_repeat_every_days",
    "weekly": "tasks_repeat_every_weeks",
    "monthly": "tasks_repeat_every_months",
    "yearly": "tasks_repeat_every_years",
}

# Why a value is what it is when the user did not ask for it (a change's `reason`): the message
# that words the value with its reason.
_REASONS = {
    # A new routine made off as the account is at its limit of routines on.
    "routine_limit": "assistant_value_off_at_limit",
}

_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_MOMENT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")
_CLOCK = re.compile(r"^(\d{2}):(\d{2})(:\d{2})?$")
_CODE = re.compile(r"^[a-z]+(\.[a-z_]+)+$")

# Fields read together as one value (a weekly time, a range, term weeks).
_SHAPED = {
    "weekday",
    "start_time",
    "end_time",
    "start_date",
    "end_date",
    "first_date",
    "last_date",
    "start_week",
    "end_week",
    "start_at",
    "end_at",
}
# Fields whose value says what it is: shown without their name.
_SELF_EVIDENT = {"location", "recurrence", "color", "repeat", "weeks"}


def _is_name(key: str) -> bool:
    """The fields that name a record (its title, name or code)."""
    return key in ("name", "title", "code") or key.endswith("_code")


def _is_record(value: Any) -> bool:
    return isinstance(value, dict)


def _is_record_list(value: Any) -> bool:
    return isinstance(value, list) and bool(value) and all(_is_record(v) for v in value)  # pyright: ignore[reportUnknownVariableType, reportUnknownArgumentType]


def _word(field: str, value: str) -> dict[str, Any]:
    key = _OWN.get(field, {}).get(value) or f"{_WORDS[field]}{value}"
    return {"k": "word", "key": key, "v": value}


def _repeat(rule: dict[str, Any]) -> dict[str, Any]:
    frequency: str = rule["frequency"]
    interval = rule.get("interval") or 1
    days = [d for d in _WEEKDAYS if d in (rule.get("weekdays") or [])]
    until = rule.get("until")
    out: dict[str, Any] = {"k": "repeat", "count": None, "on": None, "weekdays": [], "until": until}
    if frequency == "weekly" and interval == 1 and set(days) == _WORKDAYS:
        return out | {"key": "tasks_repeat_weekdays"}
    if not days and frequency == "weekly" and interval == 2:
        return out | {"key": "tasks_repeat_biweekly"}
    if interval == 1:
        out["key"] = f"tasks_repeat_{frequency}"
    else:
        out |= {"key": _EVERY[frequency], "count": interval}
    if days:
        weekly = frequency == "weekly" and interval == 1
        out |= {
            "on": "tasks_repeat_weekly_on" if weekly else "tasks_repeat_on",
            "weekdays": [_WEEKDAYS.index(d) + 1 for d in days],
        }
    return out


def _string(value: str, field: str | None) -> dict[str, Any]:
    if field in _WORDS:
        return _word(field, value)
    if field == "color" and value.startswith("subject-"):
        return {"k": "color", "v": value}
    if _DAY.match(value):
        return {"k": "date", "v": value}
    if _CLOCK.match(value):
        return {"k": "time", "v": value[:5]}
    if _MOMENT.match(value):
        return {"k": "moment", "v": value}
    if _CODE.match(value):
        return {"k": "error", "code": value}
    return {"k": "text", "v": value}


def _record_name(record: dict[str, Any]) -> str:
    """Its name fields, without one another already contains ("LEC" in "LEC0101")."""
    names: list[str] = []
    for key, value in record.items():
        if _is_name(key) and isinstance(value, str) and value.strip() and value not in names:
            names.append(value)
    return " · ".join(n for n in names if not any(o != n and n in o for o in names))


def _parts(record: dict[str, Any]) -> list[dict[str, Any]]:
    """What a record says besides its name: its times first, then its other fields."""
    parts: list[dict[str, Any]] = []
    weekday, start, end = record.get("weekday"), record.get("start_time"), record.get("end_time")
    if isinstance(weekday, int) or isinstance(start, str):
        parts.append(
            {
                "v": {
                    "k": "weekly",
                    "weekday": weekday if isinstance(weekday, int) else None,
                    "from": start[:5] if isinstance(start, str) else None,
                    "to": end[:5] if isinstance(start, str) and isinstance(end, str) else None,
                }
            }
        )
    start_at, end_at = record.get("start_at"), record.get("end_at")
    if isinstance(start_at, str) and _MOMENT.match(start_at):
        to = end_at if isinstance(end_at, str) and _MOMENT.match(end_at) else None
        parts.append({"v": {"k": "moments", "from": start_at, "to": to}})
    first = record.get("start_date", record.get("first_date"))
    last = record.get("end_date", record.get("last_date"))
    if isinstance(first, str) and _DAY.match(first):
        to = last if isinstance(last, str) and _DAY.match(last) and last != first else None
        parts.append({"v": {"k": "dates", "from": first, "to": to}})
    from_week, to_week = record.get("start_week"), record.get("end_week")
    if isinstance(from_week, int):
        parts.append({"v": {"k": "weeks", "from": from_week, "to": to_week}})
    # A day and its time ("due_date" and "due_time"): one moment, under the moment's name.
    paired = {
        f"{key.removesuffix('_date')}_time"
        for key, value in record.items()
        if key.endswith("_date")
        and isinstance(value, str)
        and isinstance(record.get(f"{key.removesuffix('_date')}_time"), str)
    }
    for key, value in record.items():
        if key in paired:
            continue
        stem = key.removesuffix("_date")
        if key.endswith("_date") and f"{stem}_time" in paired:
            time = record[f"{stem}_time"]
            parts.append(
                {"label": f"{stem}_at", "v": {"k": "day_time", "date": value, "time": time[:5]}}
            )
            continue
        if _is_name(key) or key in _SHAPED or _is_record_list(value):
            continue
        if value is None or value == "" or value == []:
            continue
        if isinstance(value, bool):
            # Yes reads as the field's name alone ("All day"); no as the name and "No".
            parts.append({"label": key} if value else {"label": key, "v": shape(False)})
        elif key in _SELF_EVIDENT:
            parts.append({"v": shape(value, key)})
        else:
            parts.append({"label": key, "v": shape(value, key)})
    return parts


def _record(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "k": "record",
        "name": _record_name(record),
        "parts": _parts(record),
        "lists": [
            {"field": key, "records": [_record(r) for r in value]}
            for key, value in record.items()
            if _is_record_list(value)
        ],
    }


def shape(value: Any, field: str | None = None) -> dict[str, Any]:
    """A value as tokens (see the module); `field` is the name of the field it is in."""
    if value is None or value == "" or value == []:
        return {"k": "none"}
    if isinstance(value, bool):
        return {"k": "word", "key": "assistant_value_yes" if value else "assistant_value_no"}
    if isinstance(value, int | float):
        if field == "weekday" and isinstance(value, int) and 1 <= value <= 7:
            return {"k": "weekday", "v": value}
        number = int(value) if isinstance(value, float) and value.is_integer() else value
        return {"k": "text", "v": str(number)}
    if isinstance(value, str):
        return _string(value, field)
    if isinstance(value, list):
        return {"k": "list", "items": [shape(v, field) for v in value]}  # pyright: ignore[reportUnknownVariableType]
    if isinstance(value, dict):
        if isinstance(value.get("palette"), int):
            return {"k": "color", "v": f"subject-{value['palette']}"}
        if isinstance(value.get("hex"), str):
            return {"k": "color", "v": value["hex"]}
        if field == "repeat" and value.get("frequency") in _EVERY:
            return _repeat(value)  # pyright: ignore[reportUnknownArgumentType]
        if set(value) == {"kind", "count"}:  # pyright: ignore[reportUnknownArgumentType]
            return {"k": "usage", "items": [value]}
        return _record(value)  # pyright: ignore[reportUnknownArgumentType]
    return {"k": "text", "v": str(value)}


def _side(change: dict[str, Any], side: str) -> dict[str, Any]:
    field = change.get("field")
    value = change.get(side)
    reason = change.get("reason")
    if side == "after" and isinstance(reason, str) and reason in _REASONS:
        return {"k": "word", "key": _REASONS[reason]}
    if value is None or value == "" or value == []:
        if isinstance(field, str) and field in _EMPTY:
            return {"k": "word", "key": _EMPTY[field]}
        return {"k": "word", "key": "assistant_value_cleared"} if side == "after" else {"k": "none"}
    if field == "term_usage" and isinstance(value, list):
        return {"k": "usage", "items": value}
    if side == "after" and "before" not in change and _is_record_list(value):
        records = [_record(r) for r in value]  # pyright: ignore[reportUnknownVariableType]
        count = change.get("count")
        return {
            "k": "records",
            "records": records,
            "count": count if isinstance(count, int) else len(records),
        }
    found = shape(value, field if isinstance(field, str) else None)
    count = change.get("count")
    if found["k"] == "list" and isinstance(count, int) and count > len(found["items"]):
        found["more"] = count - len(found["items"])
    return found


def _change(change: Any) -> Any:
    if not isinstance(change, dict) or not isinstance(change.get("field"), str):
        return change
    shown = {side: _side(change, side) for side in ("before", "after") if side in change}  # pyright: ignore[reportUnknownArgumentType]
    return {**change, "shown": shown}


def _conflict(conflict: Any) -> Any:
    if not isinstance(conflict, dict):
        return conflict
    field = conflict.get("field")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
    name = field if isinstance(field, str) else None
    shown = {side: shape(conflict.get(side), name) for side in ("before", "after")}  # pyright: ignore[reportUnknownMemberType]
    return {**conflict, "shown": shown}


def present(preview: dict[str, Any] | None) -> dict[str, Any] | None:
    """A stored preview (or a step's display) as the chat and the MCP form read it: each change
    and conflict with its values as tokens (`shown`)."""
    if not preview:
        return preview
    out = dict(preview)
    if isinstance(out.get("changes"), list):
        out["changes"] = [_change(c) for c in out["changes"]]
    if isinstance(out.get("conflicts"), list):
        out["conflicts"] = [_conflict(c) for c in out["conflicts"]]
    return out


def edit_schema(model: type[BaseModel]) -> dict[str, Any]:
    """A write's input schema for the card's edit form: each field with fixed values gets its
    choices (`x-options`: `v` and `shown`), worded like the card words them."""
    schema = model.model_json_schema()
    for name, prop in schema.get("properties", {}).items():
        values = _enum(prop, schema)
        if not values:
            continue
        prop["x-options"] = [
            {
                "v": value,
                "shown": _word(name, value) if name in _WORDS else {"k": "text", "v": value},
            }
            for value in values
        ]
    return schema


def _enum(prop: dict[str, Any], root: dict[str, Any]) -> list[str]:
    if "$ref" in prop:
        return _enum(root.get("$defs", {}).get(prop["$ref"].rsplit("/", 1)[-1], {}), root)
    for option in prop.get("anyOf", []):
        if found := _enum(option, root):
            return found
    return [v for v in prop.get("enum", []) if isinstance(v, str)]


# --- the tokens' types, published for the web app --------------------------------------------


class _Token(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class ShownText(_Token):
    k: Literal["text"]
    v: str


class ShownWord(_Token):
    k: Literal["word"]
    key: str
    v: str | None = None


class ShownNone(_Token):
    k: Literal["none"]


class ShownPoint(_Token):
    k: Literal["date", "time", "moment", "color"]
    v: str


class ShownDayTime(_Token):
    k: Literal["day_time"]
    date: str
    time: str


class ShownRange(_Token):
    k: Literal["dates", "moments"]
    from_: str = Field(alias="from")
    to: str | None


class ShownWeekday(_Token):
    k: Literal["weekday"]
    v: int


class ShownWeekly(_Token):
    k: Literal["weekly"]
    weekday: int | None
    from_: str | None = Field(alias="from")
    to: str | None


class ShownWeeks(_Token):
    k: Literal["weeks"]
    from_: int = Field(alias="from")
    to: int | None


class ShownRepeat(_Token):
    k: Literal["repeat"]
    key: str
    count: int | None
    on: str | None
    weekdays: list[int]
    until: str | None


class ShownError(_Token):
    k: Literal["error"]
    code: str


class ShownUsageItem(_Token):
    kind: str
    count: int


class ShownUsage(_Token):
    k: Literal["usage"]
    items: list[ShownUsageItem]


class ShownList(_Token):
    k: Literal["list"]
    items: list[Shown]
    more: int | None = None


class ShownPart(_Token):
    label: str | None = None
    v: Shown | None = None


class ShownRecordList(_Token):
    field: str
    records: list[ShownRecord]


class ShownRecord(_Token):
    k: Literal["record"]
    name: str
    parts: list[ShownPart]
    lists: list[ShownRecordList]


class ShownRecords(_Token):
    k: Literal["records"]
    records: list[ShownRecord]
    count: int


Shown = Annotated[
    ShownText
    | ShownWord
    | ShownNone
    | ShownPoint
    | ShownDayTime
    | ShownRange
    | ShownWeekday
    | ShownWeekly
    | ShownWeeks
    | ShownRepeat
    | ShownError
    | ShownUsage
    | ShownList
    | ShownRecord
    | ShownRecords,
    Field(discriminator="k"),
]


class ShownValue(RootModel[Shown]):
    """A value of a write's confirmation, as `present` gives it."""


for _model in (ShownList, ShownPart, ShownRecordList, ShownRecord, ShownRecords, ShownValue):
    _model.model_rebuild()
publish_schema("ShownValue", ShownValue)
