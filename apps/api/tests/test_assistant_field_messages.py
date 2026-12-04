"""Every argument a confirmation card can show has a name in both languages (M12 §3.5).

Writes without their own preview show their arguments as they are (`agent/display.preview`);
the card names each one from `assistant_field_<name>` in the web app's messages. A gap would
show the raw argument name to the user."""

import json
from pathlib import Path

from semestra.core.capability import registry
from semestra.main import create_app
from semestra.modules.agent.display import shown_fields

MESSAGES = Path(__file__).resolve().parents[2] / "web" / "messages"


def test_every_shown_argument_has_a_name() -> None:
    create_app()
    names: set[str] = set()
    for cap in registry.list():
        if cap.effect == "read" or "agent" not in cap.expose or cap.preview is not None:
            continue
        if "._template" in cap.handler.__module__:
            continue  # the module templates, registered by their own tests
        names |= shown_fields(cap)
    assert {"meetings", "card", "course", "due_at"} <= names
    for locale in ("en", "zh-CN"):
        messages = json.loads((MESSAGES / f"{locale}.json").read_text(encoding="utf-8"))
        missing = sorted(n for n in names if f"assistant_field_{n}" not in messages)
        assert missing == [], locale
