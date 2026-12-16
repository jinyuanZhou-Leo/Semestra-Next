import json
import os
import shutil
import sqlite3
import subprocess
import sys
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from semestra.cli import main as cli_main
from semestra.core.backup import BACKUP_INTERVAL_SECONDS, run_backup, seconds_until_due
from semestra.core.config import Settings
from semestra.core.observability import _scrub, init_sentry  # pyright: ignore[reportPrivateUsage]
from semestra.main import create_app


def _make_db(path: Path, value: str) -> None:
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE t (v TEXT)")
    conn.execute("INSERT INTO t VALUES (?)", (value,))
    conn.commit()
    conn.close()


@pytest.fixture
def web_dist(tmp_path: Path) -> Path:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>spa</title>")
    (dist / "assets" / "app-abc123.js").write_text("console.log(1)")
    (dist / "favicon.svg").write_text("<svg/>")
    (tmp_path / "secret.txt").write_text("outside")
    return dist


@pytest.fixture
async def web_client(settings: Settings, web_dist: Path) -> AsyncIterator[AsyncClient]:
    app = create_app(settings.model_copy(update={"serve_web": True, "web_dist_dir": web_dist}))
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app), base_url="http://test") as c,
    ):
        yield c


async def test_serve_web_api_routes_still_win(web_client: AsyncClient) -> None:
    r = await web_client.get("/healthz")
    assert r.json()["status"] == "ok"


async def test_serve_web_spa_fallback_for_html_navigation(web_client: AsyncClient) -> None:
    r = await web_client.get("/p/123/settings", headers={"accept": "text/html,*/*"})
    assert r.status_code == 200
    assert "<title>spa</title>" in r.text
    assert r.headers["cache-control"] == "no-cache"


async def test_serve_web_non_html_miss_is_json_404(web_client: AsyncClient) -> None:
    r = await web_client.get("/missing", headers={"accept": "application/json"})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "common.not_found"


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND"])
async def test_serve_web_unknown_path_is_a_404_for_every_method(
    web_client: AsyncClient, method: str
) -> None:
    r = await web_client.request(
        method, "/plugins/canvas-tab:install", headers={"accept": "text/html"}
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "common.not_found"
    assert "allow" not in r.headers


async def test_serve_web_a_wrong_method_on_an_api_path_is_still_a_405(
    web_client: AsyncClient,
) -> None:
    r = await web_client.post("/healthz")
    assert r.status_code == 405
    assert r.json()["error"]["code"] == "common.method_not_allowed"
    assert "GET" in r.headers["allow"]


async def test_serve_web_hashed_assets_are_immutable(web_client: AsyncClient) -> None:
    r = await web_client.get("/assets/app-abc123.js")
    assert r.status_code == 200
    assert "immutable" in r.headers["cache-control"]
    r = await web_client.get("/favicon.svg")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize(
    "path", ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt"]
)
async def test_serve_web_blocks_path_traversal(web_client: AsyncClient, path: str) -> None:
    r = await web_client.get(path, headers={"accept": "application/json"})
    assert "outside" not in r.text


def test_serve_web_requires_built_files(settings: Settings, tmp_path: Path) -> None:
    broken = settings.model_copy(update={"serve_web": True, "web_dist_dir": tmp_path / "nope"})
    with pytest.raises(RuntimeError, match=r"index\.html"):
        create_app(broken)


def test_run_backup_snapshots_and_prunes(settings: Settings, tmp_path: Path) -> None:
    db = tmp_path / "test.db"
    _make_db(db, "hello")
    (settings.storage_local_root / "users" / "u1").mkdir(parents=True, exist_ok=True)
    (settings.storage_local_root / "users" / "u1" / "file.bin").write_bytes(b"abc")
    cfg = settings.model_copy(update={"backup_keep": 2, "storage_local_root": tmp_path / "st"})
    (tmp_path / "st" / "users" / "u1").mkdir(parents=True)
    (tmp_path / "st" / "users" / "u1" / "file.bin").write_bytes(b"abc")
    dest = tmp_path / "backups"

    for i in range(3):
        (created,) = run_backup(cfg, dest)
        # distinct timestamps without sleeping
        created.rename(created.with_name(f"semestra-2026010{i}T000000Z.sqlite"))

    snapshots = sorted((dest / "db").glob("semestra-*.sqlite"))
    assert len(snapshots) == 2
    with sqlite3.connect(snapshots[-1]) as conn:
        assert conn.execute("SELECT v FROM t").fetchone() == ("hello",)
    assert (dest / "storage" / "users" / "u1" / "file.bin").read_bytes() == b"abc"


def test_storage_mirror_lets_removed_files_go_with_the_last_snapshot(tmp_path: Path) -> None:
    from semestra.core.backup import _mirror_storage  # pyright: ignore[reportPrivateUsage]

    src, dest, removed = tmp_path / "st", tmp_path / "mirror", tmp_path / "removed"
    (src / "users" / "gone").mkdir(parents=True)
    (src / "users" / "gone" / "f").write_bytes(b"1")
    (src / "users" / "kept").mkdir(parents=True)
    (src / "users" / "kept" / "f").write_bytes(b"2")
    _mirror_storage(src, dest, removed, "20260101T000000Z", "20260101T000000Z")
    assert (dest / "users" / "gone" / "f").exists()

    shutil.rmtree(src / "users" / "gone")  # the account was deleted
    _mirror_storage(src, dest, removed, "20260102T000000Z", "20260101T000000Z")
    assert not (dest / "users" / "gone").exists()
    assert (dest / "users" / "kept" / "f").read_bytes() == b"2"
    # An older snapshot still knows the file, so it is kept aside...
    assert (removed / "20260102T000000Z" / "users" / "gone" / "f").exists()
    # ...until the oldest snapshot was taken after it was removed.
    _mirror_storage(src, dest, removed, "20260109T000000Z", "20260102T000000Z")
    assert not (removed / "20260102T000000Z").exists()


def test_run_backup_db_only_skips_storage(settings: Settings, tmp_path: Path) -> None:
    _make_db(tmp_path / "test.db", "x")
    storage = tmp_path / "st"
    storage.mkdir()
    (storage / "f").write_bytes(b"1")
    cfg = settings.model_copy(update={"storage_local_root": storage})
    run_backup(cfg, tmp_path / "out", include_storage=False)
    assert not (tmp_path / "out" / "storage").exists()


def test_seconds_until_due(settings: Settings, tmp_path: Path) -> None:
    cfg = settings.model_copy(update={"backup_dir": str(tmp_path / "b")})
    assert seconds_until_due(cfg) == 0
    (tmp_path / "b" / "db").mkdir(parents=True)
    snap = tmp_path / "b" / "db" / "semestra-x.sqlite"
    snap.write_bytes(b"")
    now = snap.stat().st_mtime + 3600
    assert seconds_until_due(cfg, now=now) == pytest.approx(BACKUP_INTERVAL_SECONDS - 3600)
    assert seconds_until_due(cfg, now=now + 2 * BACKUP_INTERVAL_SECONDS) == 0


def test_cli_backup(
    settings: Settings,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _make_db(tmp_path / "cli.db", "x")
    monkeypatch.setenv("SEMESTRA_DATABASE_URL", f"sqlite:///{tmp_path / 'cli.db'}")
    monkeypatch.setenv("SEMESTRA_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SEMESTRA_STORAGE_LOCAL_ROOT", str(tmp_path / "none"))
    from semestra.core.config import get_settings

    get_settings.cache_clear()
    try:
        cli_main(["backup", str(tmp_path / "out")])
    finally:
        get_settings.cache_clear()
    printed = capsys.readouterr().out.strip().splitlines()
    assert len(printed) == 1
    assert os.path.exists(printed[0])


def test_sentry_disabled_without_dsn(settings: Settings) -> None:
    assert init_sentry(settings) is False


def test_sentry_starts_and_sends_no_user(tmp_path: Path) -> None:
    """The options are the SDK's current ones, and an error goes out without who caused it.
    Runs in its own process: Sentry's client is global."""
    code = """
import json, sentry_sdk
from sentry_sdk.transport import Transport
from semestra.core.config import Settings
from semestra.core.observability import init_sentry

sent = []
class Keep(Transport):
    def capture_envelope(self, envelope):
        sent.extend(item.payload.json for item in envelope.items if item.payload.json)

assert init_sentry(Settings(sentry_dsn="https://key@example.invalid/1"))
sentry_sdk.get_client().transport = Keep(sentry_sdk.get_client().options)
sentry_sdk.set_user({"id": "u", "email": "a@b.c"})
try:
    raise RuntimeError("boom")
except RuntimeError as exc:
    sentry_sdk.capture_exception(exc)
sentry_sdk.flush()
print(json.dumps(sent))
"""
    env = {**os.environ, "SEMESTRA_DATA_DIR": str(tmp_path)}
    out = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True
    ).stdout
    events = [e for e in json.loads(out) if "exception" in e]
    assert len(events) == 1
    assert "user" not in events[0]


def test_sentry_scrub_drops_request_content_and_user() -> None:
    event = {
        "request": {"url": "https://x/y", "data": {"password": "p"}, "cookies": {"s": "1"}},
        "user": {"id": "u"},
        "exception": {"values": []},
    }
    out = _scrub(event, {})
    assert out["request"] == {"url": "https://x/y"}
    assert "user" not in out
    assert "exception" in out


def test_settings_read_generated_secrets_file(tmp_path: Path) -> None:
    """Processes started with `docker exec` skip the entrypoint but must still find the keys."""
    (tmp_path / "secrets.env").write_text(
        f"SEMESTRA_SECRET_KEY=from-file\nSEMESTRA_ENCRYPTION_KEY={_FERNET_KEY}\n"
    )
    env = {"PATH": os.environ["PATH"], "SEMESTRA_ENV": "prod", "SEMESTRA_DATA_DIR": str(tmp_path)}
    code = (
        "from semestra.core.config import Settings; s = Settings();"
        "print(s.secret_key, s.encryption_key)"
    )
    out = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=True,
    )
    assert out.stdout.split() == ["from-file", _FERNET_KEY]


_FERNET_KEY = "x" * 43 + "="  # 32 bytes, ends in "=" like every generated key
_ENTRYPOINT = Path(__file__).resolve().parents[3] / "deploy" / "docker" / "entrypoint.sh"


@pytest.mark.skipif(not _ENTRYPOINT.exists(), reason="needs the repository checkout")
def test_entrypoint_generated_keys_reach_the_server(tmp_path: Path) -> None:
    """The server process must get the generated Fernet key intact, trailing "=" included."""
    env = {
        "PATH": f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}",
        "SEMESTRA_ENV": "prod",
        "SEMESTRA_DATA_DIR": str(tmp_path / "data"),
        "SEMESTRA_AUTO_SECRETS": "true",
        "SEMESTRA_SKIP_MIGRATIONS": "true",
        # Left empty as in deploy/.env.example: must not hide the generated keys.
        "SEMESTRA_SECRET_KEY": "",
        "SEMESTRA_ENCRYPTION_KEY": "",
    }
    code = (
        "from cryptography.fernet import Fernet; from semestra.core.config import Settings;"
        "s = Settings(); print(Fernet(s.encryption_key.encode()).decrypt("
        "Fernet(s.encryption_key.encode()).encrypt(b'ok')).decode())"
    )
    run = [shutil.which("sh") or "/bin/sh", str(_ENTRYPOINT), sys.executable, "-c", code]
    for _ in range(2):  # first start generates secrets.env, the second reuses it
        out = subprocess.run(  # noqa: S603
            run, env=env, cwd=tmp_path, capture_output=True, text=True, check=True
        )
        assert out.stdout.strip() == "ok"


def test_invalid_encryption_key_fails_at_startup_without_echoing_it() -> None:
    with pytest.raises(ValueError, match="not a Fernet key") as err:
        Settings(encryption_key="not-a-key-abc=")  # pyright: ignore[reportCallIssue]
    assert "not-a-key-abc" not in str(err.value)
    Settings(encryption_key=_FERNET_KEY)  # pyright: ignore[reportCallIssue]


@pytest.mark.parametrize(
    ("configured", "used"),
    [
        ("sqlite+aiosqlite:////data/semestra.db", "sqlite:////data/semestra.db"),
        ("  SQLite+AioSQLite:///./data/semestra.db \n", "sqlite:///./data/semestra.db"),
        ("sqlite:////data/semestra.db", "sqlite:////data/semestra.db"),
    ],
)
def test_old_asynchronous_database_urls_keep_working(
    monkeypatch: pytest.MonkeyPatch, configured: str, used: str
) -> None:
    # Self-hosted `.env` files written for earlier versions name the asynchronous driver.
    monkeypatch.setenv("SEMESTRA_DATABASE_URL", configured)
    assert Settings().database_url == used
