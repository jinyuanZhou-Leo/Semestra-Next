"""The materials settings (`lms.materials`) are set per Program and per course since migration
0109; before, the account held the choice for every course. A choice made then holds after
upgrading and in an older backup. Calendar settings of a Program or term go: they are personal;
a day column width in pixels becomes the nearest of the three widths offered."""

import io
import json
import sqlite3
import zipfile
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config

from semestra.modules.lms.tests.conftest import Api
from semestra.modules.lms.tests.test_sync_files import made_by
from semestra.testing import API_DIR


def _insert(db: sqlite3.Connection, table: str, values: dict[str, Any]) -> None:
    """A row with `values`, its other required columns filled with blanks."""
    row = dict(values)
    for _, name, kind, notnull, default, _ in db.execute(f"PRAGMA table_info({table})"):
        if notnull and default is None and name not in row:
            row[name] = 0 if kind.upper() in ("INTEGER", "FLOAT", "BOOLEAN") else ""
    names = ", ".join(row)
    db.execute(
        f"INSERT INTO {table} ({names}) VALUES ({', '.join('?' * len(row))})",  # noqa: S608 (table names are constants)
        [json.dumps(v) if isinstance(v, dict) else v for v in row.values()],
    )


def test_migration_moves_the_settings_to_their_levels(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0108")
    db = sqlite3.connect(path)  # foreign keys are off: no user rows needed
    for program, user in (("p1", "u1"), ("p2", "u1"), ("p3", "u2")):
        _insert(db, "academics_programs", {"id": program, "user_id": user, "subject_colors": {}})
    rows = [
        ("1", "u1", "lms.materials", "account", "", {"store": "local"}),
        ("2", "u1", "lms.materials", "course", "c1", {"sync": False}),  # stays the course's
        ("3", "u2", "lms.materials", "account", "", {"sync": False}),
        ("4", "u1", "calendar", "account", "", {"default_view": "month", "min_column_width": 120}),
        ("5", "u1", "calendar", "program", "p1", {"default_view": "week"}),  # goes
        ("6", "u1", "calendar", "term", "t1", {"show_weekends": False}),  # goes
    ]
    for row_id, user, namespace, scope_type, scope_id, data in rows:
        _insert(
            db,
            "settings_values",
            {
                "id": row_id,
                "user_id": user,
                "namespace": namespace,
                "scope_type": scope_type,
                "scope_id": scope_id,
                "data": data,
            },
        )
    db.commit()
    db.close()
    command.upgrade(cfg, "head")
    db = sqlite3.connect(path)
    got = db.execute(
        "SELECT user_id, namespace, scope_type, scope_id, data FROM settings_values"
        " ORDER BY user_id, namespace, scope_type, scope_id"
    ).fetchall()
    db.close()
    assert [(u, ns, t, s, json.loads(d)) for u, ns, t, s, d in got] == [
        ("u1", "calendar", "account", "", {"default_view": "month", "min_column_width": 140}),
        ("u1", "lms.materials", "course", "c1", {"sync": False}),
        ("u1", "lms.materials", "program", "p1", {"store": "local"}),
        ("u1", "lms.materials", "program", "p2", {"store": "local"}),
        ("u2", "lms.materials", "program", "p3", {"sync": False}),
    ]


def _as_before_0109(archive: bytes) -> bytes:
    """The backup as a build before migration 0109 wrote it: the materials choice on the account,
    and a calendar setting on the Program."""
    source = zipfile.ZipFile(io.BytesIO(archive))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name in source.namelist():
            data = source.read(name)
            if name == "manifest.json":
                data = made_by(data, "2.12.0", "0108")
            elif name == "data/settings.json":
                payload: dict[str, Any] = json.loads(data)
                rows: list[dict[str, Any]] = payload["values"]
                [own] = [r for r in rows if r["namespace"] == "lms.materials"]
                rows.remove(own)
                rows.append({**own, "scope_type": "account", "scope_id": ""})
                rows.append(
                    {**own, "id": "cal", "namespace": "calendar", "data": {"default_view": "week"}}
                )
                rows.append(
                    {
                        **own,
                        "id": "cal-own",
                        "namespace": "calendar",
                        "scope_type": "account",
                        "scope_id": "",
                        "data": {"min_column_width": 400},
                    }
                )
                data = json.dumps(payload).encode()
            z.writestr(name, data)
    return out.getvalue()


async def test_an_older_backup_keeps_the_materials_choice(api: Api):
    program = await api.program()
    body = {"scope_type": "program", "scope_id": program, "values": {"store": "local"}}
    await api.call("PATCH", "/me/settings/lms.materials", json=body)
    started = await api.call("POST", "/me/exports", json={"include_files": False})
    await api.run_jobs()
    archive = (await api.client.get(f"/me/exports/{started['id']}/download")).content

    uploaded = await api.client.post(
        "/me/imports",
        files={"file": ("backup.zip", _as_before_0109(archive), "application/zip")},
    )
    body = {"mode": "replace", "confirmation": "Replace my data", "include_preferences": True}
    await api.call("POST", f"/me/imports/{uploaded.json()['id']}:start", json=body)
    await api.run_jobs()
    [restored] = (await api.call("GET", "/programs"))["items"]
    params = {"scope_type": "program", "scope_id": restored["id"]}
    got = await api.call("GET", "/me/settings/lms.materials", params=params)
    assert got["values"]["store"] == "local"
    assert got["sources"]["store"] == "program"
    params = {"scope_type": "account"}
    got = await api.call("GET", "/me/settings/calendar", params=params)
    assert got["sources"]["default_view"] == "default"
    assert got["values"]["min_column_width"] == 200
