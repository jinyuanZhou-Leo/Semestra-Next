"""How the desktop app runs the API (M19): its private channel, its account, and the upgrade of
data nobody is there to upgrade by hand."""

import asyncio
import json
import shutil
import socket
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx
import pytest
from alembic import command
from alembic.script import ScriptDirectory
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from semestra.core import backup, secrets_file, upgrade
from semestra.core.app_channel import HEADER, AppChannel
from semestra.core.config import Settings
from semestra.main import create_app
from semestra.testing import Clock, collect_events

KEY = "a-key-made-for-this-start"


@pytest.fixture
def app(settings: Settings, clock: Clock) -> FastAPI:
    app = create_app(settings, channel=AppChannel(key=KEY))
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
    assert (user["display_name"], user["email"]) == ("", None)
    assert not user["signs_in"]
    assert not user["reachable"]
    assert not user["connectable"]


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
    app: FastAPI, window: AsyncClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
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

    # A disk that was taken out: the user hears of it, and backups go on when it is back.
    told = asyncio.Queue[bool]()
    app.state.backups.on_done = told.put_nowait
    monkeypatch.setattr(backup, "RETRY_SECONDS", 0.01)
    (tmp_path / "gone").write_text("")
    app.state.backups.move_to(str(tmp_path / "gone"))
    async with asyncio.timeout(10):
        assert not await told.get()
    (tmp_path / "gone").unlink()
    assert await backed_up(tmp_path / "gone")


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
    upgrade.confirm(old_db)
    [copy] = copies.iterdir()
    assert _rows(copy, "SELECT version_num FROM alembic_version") == [("0122",)]

    upgrade.upgrade(old_db, copies, on_step=steps.append)
    assert steps == ["backing_up", "upgrading"]
    assert list(copies.iterdir()) == [copy]


def test_the_last_migration_file_is_the_head() -> None:
    script = ScriptDirectory.from_config(upgrade.alembic_config())
    assert script.get_heads() == [upgrade.newest_revision()]


def test_data_that_is_up_to_date_is_opened_without_loading_alembic(
    migrated_template: Path, tmp_path: Path
) -> None:
    db = tmp_path / "semestra.db"
    shutil.copyfile(migrated_template, db)
    code = (
        "import sys; from pathlib import Path; from semestra.core import upgrade;"
        f"upgrade.upgrade(Path({str(db)!r}), Path({str(tmp_path / 'copies')!r}));"
        "assert 'alembic' not in sys.modules"
    )
    subprocess.run([sys.executable, "-c", code], check=True)  # noqa: S603


def test_data_of_a_newer_version_is_left_alone(old_db: Path, tmp_path: Path) -> None:
    with closing(sqlite3.connect(old_db)) as conn:
        conn.execute("UPDATE alembic_version SET version_num = '9999'")
        conn.commit()
    before = old_db.read_bytes()
    with pytest.raises(upgrade.DataTooNew):
        upgrade.upgrade(old_db, tmp_path / "copies")
    assert old_db.read_bytes() == before


def test_an_upgrade_nobody_confirmed_is_undone_by_the_next_start(
    old_db: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """However the process ended: nothing after the migration runs here."""
    real = command.upgrade

    def half_way(*_: Any) -> None:
        with closing(sqlite3.connect(old_db)) as conn:
            conn.executescript("DROP TABLE auth_sessions; CREATE TABLE _alembic_tmp_x (id INT)")

    monkeypatch.setattr(command, "upgrade", half_way)
    upgrade.upgrade(old_db, tmp_path / "copies")
    monkeypatch.setattr(command, "upgrade", real)
    upgrade.upgrade(old_db, tmp_path / "copies")
    assert _rows(old_db, "SELECT id FROM auth_sessions") == [("s1",)]
    assert _rows(old_db, "SELECT name FROM sqlite_master WHERE name LIKE '%tmp%'") == []

    # Finished, but the new version never answered: the version before finds its own data.
    assert upgrade.undo(old_db)
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == [("0122",)]


def test_a_confirmed_upgrade_stays(old_db: Path, tmp_path: Path) -> None:
    upgrade.upgrade(old_db, tmp_path / "copies")
    after = _rows(old_db, "SELECT version_num FROM alembic_version")
    upgrade.confirm(old_db)
    assert not upgrade.undo(old_db)
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == after != [("0122",)]


def test_a_missing_copy_is_not_put_back(old_db: Path, tmp_path: Path) -> None:
    upgrade.upgrade(old_db, tmp_path / "copies")
    shutil.rmtree(tmp_path / "copies")
    with pytest.raises(FileNotFoundError):
        upgrade.upgrade(old_db, tmp_path / "copies")
    assert _rows(old_db, "SELECT id FROM auth_sessions") == [("s1",)]


def test_data_that_cannot_be_read_is_not_taken_for_a_new_database(
    old_db: Path, tmp_path: Path
) -> None:
    with closing(sqlite3.connect(old_db)) as conn:
        conn.executescript("PRAGMA journal_mode=DELETE; PRAGMA locking_mode=EXCLUSIVE;")
        conn.execute("BEGIN EXCLUSIVE")
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            upgrade.upgrade(old_db, tmp_path / "copies")
    assert not upgrade.undo(old_db)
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
    monkeypatch.setattr(command, "upgrade", lambda *_: db.write_bytes(b"half"))
    upgrade.upgrade(db, tmp_path / "copies")
    assert not upgrade.undo(db)
    assert not db.exists()


def test_generated_keys_are_never_replaced(tmp_path: Path) -> None:
    path = tmp_path / "data" / "secrets.env"
    assert secrets_file.ensure(path)
    keys = path.read_text()
    assert not secrets_file.ensure(path)
    assert path.read_text() == keys


# --- the process ----------------------------------------------------------------------------


def _start(data: Path, *, code: str = "") -> subprocess.Popen[str]:
    """The process as the app starts it, with `code` run before anything else."""
    web = data.parent / "web"
    web.mkdir(exist_ok=True)
    (web / "index.html").write_text("<!doctype html><title>spa</title>")
    process = subprocess.Popen(  # noqa: S603
        [
            sys.executable,
            "-c",
            f"import semestra.desktop\n{code}\nraise SystemExit(semestra.desktop.run())",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    assert process.stdin is not None
    process.stdin.write(json.dumps({"key": KEY, "data_dir": str(data), "web_dir": str(web)}) + "\n")
    process.stdin.flush()
    return process


def _hear(process: subprocess.Popen[str], *until: str) -> list[str]:
    """What it says it does, up to the first line that has one of the keys `until`."""
    assert process.stdout is not None
    steps: list[str] = []
    for line in process.stdout:
        said = json.loads(line)
        for key in until:
            if key in said:
                return [*steps, f"{key}: {said[key]}"]
        steps.append(said["status"])
    return steps


def test_the_process_answers_until_its_app_goes_away(old_db: Path) -> None:
    with _start(old_db.parent) as process:
        *steps, port = _hear(process, "port", "failed")
        assert steps == ["starting", "backing_up", "upgrading", "starting"]
        base = f"http://127.0.0.1:{port.removeprefix('port: ')}"
        assert httpx.get(f"{base}/healthz", trust_env=False).status_code == 403
        client = httpx.Client(headers={HEADER: KEY}, trust_env=False, timeout=30)
        me = client.get(f"{base}/account/me").json()
        assert me["email"] == "a@example.com"  # the account the data had
        assert process.stdin is not None
        process.stdin.close()
        assert process.wait(20) == 0
    # It answered, so there is nothing to undo.
    assert not upgrade.undo(old_db)


class Outside:
    """A running process, the window's client and what other programs find at its port."""

    def __init__(self, process: subprocess.Popen[str]) -> None:
        self.process = process
        [port] = _hear(process, "port", "failed")[-1:]
        self.window = httpx.Client(
            base_url=f"http://127.0.0.1:{port.removeprefix('port: ')}",
            headers={HEADER: KEY},
            trust_env=False,
            timeout=30,
        )

    def connections(self, wanted: dict[str, Any] | None) -> str:
        assert self.process.stdin is not None
        self.process.stdin.write(json.dumps({"connections": wanted}) + "\n")
        self.process.stdin.flush()
        return _hear(self.process, "connections")[-1].removeprefix("connections: ")

    def token(self, *scopes: str) -> str:
        r = self.window.post("/account/tokens", json={"name": "Codex", "scopes": scopes})
        assert r.status_code < 300, r.text
        return r.json()["token"]

    def me(self) -> dict[str, Any]:
        return self.window.get("/account/me").json()


@pytest.fixture
def outside(old_db: Path) -> Iterator[Outside]:
    with _start(old_db.parent) as process:
        yield Outside(process)
        assert process.stdin is not None
        process.stdin.close()
        assert process.wait(20) == 0


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _ask(url: str, token: str | None = None, **headers: str) -> int:
    if token is not None:
        headers["authorization"] = f"Bearer {token}"
    return httpx.get(url, headers=headers, trust_env=False, timeout=30).status_code


def test_other_programs_connect_with_a_token_while_the_user_allows_it(outside: Outside) -> None:
    port = _free_port()
    here = f"http://127.0.0.1:{port}"
    with pytest.raises(httpx.ConnectError):
        _ask(here)
    assert outside.connections({"access": "computer", "port": port}) == "on"
    me = outside.me()
    assert (me["connectable"], me["connect_origin"], me["reachable"]) == (True, here, False)

    token = outside.token("read")
    r = httpx.post(
        f"{here}/mcp",
        headers={
            "authorization": f"Bearer {token}",
            "accept": "application/json, text/event-stream",
        },
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "academics__program__list", "arguments": {}},
        },
        trust_env=False,
        timeout=30,
    )
    assert r.status_code == 200, r.text
    assert not r.json()["result"].get("isError")
    assert _ask(f"{here}/account/me", token) == 200

    # Not one path answers without a token that is good: not signing up, not the schema, and the
    # window's key opens only the window's own way in.
    for path in ("/healthz", "/openapi.json", "/", "/account/me", "/mcp"):
        assert _ask(here + path) == 401
        assert _ask(here + path, "spat_made-up") == 401
        assert _ask(here + path, **{HEADER: KEY}) == 401
    # Not even with one from a web page.
    assert _ask(f"{here}/account/me", token, origin="https://evil.test") == 403
    assert _ask(f"{here}/account/me", token, origin="null") == 403
    # Whatever name this computer goes by: from a container, or over a VPN.
    assert _ask(f"{here}/account/me", token, host=f"host.docker.internal:{port}") == 200

    [listed] = outside.window.get("/account/tokens").json()["items"]
    assert outside.window.delete(f"/account/tokens/{listed['id']}").status_code < 300
    assert _ask(f"{here}/account/me", token) == 401

    assert outside.connections(None) == "off"
    with pytest.raises(httpx.ConnectError):
        _ask(here)
    assert not outside.me()["connectable"]


def test_a_port_another_program_has_is_said_and_another_one_works(outside: Outside) -> None:
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        taken = other.getsockname()[1]
        assert outside.connections({"access": "computer", "port": taken}) == "port_in_use"
        assert outside.connections({"access": "network", "port": taken}) == "port_in_use"
        assert not outside.me()["connectable"]
        # What no port can be is no different, and the next command still applies.
        assert outside.connections({"access": "computer", "port": 70_000}) == "port_in_use"
        assert outside.connections({}) == "port_in_use"
    port = _free_port()
    assert outside.connections({"access": "network", "port": port}) == "on"
    # The same port again, though connections to it were only just closed.
    assert _ask(f"http://127.0.0.1:{port}/healthz") == 401
    assert outside.connections({"access": "computer", "port": port}) == "on"
    assert _ask(f"http://127.0.0.1:{port}/healthz") == 401


def test_what_is_wanted_from_the_start_applies_before_the_page_can_ask(old_db: Path) -> None:
    port = _free_port()
    with _start(old_db.parent) as process:
        assert process.stdin is not None
        for wanted in (None, {"access": "computer", "port": port}):
            process.stdin.write(json.dumps({"connections": wanted}) + "\n")
        process.stdin.flush()
        assert _hear(process, "connections")[-1] == "connections: off"
        assert _hear(process, "connections", "port") == ["connections: on"]
        assert Outside(process).me()["connectable"]
        assert _ask(f"http://127.0.0.1:{port}/healthz") == 401
        process.stdin.close()
        assert process.wait(20) == 0


def test_every_window_hears_that_the_address_changed(outside: Outside) -> None:
    outside.me()
    with outside.window.stream("GET", "/events/stream") as stream:
        lines = stream.iter_lines()
        next(lines)  # it is listening
        for wanted in ({"access": "computer", "port": _free_port()}, None):
            outside.connections(wanted)
            assert any("auth.account.updated" in line for line in lines)


def test_leaving_while_the_server_for_others_is_still_closing(old_db: Path) -> None:
    # It takes until the app has gone.
    code = (
        "import asyncio, uvicorn\n"
        "leaving = asyncio.Event()\n"
        "Outside, Server = semestra.desktop._Outside, uvicorn.Server\n"
        "real_stop, real_shutdown = Outside.stop, Server.shutdown\n"
        "async def stop(self):\n"
        "    leaving.set()\n"
        "    await real_stop(self)\n"
        "async def shutdown(self, sockets=None):\n"
        "    if self.config.lifespan == 'off': await leaving.wait()\n"
        "    await real_shutdown(self, sockets)\n"
        "Outside.stop, Server.shutdown = stop, shutdown"
    )
    with _start(old_db.parent, code=code) as process:
        outside = Outside(process)
        assert outside.connections({"access": "computer", "port": _free_port()}) == "on"
        assert process.stdin is not None
        process.stdin.write(json.dumps({"connections": None}) + "\n")
        process.stdin.close()
        assert process.wait(20) == 0


def test_garbage_is_collected_again_once_it_answers(old_db: Path) -> None:
    code = (
        "import sys, gc; real = semestra.desktop._Pipe.say\n"
        "def say(self, **message):\n"
        "    if 'port' in message: message['port'] = [gc.isenabled(), gc.get_freeze_count() > 0]\n"
        "    real(self, **message)\n"
        "semestra.desktop._Pipe.say = say"
    )
    with _start(old_db.parent, code=code) as process:
        assert _hear(process, "port", "failed")[-1] == "port: [True, True]"
        assert process.stdin is not None
        process.stdin.close()


CRASH = "lambda *_, **__: os._exit(139)"


@pytest.mark.parametrize(
    ("code", "says"),
    [
        ("import semestra.main; semestra.main.create_app = lambda **_: 1 / 0", "upgrade_failed"),
        (f"import os, semestra.main; semestra.main.create_app = {CRASH}", None),
        (f"import os, alembic.ddl.impl as i; i.DefaultImpl.drop_table = {CRASH}", None),
    ],
    ids=["does not answer", "dies after the upgrade", "dies in the upgrade"],
)
def test_a_version_that_does_not_come_up_leaves_the_data_as_it_was(
    old_db: Path, code: str, says: str | None
) -> None:
    with _start(old_db.parent, code=code) as process:
        steps = _hear(process, "failed")
        assert process.wait(60) != 0
    assert steps[-1] == (f"failed: {says}" if says else steps[-1])
    # What the next start does first, of whichever version.
    upgrade.undo(old_db)
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == [("0122",)]
    assert _rows(old_db, "SELECT id FROM auth_sessions") == [("s1",)]


def test_the_process_ends_with_its_app_while_it_is_still_starting(old_db: Path) -> None:
    slow = "import time, alembic.command; alembic.command.upgrade = lambda *_: time.sleep(60)"
    with _start(old_db.parent, code=slow) as process:
        _hear_step(process, "upgrading")
        assert process.stdin is not None
        process.stdin.close()
        assert process.wait(10) == 0


def test_two_processes_never_open_the_data_together(old_db: Path) -> None:
    slow = "import time, alembic.command; alembic.command.upgrade = lambda *_: time.sleep(60)"
    before = _rows(old_db, "SELECT count(*) FROM sqlite_master")
    with _start(old_db.parent, code=slow) as first:
        _hear_step(first, "upgrading")
        with _start(old_db.parent, code="semestra.desktop.WAIT_SECONDS = 0") as second:
            assert _hear(second, "failed", "port") == ["starting", "failed: in_use"]
        first.kill()
    assert _rows(old_db, "SELECT count(*) FROM sqlite_master") == before
    # The system let go of the data with the first one.
    with _start(old_db.parent) as third:
        assert _hear(third, "failed", "port")[-1].startswith("port")
        third.kill()


def test_a_full_disk_is_not_the_versions_fault(old_db: Path) -> None:
    full = (
        "import errno, alembic.command\n"
        "def full(*_):\n"
        "    raise RuntimeError from OSError(errno.ENOSPC, 'full')\n"
        "alembic.command.upgrade = full"
    )
    with _start(old_db.parent, code=full) as process:
        assert _hear(process, "failed")[-1] == "failed: disk_full"
    assert not upgrade.undo(old_db)
    assert _rows(old_db, "SELECT version_num FROM alembic_version") == [("0122",)]


def _hear_step(process: subprocess.Popen[str], step: str) -> None:
    assert process.stdout is not None
    for line in process.stdout:
        if json.loads(line).get("status") == step:
            return
    raise AssertionError(step)
