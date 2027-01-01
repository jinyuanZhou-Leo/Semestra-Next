"""`deps.call` runs in the caller's transaction, so what it calls must be synchronous; an async
one only fails once that path runs. Every name it is given is checked here."""

import ast
from pathlib import Path

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.context import is_async
from semestra.modules import imports
from semestra.modules.imports.service import committing


def _names() -> set[str]:
    found = {k.together.capability for k in committing._KINDS.values() if k.together}
    for path in Path(imports.__file__).parent.rglob("*.py"):
        if "tests" in path.parts:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call) or ast.unparse(node.func) not in (
                "call",
                "deps.call",
            ):
                continue
            if len(node.args) < 2:
                continue
            name = node.args[1]
            if isinstance(name, ast.Constant):
                found.add(str(name.value))
            else:  # the batch writes, whose names come from `_KINDS` above
                assert ast.unparse(name) == "kind.capability", f"{path.name}:{node.lineno}"
    return found


def test_every_synchronous_target_is_synchronous(app: FastAPI):
    names = _names()
    assert "files.item.get" in names
    assert [n for n in sorted(names) if is_async(registry.get(n).handler)] == []
