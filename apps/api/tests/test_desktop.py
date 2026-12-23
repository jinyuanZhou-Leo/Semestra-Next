"""How the desktop app runs the API (M19): its private channel, its account, and the upgrade of
data nobody is there to upgrade by hand."""

import asyncio
import json
import shutil
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic import command
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from semestra.core import secrets_file, upgrade
from semestra.core.app_channel import HEADER, AppChannel
from semestra.core.config import Settings
from semestra.main import create_app
from semestra.testing import Clock, collect_events

KEY = "a-key-made-for-this-start"


@pytest.fixture
def app(settings: Settings, clock: Clock) -> FastAPI:
    app = create_app(settings, channel=AppChannel(key=KEY, user_name="Sam Lee"))
    app.state.now = clock
    return app


@pytest.fixture
async def window(app: FastAPI) -> AsyncIterator[AsyncClient]:
    """The app's window: every request it sends carries the key."""
    async with (
        app.router.lifespan_context(app),
        AsyncClient(
            transport=ASGITransport(app), base_url="http://test", headers={HEADER: KEY}
        ) as c,
    ):
        yield c


@pytest.mark.parametrize("key", [None, "", KEY[:-1], KEY + "x"])
@pytest.mark.parametrize("path", ["/healthz", "/account/me", "/nothing"])
async def test_another_program_gets_nothing(
    window: AsyncClient, key: str | None, path: str
) -> None:
    del window.headers[HEADER]
    r = await window.get(path, headers={} if key is None else {HEADER: key})
    assert (r.status_code, r.content) == (403, b"")


async def test_the_window_is_signed_in_as_one_account_from_its_first_requests(
    window: AsyncClient,
) -> None:
    answers = await asyncio.gather(*(window.get("/account/me") for _ in range(8)))
    [me] = {r.text for r in answers}
    user = json.loads(me)
    assert (user["display_name"], user["email"]) == ("Sam Lee", None)
    assert not user["signs_in"]
    assert not user["reachable"]


async def test_nothing_signs_the_window_out_or_asks_who_it_is(
    window: AsyncClient, clock: Clock
) -> None:
    me = (await window.get("/account/me")).json()
    await window.post("/auth/logout")
    clock.advance(days=400)
    assert (await window.get("/account/me")).json() == me
    assert (await window.get("/account/reauth")).json()["remaining_seconds"] > 0
    assert (await window.get("/account/sessions")).json()["items"] == []


async def test_deleting_the_account_starts_over_with_a_new_one(
    window: AsyncClient, run_jobs: Callable[[], Awaitable[None]]
) -> None:
    before = (await window.get("/account/me")).json()
    r = await window.post(
        "/me:delete", json={"confirmation": "delete my account", "acknowledged": True}
    )
    assert r.status_code == 200, r.text
    await run_jobs()
    after = (await window.get("/account/me")).json()
    assert after["id"] != before["id"]


async def test_the_app_gets_its_notifications_over_the_live_connection(
    app: FastAPI, window: AsyncClient
) -> None:
    me = (await window.get("/account/me")).json()

    async def sent() -> list[dict[str, Any]]:
        with collect_events(app, me["id"]) as messages:
            await window.post("/me/notifications/test", json={})
        return [m["data"] for m in messages if m["type"] == "notifications.message"]

    async def on() -> bool:
        return (await window.get("/me/notifications/config")).json()["app_on"]

    assert not await on()
    assert await sent() == []
    for _ in range(2):  # turning it on again changes nothing
        await window.put("/me/notifications/app", json={"on": True})
    assert await on()
    [message] = await sent()
    assert message["title"]
    assert message["hidden_only"] is False
    await window.put("/me/notifications/app", json={"on": False})
    assert not await on()
    assert await sent() == []


async def test_backups_follow_the_chosen_directory(
    app: FastAPI, window: AsyncClient, tmp_path: Path
) -> None:
    async def backed_up(directory: Path) -> bool:
        for _ in range(200):
            if list((directory / "db").glob("*.sqlite")):
                return True
            await asyncio.sleep(0.02)
        return False

    app.state.backups.move_to(str(tmp_path / "one"))
    assert await backed_up(tmp_path / "one")
    app.state.backups.move_to(str(tmp_path / "two"))
    assert await backed_up(tmp_path / "two")


# --- upgrading the data ---------------------------------------------------------------------


@pytest.fixture
def old_db(migrated_template: Path, tmp_path: Path) -> Path:
    """The data of the version before 0123, in a folder named the way people name folders."""
    db = tmp_path / "数据 100%" / "semestra.db"
    db.parent.mkdir()
    shutil.copyfile(migrated_template, db)
    command.downgrade(upgrade.alembic_config(f"sqlite:///{db.as_posix()}"), "0122")
    with closing(sqlite3.connect(db)) as conn:
        conn.executescript(
            """
            INSERT INTO auth_users (id, email, display_name, created_at, updated_at)
            VALUES ('u1', 'a@example.com', 'A', '2026-01-01', '2026-01-01');
            INSERT INTO auth_sessions
              (id, user_id, kind, refresh_token_hash, created_at, verified_at, last_used_at,
               expires_at)
            VALUES ('s1', 'u1', 'web', 'h', '2026-01-01', '2026-01-01', '2026-01-01',
                    '2027-01-01');
            INSERT INTO notifications_devices
              (id, user_id, session_id, endpoint, p256dh, auth, created_at, last_seen_at)
            VALUES ('d1', 'u1', 's1', 'https://push', 'p', 'a', '2026-01-01', '2026-01-01');
            """
        )
    return db


def _rows(db: Path, sql: str) -> list[tuple[Any, ...]]:
    with closing(sqlite3.connect(db)) as conn:
        return conn.execute(sql).fetchall()


def test_old_data_is_copied_then_upgraded_once(old_db: Path, tmp_path: Path) -> None:
    copies = tmp_path / "copies"
    steps: list[str] = []
    upgrade.upgrade(old_db, copies, on_step=steps.append)
    assert steps == ["backing_up", "upgrading"]
    assert _rows(old_db, "SELECT user_id, kind, p256dh FROM notifications_devices") == [
        ("u1", "push", "p")
    ]
    assert _rows(old_db, "PRAGMA foreign_key_check") == []
    [copy] = copies.iterdir()
    assert _rows(copy, "SELECT version_num FROM alembic_version") == [("0122",)]

    upgrade.upgrade(old_db, copies, on_step=steps.append)
    assert steps == ["backing_up", "upgrading"]
    assert list(copies.iterdir()) == [copy]


def test_data_of_a_newer_version_is_left_alone(old_db: Path, tmp_path: Path) -> None:
    with closing(sqlite3.connect(old_db)) as conn:
        conn.execute("UPDATE alembic_version SET version_num = '9999'")
        conn.commit()
    before = old_db.read_bytes()
    with pytest.raises(upgrade.DataTooNew):
        upgrade.upgrade(old_db, tmp_path / "copies")
    assert old_db.read_bytes() == before


def test_a_failed_upgrade_puts_the_data_back(
    old_db: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def half_way(*_: Any) -> None:
        with closing(sqlite3.connect(old_db)) as conn:
            conn.executescript("DROP TABLE auth_sessions; UPDATE alembic_version SET version_num=1")
        raise RuntimeError("disk full")

    monkeypatch.setattr(command, "upgrade", half_way)
    with pytest.raises(RuntimeError, match="disk full"):
        upgrade.upgrade(old_db, tmp_path / "copies")
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == [("0122",)]
    assert _rows(old_db, "SELECT id FROM auth_sessions") == [("s1",)]


def test_the_app_may_be_in_any_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "课程 1%-a"
    shutil.copytree(upgrade.API_ROOT / "migrations", root / "migrations")
    monkeypatch.setattr(upgrade, "API_ROOT", root)
    upgrade.upgrade(tmp_path / "semestra.db", tmp_path / "copies")
    assert _rows(tmp_path / "semestra.db", "SELECT count(*) FROM auth_users") == [(0,)]


def test_a_failed_first_start_leaves_nothing_to_trip_over(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = tmp_path / "data" / "semestra.db"

    def half_way(*_: Any) -> None:
        db.write_bytes(b"half")
        raise RuntimeError("disk full")

    monkeypatch.setattr(command, "upgrade", half_way)
    with pytest.raises(RuntimeError, match="disk full"):
        upgrade.upgrade(db, tmp_path / "copies")
    assert not db.exists()


def test_generated_keys_are_never_replaced(tmp_path: Path) -> None:
    path = tmp_path / "data" / "secrets.env"
    assert secrets_file.ensure(path)
    keys = path.read_text()
    assert not secrets_file.ensure(path)
    assert path.read_text() == keys


# --- the process ----------------------------------------------------------------------------


def test_the_process_answers_until_its_app_goes_away(old_db: Path, tmp_path: Path) -> None:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html><title>spa</title>")
    process = subprocess.Popen(
        [sys.executable, "-m", "semestra.cli", "desktop"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    with process:
        assert process.stdin is not None
        assert process.stdout is not None
        start = {"key": KEY, "data_dir": str(old_db.parent), "web_dir": str(web)}
        process.stdin.write(json.dumps(start) + "\n")
        process.stdin.flush()
        said = []
        for line in process.stdout:
            said.append(json.loads(line))
            if "port" in said[-1] or "failed" in said[-1]:
                break
        assert [m.get("status") for m in said[:-1]] == [
            "starting",
            "backing_up",
            "upgrading",
            "starting",
        ]
        base = f"http://127.0.0.1:{said[-1]['port']}"
        assert httpx.get(f"{base}/healthz", trust_env=False).status_code == 403
        client = httpx.Client(headers={HEADER: KEY}, trust_env=False, timeout=30)
        me = client.get(f"{base}/account/me").json()
        assert me["email"] == "a@example.com"  # the account the data had
        process.stdin.close()
        assert process.wait(20) == 0


def test_an_upgraded_version_that_cannot_answer_puts_the_data_back(old_db: Path) -> None:
    broken = (
        "import semestra.main, semestra.desktop\n"
        "semestra.main.create_app = lambda **_: 1 / 0\n"
        "raise SystemExit(semestra.desktop.run())"
    )
    start = {"key": KEY, "data_dir": str(old_db.parent), "web_dir": ""}
    done = subprocess.run(  # noqa: S603
        [sys.executable, "-c", broken],
        input=json.dumps(start) + "\n",
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert done.returncode == 1
    assert json.loads(done.stdout.splitlines()[-1]) == {"failed": "upgrade_failed"}
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == [("0122",)]
