"""Every kind of what leaving a term deletes has its words in both languages (M02 §3).

The course settings confirmation, Sem's card and MCP forms all say "3 class times" from
`term_usage_<module>_<kind>` and `..._one` in the web app's messages; a gap would show the raw
kind to the user."""

import json
from pathlib import Path

from semestra.modules.academics.service import term_usage_kinds

MESSAGES = Path(__file__).resolve().parents[2] / "web" / "messages"


def test_every_kind_has_its_words() -> None:
    kinds = term_usage_kinds()
    assert "schedule.meetings" in kinds
    for locale in ("en", "zh-CN"):
        messages = json.loads((MESSAGES / f"{locale}.json").read_text(encoding="utf-8"))
        for kind in kinds:
            key = f"term_usage_{kind.replace('.', '_')}"
            assert "{count}" in messages.get(key, ""), (locale, key)
            assert f"{key}_one" in messages, (locale, key)
