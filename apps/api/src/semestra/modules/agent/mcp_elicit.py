"""What an MCP client asks the user before a tool runs (M12 §5 "forms"), with the client's
forms: MCP elicitation, over the 2026-07-28 protocol's multi-round requests, so `/mcp` stays
stateless.

Two forms, in this order, each only when needed:

- **pick**: a required `<x>_id` the call left out that the user can pick from
  (`core.labels.choices`: a Program, term or course). The model leaves it out when it does not
  know which one is meant, or several match.
- **confirm**: what the call changes (the same preview as Sem's confirmation card) before it
  deletes, applies what the capability declares needs a yes (`Capability.confirm`: always, or
  a batch naming more than one record) or meets data the user has
  (`Capability.conflicts`: each one is a choice on the form, keep what is there or not).

A client that cannot show forms (an older protocol, or no form elicitation) gets neither: its
tools look and run as before, and the rules ask the model to confirm in the chat. Between rounds
the answers so far travel in the request's sealed `requestState` (`mcp_server.make_server`).
"""

import contextlib
import json
from dataclasses import dataclass, field
from datetime import datetime
from functools import cache
from pathlib import Path
from string import Template
from typing import Any

import mcp_types as types
from mcp.server.context import ServerRequestContext
from mcp_types.version import is_version_at_least

from semestra.core.capability import Capability, Conflict, registry
from semestra.core.context import DEFAULT_LOCALE, SUPPORTED_LOCALES, Ctx
from semestra.core.errors import AppError
from semestra.core.labels import choices_for
from semestra.modules.agent import display, shown
from semestra.modules.agent.shown import shape

PROTOCOL = "2026-07-28"  # the first revision that carries forms inside a tool call's result
PICK = "pick"
CONFIRM = "confirm"
DECLINED = (
    "The user declined in Semestra's form; nothing was changed. Do not call it again unless they "
    "ask."
)
CANCELLED = (
    "The user closed Semestra's form without answering; nothing was changed. That is not a no: "
    "ask them in the chat whether to go on before calling it again."
)

PICK_NOTE = (
    "Leave it out when the user has not said which one, or several match: Semestra asks the user "
    "to pick."
)
CONFIRM_NOTE = (
    "Before this runs, Semestra shows the user what it changes and asks them to confirm (for a "
    "batch, when it changes more than one record): call it without asking in the chat first."
)

_TEXTS = Path(__file__).resolve().parent / "mcp_texts"


def can_ask(ctx: ServerRequestContext[Any, Any]) -> bool:
    """Whether this client shows forms inside a tool call: the 2026-07-28 protocol and form
    elicitation (a bare `elicitation: {}` predates modes and means forms)."""
    if not is_version_at_least(ctx.protocol_version, PROTOCOL):
        return False
    found = ctx.session.client_capabilities
    wanted = found.elicitation if found is not None else None
    return wanted is not None and (wanted.form is not None or wanted.url is None)


def pickable(cap: Capability) -> list[str]:
    """The required id arguments of `cap` the user can pick when the call leaves them out."""
    fields = cap.input_model.model_fields
    return [
        name
        for name, info in fields.items()
        if info.is_required() and name.endswith("_id") and choices_for(name[:-3]) is not None
    ]


def may_confirm(cap: Capability) -> bool:
    return cap.effect == "destructive" or bool(cap.confirm) or cap.conflicts is not None


def tool_for_forms(tool: types.Tool, cap: Capability) -> types.Tool:
    """The tool as a client that shows forms gets it: a write's pickable ids are optional, and
    the description says when the user is asked. Reads are left as they are (nothing runs them
    through a form)."""
    if cap.effect == "read":
        return tool
    schema = dict(tool.input_schema)
    props: dict[str, Any] = dict(schema.get("properties", {}))
    picks = [name for name in pickable(cap) if name in props]
    for name in picks:
        text = str(props[name].get("description", "")).rstrip(".")
        props[name] = {**props[name], "description": f"{text}. {PICK_NOTE}".lstrip(". ")}
    required = [r for r in schema.get("required", []) if r not in picks]
    schema = {**schema, "properties": props, "required": required}
    if not required:
        schema.pop("required")
    description = tool.description or ""
    if may_confirm(cap):
        description = f"{description}\n\n{CONFIRM_NOTE}"
    return tool.model_copy(update={"input_schema": schema, "description": description})


# --- one round --------------------------------------------------------------------------------


@dataclass
class Ask:
    """Ask the user, then the client calls again with the answer."""

    result: types.InputRequiredResult


@dataclass
class Go:
    """Run the call with these arguments; `keep`: the user's choice for each conflict."""

    args: dict[str, Any]
    keep: dict[str, bool] = field(default_factory=lambda: {})


@dataclass
class Declined:
    """The form came back without a yes: `cancelled` when it was closed, not answered."""

    cancelled: bool = False


def _state(raw: str | None) -> dict[str, Any]:
    """The answers so far. The SDK has already checked the seal: this is what we sent."""
    if not raw:
        return {}
    try:
        found = json.loads(raw)
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}  # pyright: ignore[reportUnknownVariableType]


def _answer(
    answers: types.InputResponses, key: str, state: dict[str, Any]
) -> types.ElicitResult | None:
    """The answer to the form we asked last round, if this is it."""
    found = answers.get(key)
    return found if state.get("asked") == key and isinstance(found, types.ElicitResult) else None


async def step(
    ctx: Ctx,
    cap: Capability,
    args: dict[str, Any],
    answers: types.InputResponses,
    request_state: str | None,
) -> Ask | Go | Declined:
    """What to do with this round of a call: ask (pick or confirm), give up, or run it."""
    state = _state(request_state)
    picked: dict[str, str] = {
        k: v for k, v in state.get("picked", {}).items() if isinstance(v, str)
    }
    answer = _answer(answers, PICK, state)
    if answer is not None:
        if answer.action != "accept":
            return Declined(cancelled=answer.action == "cancel")
        for name in state.get("fields", []):
            value = (answer.content or {}).get(name)
            if isinstance(value, str):
                picked[name] = value
    call = await registry.with_context_args(ctx, cap, {**args, **picked})
    form = await _pick_form(ctx, cap, call)
    if form is not None:
        fields = list(form.requested_schema["properties"])
        return _ask(PICK, form, {"picked": picked, "asked": PICK, "fields": fields})
    try:
        inp = await registry.validate(ctx, cap, call, "mcp")
        conflicts = await ctx.call(cap.conflicts, inp) if cap.conflicts is not None else []
    except AppError:
        return Go(call)  # the call itself reports what is wrong
    if not conflicts and not _needs_confirm(cap, call):
        return Go(call)
    answer = _answer(answers, CONFIRM, state)
    if answer is not None:
        if answer.action != "accept":
            return Declined(cancelled=answer.action == "cancel")
        content = answer.content or {}
        keep = {c.key: _kept(c, content.get(c.key)) for c in conflicts}
        return Go(call, {k: v for k, v in keep.items() if v is not None})
    form = await _confirm_form(ctx, cap, call, conflicts)
    return _ask(CONFIRM, form, {"picked": picked, "asked": CONFIRM})


def _ask(key: str, form: types.ElicitRequestFormParams, state: dict[str, Any]) -> Ask:
    return Ask(
        types.InputRequiredResult(
            input_requests={key: types.ElicitRequest(params=form)},
            request_state=json.dumps(state, separators=(",", ":")),
        )
    )


def _needs_confirm(cap: Capability, args: dict[str, Any]) -> bool:
    """Deleting anything; whatever the capability says always needs a yes; a batch whose
    listed records come to more than one."""
    if cap.effect == "destructive" or cap.confirm is True:
        return True
    if not cap.confirm:
        return False
    named = 0
    for name in cap.confirm:
        value = args.get(name)
        named += len(value) if isinstance(value, list) else 0  # pyright: ignore[reportUnknownArgumentType]
    return named > 1


# --- forms ------------------------------------------------------------------------------------


@cache
def catalog(locale: str) -> dict[str, str]:
    if locale not in SUPPORTED_LOCALES:
        locale = DEFAULT_LOCALE
    return json.loads((_TEXTS / f"{locale}.json").read_text(encoding="utf-8"))


@cache
def _labels() -> dict[str, dict[str, str]]:
    """Capability titles, field names and values, copied from the web app's messages
    (`pnpm --filter @semestra/web i18n:groups` writes the file)."""
    return json.loads((_TEXTS / "labels.json").read_text(encoding="utf-8"))


def word(locale: str, key: str, **params: object) -> str:
    return Template(catalog(locale)[key]).safe_substitute(params)


def _label(locale: str, key: str, params: dict[str, object] | None = None) -> str | None:
    """A message of the web app, its `{name}` placeholders filled from `params`."""
    found = _labels().get(locale if locale in SUPPORTED_LOCALES else DEFAULT_LOCALE, {})
    text = found.get(key)
    if text is None:
        return None
    for name, value in (params or {}).items():
        text = text.replace(f"{{{name}}}", str(value))
    return text


def action(locale: str, cap: Capability) -> str:
    key = f"capability_{cap.name.replace('.', '_').replace('-', '_')}_title"
    return _label(locale, key) or cap.summary.rstrip(".")


def field_name(locale: str, name: str) -> str:
    return _label(locale, f"assistant_field_{name}") or name.replace("_", " ")


def usage_text(locale: str, kind: str, count: int) -> str:
    """What leaving a term deletes ("3 class times"), in the app's words."""
    key = f"term_usage_{kind.replace('.', '_')}"
    text = _label(locale, f"{key}_one" if count == 1 else key)
    return text.replace("{count}", str(count)) if text else f"{kind}: {count}"


def _moment(value: str) -> str:
    try:
        return datetime.fromisoformat(value).strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return value


def _range(start: str, end: str | None) -> str:
    return f"{start}\N{EN DASH}{end}" if end else start


def _part(locale: str, part: dict[str, Any]) -> str:
    label = part.get("label")
    name = field_name(locale, label) if isinstance(label, str) else None
    value = token_text(locale, part["v"]) if isinstance(part.get("v"), dict) else None
    return " ".join(p for p in (name, value) if p)


def _record(locale: str, tok: dict[str, Any]) -> str:
    parts = [tok.get("name") or "", *(_part(locale, p) for p in tok.get("parts", []))]
    text = " · ".join(p for p in parts if p)
    for inner in tok.get("lists", []):
        rows = "; ".join(_record(locale, r) for r in inner["records"])
        text = f"{text} ({field_name(locale, inner['field'])}: {rows})"
    return text


def _text(locale: str, key: str, params: dict[str, object] | None = None) -> str:
    return _label(locale, key, params) or key


def _repeat(locale: str, tok: dict[str, Any]) -> str:
    """A repeat as `shown` words it ("Every 2 weeks on Mon, Wed, until 2026-12-31")."""
    text = _text(locale, tok["key"], {"count": tok.get("count")})
    if tok.get("on"):
        days = word(locale, "list").join(word(locale, f"weekday_{d}") for d in tok["weekdays"])
        text = _text(locale, tok["on"], {"repeat": text, "weekdays": days})
    if tok.get("until"):
        text = _text(locale, "tasks_repeat_until", {"repeat": text, "date": tok["until"]})
    return text


def token_text(locale: str, tok: dict[str, Any]) -> str:
    """A value as `shown` gives it (the same tokens Sem's card words), in plain text."""
    kind = tok.get("k")
    if kind == "text":
        return str(tok["v"])
    if kind == "word":
        return _label(locale, tok["key"]) or str(tok.get("v") or tok["key"])
    if kind == "none":
        return "\N{EM DASH}"
    if kind in ("date", "time", "color"):
        return str(tok["v"])
    if kind == "moment":
        return _moment(tok["v"])
    if kind == "day_time":
        return f"{tok['date']} {tok['time']}"
    if kind == "dates":
        return _range(tok["from"], tok.get("to"))
    if kind == "moments":
        return _range(_moment(tok["from"]), _moment(tok["to"]) if tok.get("to") else None)
    if kind == "weekday":
        return word(locale, f"weekday_{tok['v']}")
    if kind == "weekly":
        day = word(locale, f"weekday_{tok['weekday']}") if tok.get("weekday") else None
        times = _range(tok["from"], tok.get("to")) if tok.get("from") else None
        return " ".join(p for p in (day, times) if p)
    if kind == "weeks":
        if tok.get("to") is not None and tok["to"] != tok["from"]:
            return _text(locale, "assistant_value_weeks", {"from": tok["from"], "to": tok["to"]})
        return _text(locale, "assistant_value_from_week", {"week": tok["from"]})
    if kind == "repeat":
        return _repeat(locale, tok)
    if kind == "error":
        return str(tok["code"])
    if kind == "usage":
        return word(locale, "list").join(
            usage_text(locale, str(i["kind"]), int(i["count"])) for i in tok["items"]
        )
    if kind == "list":
        text = word(locale, "list").join(token_text(locale, t) for t in tok["items"])
        if not tok.get("more"):
            return text
        return _text(locale, "assistant_value_more", {"items": text, "more": tok["more"]})
    if kind == "record":
        return _record(locale, tok)
    if kind == "records":
        return "".join(f"\n  - {_record(locale, r)}" for r in tok["records"])
    return ""


async def _pick_form(
    ctx: Ctx, cap: Capability, call: dict[str, Any]
) -> types.ElicitRequestFormParams | None:
    props: dict[str, Any] = {}
    for name in pickable(cap):
        if call.get(name) is not None:
            continue
        source = choices_for(name[:-3])
        options = await ctx.call(source, call) if source is not None else []
        if not options:
            continue  # nothing to pick: the call reports the missing argument
        props[name] = {
            "type": "string",
            "title": field_name(ctx.locale, name[:-3]),
            "oneOf": [{"const": id_, "title": label} for id_, label in options],
        }
    if not props:
        return None
    return types.ElicitRequestFormParams(
        message=word(ctx.locale, "pick", action=action(ctx.locale, cap)),
        requested_schema={"type": "object", "properties": props, "required": list(props)},
    )


async def _confirm_form(
    ctx: Ctx, cap: Capability, call: dict[str, Any], conflicts: list[Conflict]
) -> types.ElicitRequestFormParams:
    locale = ctx.locale
    preview: dict[str, Any] = {}
    with contextlib.suppress(AppError):  # without it, the form still says what the call is
        preview = shown.present(await display.make_preview(ctx, cap, call)) or {}
    title = action(locale, cap)
    target = preview.get("target")
    lines = [word(locale, "head", action=title, target=target) if target else title]
    for change in preview.get("changes") or []:
        if not isinstance(change, dict) or not isinstance(change.get("shown"), dict):
            continue
        name = change.get("label") or field_name(locale, change["field"])
        after = token_text(locale, change["shown"]["after"]) if "after" in change else ""
        if "before" in change:
            before = token_text(locale, change["shown"]["before"])
            lines.append(f"· {word(locale, 'change', field=name, before=before, after=after)}")
        else:
            lines.append(f"· {word(locale, 'change_new', field=name, after=after)}")
    lines += ["", word(locale, "conflicts" if conflicts else "confirm")]
    props = {c.key: _conflict_prop(locale, c) for c in conflicts}
    schema: dict[str, Any] = {"type": "object", "properties": props}
    if props:
        schema["required"] = list(props)
    return types.ElicitRequestFormParams(
        message="\n".join(lines),
        requested_schema=schema,
    )


_KEEP = {"overwrite": ("keep", "replace"), "duplicate": ("skip", "add")}


def _conflict_prop(locale: str, conflict: Conflict) -> dict[str, Any]:
    keep, other = _KEEP[conflict.kind]
    if conflict.kind == "overwrite":
        field = conflict.field
        title = f"{conflict.subject} · {field_name(locale, conflict.field or '')}"
        options = [
            {
                "const": keep,
                "title": word(
                    locale, "keep", value=token_text(locale, shape(conflict.before, field))
                ),
            },
            {
                "const": other,
                "title": word(
                    locale, "replace", value=token_text(locale, shape(conflict.after, field))
                ),
            },
        ]
    else:
        title = conflict.subject
        options = [
            {"const": keep, "title": word(locale, "skip")},
            {"const": other, "title": word(locale, "add")},
        ]
    return {
        "type": "string",
        "title": title,
        "oneOf": options,
        "default": keep if conflict.keep else other,
    }


def _kept(conflict: Conflict, value: Any) -> bool | None:
    """The user's choice on a conflict: keep what is there; None when not answered."""
    keep, other = _KEEP[conflict.kind]
    if value == keep:
        return True
    if value == other:
        return False
    return None


def declined_payload(declined: Declined) -> dict[str, Any]:
    if declined.cancelled:
        return {"cancelled": True, "message": CANCELLED}
    return {"rejected": True, "message": DECLINED}
