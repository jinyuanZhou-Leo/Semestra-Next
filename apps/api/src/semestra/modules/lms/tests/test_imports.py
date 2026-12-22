"""Which module of the package may import which (M09 §3). An import inside a function counts: it
hides a cycle from Python, not from whoever has to follow the code."""

import ast
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

import semestra.modules.lms

NAME = semestra.modules.lms.__name__
ROOT = Path(semestra.modules.lms.__path__[0])
FILES = {
    ".".join(path.relative_to(ROOT).with_suffix("").parts).removesuffix(".__init__"): path
    for path in ROOT.rglob("*.py")
    if "tests" not in path.parts and path != ROOT / "__init__.py"
}


def _imported(node: ast.AST) -> set[str]:
    if isinstance(node, ast.Import):
        names = [alias.name for alias in node.names]
    elif isinstance(node, ast.ImportFrom):
        assert not node.level, "relative import"
        names = [f"{node.module}.{alias.name}" for alias in node.names]
    else:
        return set()
    found: set[str] = set()
    for name in names:
        if name.startswith(f"{NAME}."):
            inner = name.removeprefix(f"{NAME}.")
            # `from package.module import thing`: the module is what is imported.
            found.add(inner if inner in FILES else inner.rpartition(".")[0])
    return found


IMPORTS = {
    module: {to for node in ast.walk(ast.parse(path.read_text())) for to in _imported(node)}
    - {module}
    for module, path in FILES.items()
}


def test_modules_do_not_import_each_other_in_a_circle():
    assert IMPORTS["connection.link_rows"] >= {"connection.calls"}  # imports are found
    try:
        TopologicalSorter(IMPORTS).prepare()
    except CycleError as error:
        raise AssertionError(" imports ".join(reversed(error.args[1]))) from None


def test_the_lower_layers_know_nothing_of_the_ones_above():
    """`providers/` speaks a platform's API; `connection/` calls it through the user's
    connection and keeps the links. What reads, imports or syncs is built on them."""
    above_providers = {"answers", "errors", "html", "schemas"}
    above_connection = above_providers | {"providers", "models", "rules", "suggest"}
    allowed = {"providers": above_providers, "connection": above_connection | {"assignment_refs"}}
    wrong = {
        f"{module} imports {to}"
        for module, imports in IMPORTS.items()
        for layer in [module.split(".")[0]]
        if layer in allowed
        for to in imports
        if to.split(".")[0] not in allowed[layer] | {layer}
    }
    assert wrong == set()
