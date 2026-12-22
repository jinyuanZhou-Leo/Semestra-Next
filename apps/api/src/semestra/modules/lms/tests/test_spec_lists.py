"""The two lists the M09 spec keeps by hand say what the code has: its capabilities (§5) and its
error codes (§9)."""

import re

from semestra.core.capability import registry
from semestra.main import create_app
from semestra.modules.lms.errors import STATUS
from semestra.testing import API_DIR

SPEC = API_DIR.parents[1] / "docs/specs/M09-LMS集成.md"


def _section(number: int) -> str:
    text = SPEC.read_text(encoding="utf-8")
    return text.split(f"\n## {number}. ", 1)[1].split("\n## ", 1)[0]


def _listed_capabilities() -> set[str]:
    """The names in the table's first column; a row may group some (`a.get` / `.set`)."""
    names: set[str] = set()
    for row in re.findall(r"^\|([^|]*)\|", _section(5), re.M):
        prefix = ""
        for name in re.findall(r"`([a-z_.]+)`", row):
            names.add(prefix + name if name.startswith(".") else name)
            prefix = prefix if name.startswith(".") else name.rpartition(".")[0]
    return names


def test_the_spec_lists_every_capability():
    create_app()
    assert _listed_capabilities() == {c.name for c in registry.list() if c.name.startswith("lms.")}


def test_the_spec_lists_every_error_code():
    assert set(re.findall(r"`(lms\.[a-z_]+)`", _section(9))) == set(STATUS)
