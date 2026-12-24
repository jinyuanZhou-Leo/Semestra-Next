"""Migration 0124: local models that are gone, where someone had picked them."""

import io
import json
import sqlite3
import zipfile
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from alembic import command

from semestra.core.upgrade import alembic_config
from semestra.modules.ai.tests.conftest import Ai
from semestra.modules.lms.tests.test_sync_files import made_by

RunJobs = Callable[[], Awaitable[None]]

# (purpose, provider, model) before, and the model after.
PICKED = [
    ("embedding", None, "bge-m3", "qwen3-embedding-0.6b"),
    ("embedding", None, "BAAI/bge-small-zh-v1.5", "multilingual-e5-small"),
    ("embedding", None, "qwen3-embedding-0.6b", "qwen3-embedding-0.6b"),
    ("embedding", None, None, None),
    ("embedding", "p", "bge-m3", "bge-m3"),  # a provider's own
    ("ocr", None, "PP-OCRv6_tiny", "PP-OCRv6_small"),
    ("ocr", None, "PP-OCRv5_mobile", "PP-OCRv6_small"),
    ("ocr", None, "PP-OCRv5_server", "PP-OCRv6_medium"),
    ("ocr", None, "PP-OCRv6_medium", "PP-OCRv6_medium"),
    ("chat", "p", "PP-OCRv6_tiny", "PP-OCRv6_tiny"),
]


def test_the_migration_replaces_them(tmp_path: Path) -> None:
    path = tmp_path / "m.db"
    config = alembic_config(f"sqlite:///{path}")
    command.upgrade(config, "0123")
    db = sqlite3.connect(path)
    db.executemany(
        "INSERT INTO ai_model_assignments (user_id, purpose, provider_id, model, params) "
        "VALUES (?, ?, ?, ?, '{}')",
        [
            (str(n), purpose, provider, model)
            for n, (purpose, provider, model, _) in enumerate(PICKED)
        ],
    )
    db.commit()
    db.close()
    command.upgrade(config, "0124")
    db = sqlite3.connect(path)
    rows = db.execute("SELECT model FROM ai_model_assignments ORDER BY user_id").fetchall()
    db.close()
    assert [model for (model,) in rows] == [after for *_, after in PICKED]


async def test_an_older_backup_replaces_them_too(ai: Ai, run_jobs: RunJobs) -> None:
    started = await ai.call("POST", "/me/exports", json={"include_files": False})
    await run_jobs()
    source = zipfile.ZipFile(
        io.BytesIO((await ai.client.get(f"/me/exports/{started['id']}/download")).content)
    )
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name in source.namelist():
            data = source.read(name)
            if name == "manifest.json":
                data = made_by(data, "2.19.2", "0123")
            elif name == "data/ai.json":
                payload: dict[str, Any] = json.loads(data)
                payload["model_assignments"] = [
                    {"purpose": "embedding", "provider_id": None, "model": "bge-m3", "params": {}},
                    {
                        "purpose": "ocr",
                        "provider_id": None,
                        "model": "PP-OCRv5_server",
                        "params": {},
                    },
                ]
                data = json.dumps(payload).encode()
            z.writestr(name, data)
    uploaded = await ai.client.post(
        "/me/imports", files={"file": ("backup.zip", out.getvalue(), "application/zip")}
    )
    body = {"mode": "replace", "confirmation": "Replace my data", "include_preferences": True}
    await ai.call("POST", f"/me/imports/{uploaded.json()['id']}:start", json=body)
    await run_jobs()
    items = (await ai.call("GET", "/ai/assignments"))["items"]
    got = {a["purpose"]: a["model"] for a in items if a["model"]}
    assert got == {"embedding": "qwen3-embedding-0.6b", "ocr": "PP-OCRv6_medium"}
