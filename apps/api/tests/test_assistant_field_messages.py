"""Every argument a confirmation card can show has a name in both languages (M12 §3.5).

Writes without their own preview show their arguments as they are (`agent/display.preview`);
the card names each one from `assistant_field_<name>` in the web app's messages. A gap would
show the raw argument name to the user."""

import json
from pathlib import Path
from typing import Any

from semestra.core.capability import registry
from semestra.main import create_app

MESSAGES = Path(__file__).resolve().parents[2] / "web" / "messages"


def _names(schema: dict[str, Any], root: dict[str, Any], seen: frozenset[str]) -> set[str]:
    """The field names of a schema, nested objects included; ids, refs and bookkeeping are
    never shown, and a free-form object's keys are its own (a setting, a card's settings)."""
    if "$ref" in schema:
        name = schema["$ref"].split("/")[-1]
        return set() if name in seen else _names(root["$defs"][name], root, seen | {name})
    found: set[str] = set()
    for inner in schema.get("anyOf", []):
        found |= _names(inner, root, seen)
    if isinstance(schema.get("items"), dict):
        found |= _names(schema["items"], root, seen)
    for key, inner in (schema.get("properties") or {}).items():
        if key in ("id", "fields", "source_kind") or key.endswith(("_id", "_ids", "_ref")):
            continue
        found.add(key)
        found |= _names(inner, root, seen)
    return found


def test_every_shown_argument_has_a_name() -> None:
    create_app()
    names: set[str] = set()
    for cap in registry.list():
        if cap.effect == "read" or "agent" not in cap.expose or cap.preview is not None:
            continue
        if "._template" in cap.handler.__module__:
            continue  # the module templates, registered by their own tests
        schema = cap.input_model.model_json_schema()
        names |= _names(schema, schema, frozenset())
    assert "meetings" in names
    for locale in ("en", "zh-CN"):
        messages = json.loads((MESSAGES / f"{locale}.json").read_text(encoding="utf-8"))
        missing = sorted(n for n in names if f"assistant_field_{n}" not in messages)
        assert missing == [], locale
