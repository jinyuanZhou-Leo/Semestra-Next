import gzip
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from semestra.cli import main as cli_main
from semestra.core.backup import BACKUP_INTERVAL_SECONDS, run_backup, seconds_until_due
from semestra.core.config import Settings
from semestra.core.observability import (  # pyright: ignore[reportPrivateUsage]
    _sample,
    _scrub,
    init_sentry,
    traces_sample_rate,
)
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
    ("url", "name"),
    [("/assets/app-abc123.js", "assets/app-abc123.js"), ("/p/deep/link", "index.html")],
)
async def test_serve_web_sends_the_compressed_copy_to_a_browser_that_takes_it(
    web_client: AsyncClient, web_dist: Path, url: str, name: str
) -> None:
    content = (web_dist / name).read_bytes()
    (web_dist / f"{name}.gz").write_bytes(gzip.compress(content))
    packed, plain = [
        await web_client.get(url, headers={"accept": "text/html", "accept-encoding": encoding})
        for encoding in ("gzip", "identity")
    ]
    assert packed.headers["content-encoding"] == "gzip"
    assert "content-encoding" not in plain.headers
    assert packed.content == plain.content == content
    for answer in (packed, plain):
        assert "Accept-Encoding" in answer.headers["vary"]
    assert packed.headers["etag"] != plain.headers["etag"]
    for header in ("content-type", "cache-control"):
        assert packed.headers[header] == plain.headers[header]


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


def test_a_failed_snapshot_leaves_nothing_behind(settings: Settings, tmp_path: Path) -> None:
    (tmp_path / "test.db").write_bytes(b"not a database" * 100)
    dest = tmp_path / "backups"
    with pytest.raises(sqlite3.DatabaseError):
        run_backup(settings, dest, include_storage=False)
    assert list((dest / "db").iterdir()) == []


def test_run_backup_clears_what_killed_backups_left(settings: Settings, tmp_path: Path) -> None:
    _make_db(tmp_path / "test.db", "hello")
    db_dir = tmp_path / "backups" / "db"
    db_dir.mkdir(parents=True)
    old = time.time() - 2 * BACKUP_INTERVAL_SECONDS
    left = ["semestra-20260101T000000Z.sqlite.partial"]
    left.append(f"{left[0]}-journal")
    other = ["semestra-mine.sqlite.partial", "other-20260101T000000Z.sqlite.partial"]
    for name in left + other:
        (db_dir / name).write_bytes(b"x")
        os.utime(db_dir / name, (old, old))
    # Recent enough to be one another process (`semestra backup`) is writing right now.
    running = "semestra-20260102T000000Z.sqlite.partial"
    (db_dir / running).write_bytes(b"x")

    (created,) = run_backup(settings, tmp_path / "backups", include_storage=False)

    assert sorted(p.name for p in db_dir.iterdir()) == sorted([created.name, running, *other])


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

sent, outgoing = [], []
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
    assert out["request"] == {}  # the URL too: it can carry a feed token
    assert "user" not in out
    assert "exception" in out


# Runs in a process of its own (Sentry's client is global). Everything the app would send goes to
# `sent`; `SECRET` stands for what must never be in it (the test builds it, so that it is not in
# this source, which Sentry would attach to a stack frame).
_SENTRY_SCENARIO = """
import asyncio, json, os, sys
import httpx, sentry_sdk, structlog
from pydantic import BaseModel
from sqlalchemy import text
from sentry_sdk.transport import Transport
from semestra.core.config import Settings
from semestra.core.context import db_thread, system_ctx
from semestra.core.errors import AppError
from semestra.core.jobs import JobCtx, enqueue, job_handler
from semestra.core.observability import init_sentry
from semestra.main import create_app
from semestra.modules.auth.models import AuthUser

SECRET = os.environ["TEST_SECRET"]
sent, outgoing = [], []
class Keep(Transport):
    def capture_envelope(self, envelope):
        sent.append({"headers": envelope.headers, "items": [
            {"type": i.headers["type"], "payload": i.payload.json} for i in envelope.items]})

class Empty(BaseModel):
    pass

@job_handler("test.sentry")
async def run(ctx: JobCtx, payload: Empty) -> Empty:
    await ctx.run(lambda c: c.db.execute(text("SELECT 1")))
    def answer(request):
        outgoing.extend(request.headers.keys())
        return httpx.Response(200)
    mock = httpx.MockTransport(answer)
    async with httpx.AsyncClient(transport=mock) as http:
        await http.get(f"https://canvas.example.edu/api/{SECRET}?access_token={SECRET}")
    with sentry_sdk.start_span(name="chat", attributes={"gen_ai.request.messages": SECRET}):
        pass
    return Empty()

class Model(BaseModel):
    number: int

async def main():
    log = structlog.get_logger()
    app = create_app(Settings())
    sentry_sdk.get_client().transport = Keep(sentry_sdk.get_client().options)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app), base_url="http://test"
        ) as client:
            headers = {"sentry-trace": "0123456789abcdef0123456789abcdef-0123456789abcdef-1"}
            for path in [f"/feeds/{SECRET}.ics?t={SECRET}", f"/nope/{SECRET}", "/healthz",
                         "/events/stream"]:
                await client.get(path, headers=headers)
        now = app.state.now()
        user = AuthUser(email="s@example.com", email_verified_at=now, display_name="S",
                        created_at=now, updated_at=now)
        def insert():
            with app.state.session_factory() as db:
                db.add(user)
                db.commit()
        await db_thread(app.state, insert)
        async with system_ctx(app.state, user.id) as ctx:
            await ctx.run(lambda c: enqueue(c, "test.sentry", Empty()))
            await ctx.commit()
        await app.state.jobs.run_until_idle()  # also the idle polling after the job
        try:
            raise RuntimeError("boom")
        except RuntimeError as exc:
            log.exception("t_dup", kind="k", note=SECRET)
            sentry_sdk.capture_exception(exc)  # what an integration does with the same error
        log.error("t_message", capability="c", note=SECRET)
        try:
            raise AppError("x.y", 404)
        except AppError:
            log.exception("t_expected")
        try:
            Model(number=SECRET)
        except ValueError:
            log.exception("t_validation")
        def bad_insert():
            with app.state.session_factory() as db:
                db.execute(text("INSERT INTO auth_users (id, email) VALUES (:i, 'x')"),
                           {"i": SECRET})
        try:
            await db_thread(app.state, bad_insert)
        except Exception:
            log.exception("t_sql")
    sentry_sdk.flush()
    print(json.dumps({"sent": sent, "outgoing": outgoing}, default=str))

asyncio.run(main())
"""


def _sentry_run(settings: Settings, secret: str, tmp_path: Path) -> dict[str, Any]:
    env = {
        **os.environ,
        "SEMESTRA_ENV": "test",
        "SEMESTRA_DATA_DIR": str(tmp_path),
        "SEMESTRA_DATABASE_URL": settings.database_url,
        "SEMESTRA_STORAGE_LOCAL_ROOT": str(tmp_path / "storage"),
        "SEMESTRA_SENTRY_DSN": "https://key@example.invalid/1",
        "SEMESTRA_SENTRY_TRACES_SAMPLE_RATE": "1",
        "SEMESTRA_JOBS_AUTOSTART": "false",
        "SEMESTRA_AI_WARM_UP": "false",
        "TEST_SECRET": secret,
    }
    run = subprocess.run(  # noqa: S603
        [sys.executable, "-c", _SENTRY_SCENARIO],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(run.stdout.splitlines()[-1])


def test_sentry_sends_errors_and_traces_without_user_data(
    settings: Settings, tmp_path: Path
) -> None:
    secret = "tok" + "en-" + "7f3a9c"
    run = _sentry_run(settings, secret, tmp_path)
    sent: list[dict[str, Any]] = run["sent"]
    # The LMS and model providers are not told about our traces.
    assert not {"sentry-trace", "baggage"} & set(run["outgoing"])
    assert secret not in json.dumps(sent)  # anywhere: headers, events, spans, attributes
    events = [i["payload"] for e in sent for i in e["items"] if i["type"] == "event"]
    spans = [
        s for e in sent for i in e["items"] if i["type"] == "span" for s in i["payload"]["items"]
    ]

    def tagged(name: str) -> list[dict[str, Any]]:
        return [e for e in events if (e.get("tags") or {}).get("log_event") == name]

    # Errors logged through structlog arrive, once even when an integration saw them too.
    [dup] = tagged("t_dup")
    assert dup["exception"]["values"][0]["value"] == "boom"
    assert dup["tags"]["kind"] == "k"
    assert "note" not in dup["tags"]
    [message] = tagged("t_message")
    assert message["message"] == "t_message"
    assert message["tags"]["capability"] == "c"
    assert tagged("t_expected") == []  # an AppError below 500 is an answer, not a fault
    # No rejected input, bound SQL values, URLs, user, breadcrumbs or headers.
    [validation] = tagged("t_validation")
    assert "input_value=<removed>" in validation["exception"]["values"][0]["value"]
    [sql] = tagged("t_sql")
    assert "[parameters: removed]" in sql["exception"]["values"][-1]["value"]
    for event in events:
        assert "user" not in event
        assert "breadcrumbs" not in event
        assert "url" not in (event.get("request") or {})

    # Traces: requests by route, jobs by kind; no polling, health checks or event streams.
    def val(span: dict[str, Any], key: str) -> Any:
        return (span["attributes"].get(key) or {}).get("value")

    roots = {s["name"] for s in spans if s["is_segment"]}
    assert roots == {"/feeds/{token}.ics", "GET <unmatched>", "job test.sentry"}
    job = next(s for s in spans if s["name"] == "job test.sentry")
    children = [s for s in spans if s.get("parent_span_id") == job["span_id"] and s != job]
    assert any(val(s, "sentry.op") == "db" for s in children)
    [client] = [s for s in spans if val(s, "sentry.op") == "http.client"]
    assert client["name"] == "GET canvas.example.edu"
    assert not [s for s in spans if any("messages" in k for k in s["attributes"])]
    feed = next(s for s in spans if s["name"] == "/feeds/{token}.ics")
    assert val(feed, "http.response.status_code") == 404
    assert not [k for s in spans for k in s["attributes"] if k.startswith(("url.", "http.query"))]
    assert all(
        e["headers"].get("trace", {}).get("release", "semestra@").startswith("semestra@")
        for e in sent
    )


def test_sentry_trace_rate_is_zero_unless_set() -> None:
    assert traces_sample_rate(Settings(env="dev")) == 0
    assert traces_sample_rate(Settings(env="prod", secret_key="s", encryption_key=_FERNET_KEY)) == 0
    assert traces_sample_rate(Settings(env="dev", sentry_traces_sample_rate=0.5)) == 0.5


@pytest.mark.parametrize(
    ("follow_parent", "parent_sampled", "expected"),
    [(True, True, 1.0), (True, False, 0.0), (True, None, 0.25), (False, True, 0.25)],
)
def test_sentry_follows_a_sampling_decision_only_when_the_frontend_is_served_here(
    follow_parent: bool, parent_sampled: bool | None, expected: float
) -> None:
    sample = _sample(0.25, follow_parent)
    context = {"transaction_context": {"op": "http.server"}, "parent_sampled": parent_sampled}
    assert sample(context) == expected


async def test_cors_allows_the_sentry_trace_headers(client: AsyncClient) -> None:
    r = await client.options(
        "/healthz",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "sentry-trace, baggage",
        },
    )
    assert r.status_code == 200
    allowed = {h.strip() for h in r.headers["access-control-allow-headers"].split(",")}
    assert {"sentry-trace", "baggage"} <= allowed


def test_settings_read_generated_secrets_file(tmp_path: Path) -> None:
    """Processes started with `docker exec` skip the entrypoint but must still find the keys."""
    (tmp_path / "secrets.env").write_text(
        f"SEMESTRA_SECRET_KEY=from-file\nSEMESTRA_ENCRYPTION_KEY={_FERNET_KEY}\n"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith("SEMESTRA_")}
    env |= {"SEMESTRA_ENV": "prod", "SEMESTRA_DATA_DIR": str(tmp_path)}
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
