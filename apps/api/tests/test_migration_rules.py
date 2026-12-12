"""The rules a migration and the matching reshape step of older backups (M13
`register_reshape`) both apply are one function (`semestra/migration_rules.py`), so a database
and a backup of the same version come out the same (a copy in each that disagreed once let a
restore break a unique index)."""

import ast
import importlib
import importlib.util
import inspect
import pkgutil
import re
import sys
from pathlib import Path
from types import ModuleType

from semestra import migration_rules, modules
from semestra.modules.portability.registry import reshapes
from semestra.testing import API_DIR

_VERSIONS = API_DIR / "migrations" / "versions"


def _migration(revision: str) -> ModuleType:
    (path,) = _VERSIONS.glob(f"{revision}_*.py")
    spec = importlib.util.spec_from_file_location(f"_migration_{revision}", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_each_shared_rule_is_the_one_its_migration_and_backup_step_use():
    """A rule named for its revision (`synced_name_0061`) is what that migration and one of its
    reshape steps call (from the step's own file): neither keeps a copy of its own."""
    for found in pkgutil.iter_modules(modules.__path__):
        if not found.name.startswith("_"):
            importlib.import_module(f"{modules.__name__}.{found.name}")  # registers the steps
    shared = {
        name: value
        for name, value in vars(migration_rules).items()
        if re.fullmatch(r"[a-z_0-9]+_\d{4}", name) and inspect.isfunction(value)
    }
    assert shared
    for name, rule in shared.items():
        revision = name.rsplit("_", 1)[1]
        assert getattr(_migration(revision), name, None) is rule, f"migration {revision}: {name}"
        steps = {sys.modules[step.__module__] for step in reshapes().get(revision, {}).values()}
        assert any(getattr(m, name, None) is rule for m in steps), f"backup step {revision}: {name}"


def test_the_shared_rules_depend_on_nothing_that_changes_later():
    """A migration must do tomorrow what it does today: the rules import the standard library
    only, never the application's code."""
    tree = ast.parse(Path(inspect.getfile(migration_rules)).read_text())
    imported = {
        alias.name.split(".")[0]
        for node in ast.walk(tree)
        if isinstance(node, ast.Import)
        for alias in node.names
    } | {
        (node.module or "").split(".")[0]
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom)
    }
    assert imported <= set(sys.stdlib_module_names) | {"__future__"}, imported
