"""`deps.call` runs in the caller's transaction, so what it calls must be synchronous; an async
one only fails once that path runs. Every name it is given is checked here."""

import ast
from pathlib import Path

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.context import is_async
from semestra.modules import imports
from semestra.modules.imports.service import committing


def _strings(node: ast.expr) -> list[str]:
    """The names an argument can be: a literal, or either side of `a if … else b`."""
    if isinstance(node, ast.Constant):
        return [str(node.value)]
    if isinstance(node, ast.IfExp):
        return [*_strings(node.body), *_strings(node.orelse)]
    return []


def _names() -> set[str]:
    found = {k.together.capability for k in committing._KINDS.values() if k.together}
    own = Path(imports.__file__).parent
    for path in own.parent.rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        inside = path.is_relative_to(own)
        if "tests" in path.parts or not (inside or "imports import deps" in source):
            continue
        tree = ast.parse(source)
        assigned: dict[str, list[str]] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
                assigned.setdefault(node.targets[0].id, []).extend(_strings(node.value))
        callees = ("call", "deps.call") if inside else ("deps.call",)
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or ast.unparse(node.func) not in callees:
                continue
            if len(node.args) < 2:
                continue
            name = node.args[1]
            if ast.unparse(name) == "kind.capability":  # the batch writes, from `_KINDS` above
                continue
            names = _strings(name) or assigned.get(ast.unparse(name), [])
            assert names, f"{path.name}:{node.lineno}: cannot tell which capability"
            found.update(names)
    return found


def test_every_synchronous_target_is_synchronous(app: FastAPI):
    names = _names()
    assert {"files.item.get", "tasks.item.update", "grading.assessment.delete"} <= names
    assert [n for n in sorted(names) if is_async(registry.get(n).handler)] == []
