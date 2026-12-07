"""How long Sem's conversations stay cached is the Anthropic provider's own setting since
migration 0110; before, it was Sem's ("How you chat"). A choice made then holds after upgrading
and in an older backup."""

import io
import json
import sqlite3
import zipfile
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import respx
from alembic import command
from alembic.config import Config

from semestra.modules.ai.tests.conftest import Ai, models_ok
from semestra.modules.lms.tests.test_materials_setting_level import _insert  # pyright: ignore[reportPrivateUsage]
from semestra.modules.lms.tests.test_sync_files import made_by
from semestra.testing import API_DIR

RunJobs = Callable[[], Awaitable[None]]


def test_migration_gives_the_choice_to_the_anthropic_providers(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0109")
    db = sqlite3.connect(path)  # foreign keys are off: no user rows needed
    for pid, user, kind in (
        ("a1", "u1", "anthropic"),
        ("o1", "u1", "openai"),
        ("a2", "u2", "anthropic"),
    ):
        _insert(
            db, "ai_providers", {"id": pid, "user_id": user, "kind": kind, "capabilities": "[]"}
        )
    for row_id, user, data in (
        ("1", "u1", {"prompt_cache": "1h", "show_reasoning": False}),
        ("2", "u2", {"prompt_cache": "5m"}),
    ):
        _insert(
            db,
            "settings_values",
            {
                "id": row_id,
                "user_id": user,
                "namespace": "assistant",
                "scope_type": "account",
                "scope_id": "",
                "data": data,
            },
        )
    db.commit()
    db.close()
    command.upgrade(cfg, "0110")
    db = sqlite3.connect(path)
    providers = db.execute("SELECT id, prompt_cache FROM ai_providers ORDER BY id").fetchall()
    settings = db.execute("SELECT id, data FROM settings_values ORDER BY id").fetchall()
    db.close()
    assert providers == [("a1", "1h"), ("a2", "5m"), ("o1", "5m")]
    assert [(i, json.loads(d)) for i, d in settings] == [
        ("1", {"show_reasoning": False}),
        ("2", {}),
    ]


def _as_before_0110(archive: bytes) -> bytes:
    """The backup as a build before migration 0110 wrote it: the hour chosen in Sem's settings."""
    source = zipfile.ZipFile(io.BytesIO(archive))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name in source.namelist():
            data = source.read(name)
            if name == "manifest.json":
                data = made_by(data, "2.13.0", "0109")
            elif name == "data/settings.json":
                payload: dict[str, Any] = json.loads(data)
                payload["values"].append(
                    {
                        "id": "sem",
                        "namespace": "assistant",
                        "scope_type": "account",
                        "scope_id": None,
                        "data": {"prompt_cache": "1h"},
                    }
                )
                data = json.dumps(payload).encode()
            elif name == "data/ai.json":
                payload = json.loads(data)
                for p in payload["providers"]:
                    p.pop("prompt_cache")
                data = json.dumps(payload).encode()
            z.writestr(name, data)
    return out.getvalue()


async def test_an_older_backup_keeps_the_hour(ai: Ai, run_jobs: RunJobs, mock: respx.MockRouter):
    models_ok(mock)
    await ai.provider("anthropic")
    await ai.provider("openai")
    started = await ai.call("POST", "/me/exports", json={"include_files": False})
    await run_jobs()
    archive = (await ai.client.get(f"/me/exports/{started['id']}/download")).content

    uploaded = await ai.client.post(
        "/me/imports",
        files={"file": ("backup.zip", _as_before_0110(archive), "application/zip")},
    )
    body = {"mode": "replace", "confirmation": "Replace my data", "include_preferences": True}
    await ai.call("POST", f"/me/imports/{uploaded.json()['id']}:start", json=body)
    await run_jobs()
    got = {p["kind"]: p["prompt_cache"] for p in (await ai.call("GET", "/ai/providers"))["items"]}
    assert got == {"anthropic": "1h", "openai": "5m"}
    sem = await ai.call("GET", "/me/settings/assistant")
    assert "prompt_cache" not in sem["values"]
