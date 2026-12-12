"""The rules a migration and the matching reshape step of older backups (`older_backups.py`)
both apply are one function (`semestra/migration_rules.py`), so a database and a backup of the
same version come out the same (a copy in each that disagreed once let a restore break a unique
index)."""

import ast
import hashlib
import importlib.util
import inspect
import re
import sqlite3
import sys
from pathlib import Path
from types import ModuleType

from alembic import command
from alembic.config import Config

from semestra import migration_rules
from semestra.modules.lms import older_backups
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
    """A rule named for its revision (`synced_name_0061`) is what that migration and
    `older_backups` call: neither keeps a copy of its own."""
    shared = {
        name: value
        for name, value in vars(migration_rules).items()
        if re.fullmatch(r"[a-z_0-9]+_\d{4}", name) and inspect.isfunction(value)
    }
    assert shared
    for name, rule in shared.items():
        revision = name.rsplit("_", 1)[1]
        assert getattr(_migration(revision), name, None) is rule, f"migration {revision}: {name}"
        assert getattr(older_backups, name, None) is rule, f"older_backups: {name}"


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


# --- 0070: each followed item is exactly one `synced` material's -------------------------------

# (id, kind, LMS's, stored)
_ITEMS = [
    ("i1", "file", True, True),  # followed by m1 (latest), m6 and m2
    ("i2", "file", False, True),  # handed over before: its material lets go
    ("i3", "link", True, False),  # a followed link: its version moves to it
    ("i4", "file", True, True),  # followed by nothing, stored: handed over
    ("i5", "file", True, False),  # followed by nothing, read online: goes
    ("i6", "link", True, False),  # followed by nothing: the user's link
    ("i7", "file", True, True),  # followed by m7 and m8, equal `state_at`: the larger id stays
]
# (id, kind, item, state_at, version)
_MATERIALS = [
    ("m1", "file", "i1", "2026-01-03 00:00:00", "v1"),
    ("m2", "file", "i1", "2026-01-01 00:00:00", None),
    ("m6", "file", "i1", None, None),
    ("m3", "file", "i2", "2026-01-02 00:00:00", "v3"),
    ("m4", "file", "gone", "2026-01-02 00:00:00", "v4"),  # its item deleted by the user
    ("m5", "link", "i3", "2026-01-02 00:00:00", "v5"),
    ("m8", "file", "i7", "2026-01-04 00:00:00", None),  # before m7 here, after it in the backup
    ("m7", "file", "i7", "2026-01-04 00:00:00", None),
]
_LINK_VERSION = hashlib.sha256(b"v5").hexdigest()
# (id, state, item, version)
_MATERIALS_AFTER = [
    ("m1", "synced", "i1", None),
    ("m2", "absent", None, None),
    ("m3", "absent", "i2", None),
    ("m4", "dismissed", None, None),
    ("m5", "synced", "i3", None),
    ("m6", "absent", None, None),
    ("m7", "absent", None, None),
    ("m8", "synced", "i7", None),
]
# (id, source_kind, source_version, storage_key)
_ITEMS_AFTER = [
    ("i1", "lms", "h-i1", "k-i1"),
    ("i2", None, None, "k-i2"),
    ("i3", "lms", _LINK_VERSION, None),
    ("i4", None, None, "k-i4"),
    ("i6", None, None, None),
    ("i7", "lms", "h-i7", "k-i7"),
]


def test_0070_and_its_backup_step_leave_the_same_rows(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0069")
    db = sqlite3.connect(path)  # foreign keys are off: no user, course or link rows needed
    for iid, kind, lms, stored in _ITEMS:
        db.execute(
            "INSERT INTO files_items (id, user_id, course_id, kind, display_name, mime_type,"
            " size_bytes, storage_key, source_kind, source_ref, source_version, pinned, unseen,"
            " doc_status, created_at, updated_at) VALUES (?, 'u1', 'c1', ?, ?, 'x', 5, ?, ?, ?,"
            " ?, 0, 0, 'none', '2026-01-01 00:00:00', '2026-01-01 00:00:00')",
            (
                iid,
                kind,
                iid,
                f"k-{iid}" if stored else None,
                "lms" if lms else None,
                f"lms:file:{iid}" if lms else None,
                f"h-{iid}" if lms else None,
            ),
        )
    for mid, kind, item, state_at, version in _MATERIALS:
        db.execute(
            "INSERT INTO lms_materials (id, user_id, link_id, kind, external_id, state, state_at,"
            " quiet, item_id, version, links) VALUES (?, 'u1', 'l1', ?, ?, 'synced', ?, 0, ?, ?,"
            " '[]')",
            (mid, kind, mid, state_at, item, version),
        )
    db.commit()
    db.close()
    command.upgrade(cfg, "0070")
    db = sqlite3.connect(path)
    migrated_materials = db.execute(
        "SELECT id, state, item_id, version FROM lms_materials ORDER BY id"
    ).fetchall()
    migrated_items = db.execute(
        "SELECT id, source_kind, source_version, storage_key FROM files_items ORDER BY id"
    ).fetchall()
    db.close()

    items, materials = older_backups.follow_once_0070(
        [
            {
                "id": iid,
                "kind": kind,
                "storage_key": f"k-{iid}" if stored else None,
                "source_kind": "lms" if lms else None,
                "source_ref": f"lms:file:{iid}" if lms else None,
                "source_version": f"h-{iid}" if lms else None,
            }
            for iid, kind, lms, stored in _ITEMS
        ],
        [
            {
                "id": mid,
                "kind": kind,
                "state": "synced",
                "state_at": state_at,
                "item_id": item,
                "version": v,
            }
            for mid, kind, item, state_at, v in reversed(_MATERIALS)
        ],
    )
    restored_materials = sorted(
        (m["id"], m["state"], m["item_id"], m["version"]) for m in materials
    )
    restored_items = sorted(
        (i["id"], i.get("source_kind"), i.get("source_version"), i.get("storage_key"))
        for i in items
    )

    assert migrated_materials == restored_materials == _MATERIALS_AFTER
    assert migrated_items == restored_items == _ITEMS_AFTER
