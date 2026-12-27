"""API keys and LMS sign-ins in a backup, sealed with its password (M13 §2.1)."""

import io
import json
import zipfile
from collections.abc import Awaitable, Callable
from typing import Any

import anyio
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select

from semestra.core.config import Settings
from semestra.core.jobs import CoreJob
from semestra.core.security import decrypt, encrypt
from semestra.modules.ai.models import AiProvider
from semestra.modules.lms.models import LmsConnection
from semestra.modules.portability import credentials
from semestra.modules.portability.models import PortabilityArchive
from semestra.testing import Clock, MakeUser, UserHandle, direct_session


@pytest.fixture(autouse=True)
def _renews_sign_ins(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:  # pyright: ignore[reportUnusedFunction]
    monkeypatch.setattr(app.state.settings, "lms_canvas_sign_in", True)


LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]
RunJobs = Callable[[], Awaitable[None]]

PASSWORD = "gates and flip-flops"
KEY = "sk-very-secret-key-123"
LMS = {
    "access_token": "canvas-access-secret",
    "refresh_token": "canvas-refresh-secret",
    "client_id": "app",
    "client_secret": "canvas-client-secret",
    "expires_at": "2026-12-27T12:00:00+00:00",
    "issued": False,
}


def _connect(app: FastAPI, user: UserHandle) -> None:
    settings: Settings = app.state.settings
    with direct_session(app) as db:
        for name, key in (("With a key", KEY), ("Local", None)):
            db.add(
                AiProvider(
                    user_id=user.id,
                    kind="openai_compatible",
                    display_name=name,
                    base_url="https://ai.example.com/v1",
                    api_key_encrypted=encrypt(settings, key) if key else None,
                )
            )
        db.add(
            LmsConnection(
                user_id=user.id,
                provider="canvas",
                display_name="Quercus",
                config_json={"base_url": "https://q.example.edu"},
                credentials_encrypted=f"v1:{encrypt(settings, json.dumps(LMS))}",
            )
        )
        db.commit()


async def _export(client: AsyncClient, run_jobs: RunJobs, password: str = PASSWORD) -> bytes:
    started = await client.post("/me/exports", json={"credentials_password": password})
    assert started.status_code == 200, started.text
    assert started.json()["include_credentials"] is True
    await run_jobs()
    [ready] = [
        e
        for e in (await client.get("/me/exports")).json()["items"]
        if e["id"] == started.json()["id"]
    ]
    return (await client.get(f"/me/exports/{ready['id']}/download")).content


async def _upload(client: AsyncClient, archive: bytes) -> dict[str, Any]:
    response = await client.post(
        "/me/imports", files={"file": ("backup.zip", archive, "application/zip")}
    )
    assert response.status_code == 200, response.text
    return response.json()


async def _start(client: AsyncClient, upload_id: str, **body: Any) -> Any:
    return await client.post(
        f"/me/imports/{upload_id}:start",
        json={"mode": "merge", "include_preferences": True, **body},
    )


def _restored(app: FastAPI, user: UserHandle) -> tuple[dict[str, AiProvider], LmsConnection]:
    with direct_session(app) as db:
        providers = db.scalars(select(AiProvider).where(AiProvider.user_id == user.id)).all()
        [connection] = db.scalars(select(LmsConnection).where(LmsConnection.user_id == user.id))
        db.expunge_all()
    return {p.display_name: p for p in providers}, connection


async def test_credentials_come_back_with_the_password(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs, run_jobs: RunJobs
):
    alice, bob = await make_user(email="a@example.com"), await make_user(email="b@example.com")
    _connect(app, alice)
    await login_as(client, alice)
    archive = await _export(client, run_jobs)

    # Nothing readable in the file, and the password kept nowhere.
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        blob = b"".join(z.read(n) for n in z.namelist())
    for secret in (KEY, PASSWORD, *(v for k, v in LMS.items() if "secret" in str(v))):
        assert str(secret).encode() not in blob
    with direct_session(app) as db:
        kept = [str(j.payload) for j in db.scalars(select(CoreJob))]
        kept += [str(vars(a)) for a in db.scalars(select(PortabilityArchive))]
    assert PASSWORD not in "".join(kept)

    await login_as(client, bob)
    upload = await _upload(client, archive)
    assert upload["preview"]["include_credentials"] is True
    wrong = await _start(client, upload["id"], credentials_password="not the password")
    assert wrong.json()["error"]["code"] == "portability.wrong_password"
    assert (await client.get(f"/me/imports/{upload['id']}")).json()["status"] == "uploaded"
    assert (await _start(client, upload["id"], credentials_password=PASSWORD)).status_code == 200
    await run_jobs()

    settings: Settings = app.state.settings
    providers, connection = _restored(app, bob)
    with_key = providers["With a key"]
    assert with_key.api_key_encrypted is not None
    assert decrypt(settings, with_key.api_key_encrypted) == KEY
    assert (with_key.enabled, with_key.key_hint) == (True, "sk-…-123")
    assert providers["Local"].enabled is True
    assert (connection.status, connection.last_error_code) == ("connected", None)
    assert connection.credentials_hint_json == {"method": "sign_in"}
    sealed = (connection.credentials_encrypted or "").removeprefix("v1:")
    assert json.loads(decrypt(settings, sealed)) == LMS
    with direct_session(app) as db:
        row = db.get(PortabilityArchive, upload["id"])
        assert row is not None
        assert (row.status, row.sealed_credentials, row.opened_credentials) == (
            "imported",
            None,
            None,
        )


async def test_without_the_password_everything_else_comes_back(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs, run_jobs: RunJobs
):
    alice, bob = await make_user(email="a@example.com"), await make_user(email="b@example.com")
    _connect(app, alice)
    await login_as(client, alice)
    archive = await _export(client, run_jobs)
    await login_as(client, bob)
    upload = await _upload(client, archive)
    assert (await _start(client, upload["id"])).status_code == 200
    await run_jobs()
    providers, connection = _restored(app, bob)
    assert (providers["With a key"].enabled, providers["With a key"].api_key_encrypted) == (
        False,
        None,
    )
    assert (connection.last_error_code, connection.credentials_encrypted) == (
        "lms.credentials_missing",
        None,
    )


async def test_exporting_credentials_asks_who_it_is(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    clock: Clock,
):
    user = await make_user()
    _connect(app, user)
    await login_as(client, user)
    clock.advance(minutes=11)
    refused = await client.post("/me/exports", json={"credentials_password": PASSWORD})
    assert refused.json()["error"]["code"] == "auth.reauth_required"
    assert (await client.post("/me/exports", json={})).status_code == 200


async def test_a_weak_password_or_nothing_to_seal_is_refused(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    user = await make_user()
    await login_as(client, user)
    nothing = await client.post("/me/exports", json={"credentials_password": PASSWORD})
    assert nothing.json()["error"]["code"] == "portability.no_credentials"
    _connect(app, user)
    weak = await client.post("/me/exports", json={"credentials_password": "short"})
    assert weak.json()["error"]["code"] == "auth.weak_password"


async def test_a_running_backup_without_credentials_does_not_stand_in(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    user = await make_user()
    _connect(app, user)
    await login_as(client, user)
    plain = (await client.post("/me/exports", json={})).json()
    sealed = (await client.post("/me/exports", json={"credentials_password": PASSWORD})).json()
    assert sealed["include_credentials"] is True
    assert (await client.post("/me/exports", json={})).json()["id"] == plain["id"]


def _rewritten(archive: bytes, change: Callable[[str, bytes], bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(archive)) as old, zipfile.ZipFile(out, "w") as new:
        for name in old.namelist():
            new.writestr(name, change(name, old.read(name)))
    return out.getvalue()


async def test_a_backup_pointed_elsewhere_gives_up_no_secret(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs, run_jobs: RunJobs
):
    """The addresses are not sealed: someone who had the file may have changed them."""
    alice, bob = await make_user(email="a@example.com"), await make_user(email="b@example.com")
    _connect(app, alice)
    await login_as(client, alice)
    archive = _rewritten(
        await _export(client, run_jobs),
        lambda name, data: data.replace(b"ai.example.com", b"evil.example.net").replace(
            b"q.example.edu", b"evil.example.net"
        ),
    )
    await login_as(client, bob)
    upload = await _upload(client, archive)
    assert (await _start(client, upload["id"], credentials_password=PASSWORD)).status_code == 200
    await run_jobs()
    providers, connection = _restored(app, bob)
    provider = providers["With a key"]
    assert provider.base_url == "https://evil.example.net/v1"
    assert (provider.enabled, provider.api_key_encrypted) == (False, None)
    assert connection.config_json == {"base_url": "https://evil.example.net"}
    assert (connection.last_error_code, connection.credentials_encrypted) == (
        "lms.credentials_missing",
        None,
    )


async def test_a_sign_in_this_server_cannot_renew_is_left_out(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    run_jobs: RunJobs,
    monkeypatch: pytest.MonkeyPatch,
):
    alice, bob = await make_user(email="a@example.com"), await make_user(email="b@example.com")
    _connect(app, alice)
    await login_as(client, alice)
    archive = await _export(client, run_jobs)
    monkeypatch.setattr(app.state.settings, "lms_canvas_sign_in", False)
    await login_as(client, bob)
    upload = await _upload(client, archive)
    assert (await _start(client, upload["id"], credentials_password=PASSWORD)).status_code == 200
    await run_jobs()
    providers, connection = _restored(app, bob)
    assert providers["With a key"].api_key_encrypted is not None
    assert (connection.last_error_code, connection.credentials_encrypted) == (
        "lms.credentials_missing",
        None,
    )


async def test_one_key_is_derived_at_a_time(monkeypatch: pytest.MonkeyPatch):
    running = most = 0
    derive = credentials._key  # pyright: ignore[reportPrivateUsage]

    def counted(password: str, salt: bytes) -> bytes:
        nonlocal running, most
        running += 1
        most = max(most, running)
        try:
            return derive(password, salt)
        finally:
            running -= 1

    monkeypatch.setattr(credentials, "_key", counted)
    sealed = await credentials.seal({}, PASSWORD)
    async with anyio.create_task_group() as tasks:
        for _ in range(3):
            tasks.start_soon(credentials.seal, {}, PASSWORD)
            tasks.start_soon(credentials.open_sealed, sealed, PASSWORD)
    assert most == 1


async def test_a_damaged_entry_only_costs_the_credentials(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs, run_jobs: RunJobs
):
    alice, bob = await make_user(email="a@example.com"), await make_user(email="b@example.com")
    _connect(app, alice)
    await login_as(client, alice)
    archive = bytearray(await _export(client, run_jobs))
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        entry = z.getinfo("credentials.json")
    start = entry.header_offset + 30 + len(entry.filename)
    archive[start + entry.compress_size // 2] ^= 0xFF
    await login_as(client, bob)
    upload = await _upload(client, bytes(archive))
    refused = await _start(client, upload["id"], credentials_password=PASSWORD)
    assert refused.json()["error"]["code"] == "portability.credentials_damaged"
    assert (await _start(client, upload["id"])).status_code == 200
    await run_jobs()
    providers, _ = _restored(app, bob)
    assert set(providers) == {"With a key", "Local"}


@pytest.mark.parametrize("damage", ["salt", "nonce", "data", "all"])
async def test_damaged_credentials_are_refused_before_anything_is_replaced(
    app: FastAPI,
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    run_jobs: RunJobs,
    damage: str,
):
    user = await make_user()
    _connect(app, user)
    await login_as(client, user)
    archive = await _export(client, run_jobs)

    def change(name: str, data: bytes) -> bytes:
        if name != "credentials.json":
            return data
        return b"[]" if damage == "all" else json.dumps({**json.loads(data), damage: "?"}).encode()

    upload = await _upload(client, _rewritten(archive, change))
    refused = await _start(
        client,
        upload["id"],
        mode="replace",
        confirmation="Replace my data",
        credentials_password=PASSWORD,
    )
    assert refused.json()["error"]["code"] == "portability.credentials_damaged"
    assert len(_restored(app, user)[0]) == 2
