"""Devices that sync a Program's to-do lists (M05 §11): their passwords, sign-in and setup."""

import hashlib
import plistlib
import secrets
import uuid
from datetime import timedelta
from urllib.parse import urlsplit

from cryptography.fernet import InvalidToken
from sqlalchemy import delete, select

from semestra.core import bridge
from semestra.core.context import AnyCtx, SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.jobs import periodic
from semestra.core.security import decrypt, encrypt, seal_for, unseal_within
from semestra.modules.academics import service as academics
from semestra.modules.caldav import digest
from semestra.modules.caldav.models import CaldavConnection
from semestra.modules.caldav.schemas import (
    CaldavConnectionOut,
    CaldavConnections,
    CaldavNewConnection,
    CaldavSetupLink,
)
from semestra.modules.notifications import service as notifications

ROOT = "/caldav/"
PRINCIPAL = f"{ROOT}principal/"
HOME = f"{ROOT}lists/"
SETUP_SECONDS = 15 * 60
# A request is recorded at most this often: a device polls every few minutes, and each write
# waits for SQLite's one writer.
SEEN_EVERY = timedelta(minutes=10)
# A connection no device has signed in with is removed after this long: long enough to type the
# details in by hand, short enough that "Connect a device" pressed and abandoned leaves nothing.
UNUSED_KEPT = timedelta(days=1)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _require_available(ctx: AnyCtx) -> None:
    if not ctx.settings.caldav:
        raise AppError("caldav.unavailable", 404)


def server_url(ctx: SyncCtx) -> str:
    return f"{ctx.settings.public_api_origin.rstrip('/')}{ROOT}"


def _out(row: CaldavConnection) -> CaldavConnectionOut:
    return CaldavConnectionOut(
        id=row.id,
        program_id=row.program_id,
        client=row.client,  # pyright: ignore[reportArgumentType]
        last_seen_at=row.last_seen_at,
        created_at=row.created_at,
    )


def list_connections(ctx: SyncCtx, program_id: str) -> CaldavConnections:
    academics.get_program_row(ctx, program_id)
    rows = ctx.db.scalars(
        select(CaldavConnection)
        .where(CaldavConnection.user_id == ctx.user_id, CaldavConnection.program_id == program_id)
        .order_by(CaldavConnection.created_at, CaldavConnection.id)
    )
    assert ctx.user is not None
    reminders = bridge.call_async(ctx, notifications.settings_of).task_reminder != "off"
    return CaldavConnections(
        available=ctx.settings.caldav,
        server_url=server_url(ctx),
        username=ctx.user.email,
        items=[_out(r) for r in rows] if ctx.settings.caldav else [],
        task_notifications=reminders and bridge.call_async(ctx, notifications.has_devices),
    )


def create_connection(ctx: SyncCtx, program_id: str) -> CaldavNewConnection:
    _require_available(ctx)
    academics.get_program_row(ctx, program_id)
    token = secrets.token_urlsafe(24)
    row = CaldavConnection(id=new_id(), user_id=ctx.user_id, program_id=program_id)
    _set_password(ctx, row, token)
    ctx.db.add(row)
    ctx.db.flush()
    _announce(ctx, row)
    return CaldavNewConnection(
        **_out(row).model_dump(), password=token, setup=_setup_link(ctx, row, token)
    )


def reset_connection(ctx: SyncCtx, connection_id: str) -> CaldavNewConnection:
    """A new password for a device being set up again; the old one stops working at once."""
    _require_available(ctx)
    row = _own(ctx, connection_id)
    token = secrets.token_urlsafe(24)
    _set_password(ctx, row, token)
    row.client, row.last_seen_at = None, None
    ctx.db.flush()
    _announce(ctx, row)
    return CaldavNewConnection(
        **_out(row).model_dump(), password=token, setup=_setup_link(ctx, row, token)
    )


def _set_password(ctx: SyncCtx, row: CaldavConnection, token: str) -> None:
    """The device signs in as the account's email (what setup shows it) with `token`."""
    assert ctx.user is not None
    row.token_hash = _hash(token)
    row.username = ctx.user.email
    # Encrypted: HA1 is all Digest needs to sign in, so the database alone must not hold it.
    row.digest_ha1 = encrypt(ctx.settings, digest.ha1(ctx.user.email, token))
    row.created_at = ctx.now


def _own(ctx: SyncCtx, connection_id: str) -> CaldavConnection:
    row = ctx.db.get(CaldavConnection, connection_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("connection", connection_id)
    return row


def delete_connection(ctx: SyncCtx, connection_id: str) -> None:
    """The device stops syncing; what it has stays on it."""
    row = _own(ctx, connection_id)
    ctx.db.delete(row)
    ctx.db.flush()
    _announce(ctx, row)


def _announce(ctx: AnyCtx, row: CaldavConnection) -> None:
    events.publish(
        ctx, "caldav.connection.changed", {"connection_id": row.id, "program_id": row.program_id}
    )


def _setup_link(ctx: SyncCtx, row: CaldavConnection, password: str) -> CaldavSetupLink:
    """Good for 15 minutes; it carries the connection id and password, encrypted (the server
    keeps no copy of the password to put in the profile)."""
    code = seal_for(ctx.settings, f"{row.id}\n{password}", ctx.now)
    origin = ctx.settings.public_api_origin.rstrip("/")
    return CaldavSetupLink(
        url=f"{origin}/caldav-setup/{code}.mobileconfig",
        expires_at=ctx.now + timedelta(seconds=SETUP_SECONDS),
    )


def setup_link(ctx: SyncCtx, connection_id: str, password: str) -> CaldavSetupLink:
    """A fresh link while the setup is still open (the page holds the password it was given)."""
    _require_available(ctx)
    row = _own(ctx, connection_id)
    if not secrets.compare_digest(row.token_hash, _hash(password)):
        raise not_found("connection", connection_id)
    return _setup_link(ctx, row, password)


def connection_by_setup_code(ctx: SyncCtx, code: str) -> tuple[CaldavConnection, str]:
    _require_available(ctx)
    try:
        sealed = unseal_within(ctx.settings, code, SETUP_SECONDS, ctx.now)
    except InvalidToken:
        raise not_found() from None
    connection_id, _, password = sealed.partition("\n")
    row = ctx.db.get(CaldavConnection, connection_id)
    if row is None or not secrets.compare_digest(row.token_hash, _hash(password)):
        raise not_found()
    return row, password


def profile(
    ctx: AnyCtx, row: CaldavConnection, password: str, email: str, program_name: str
) -> bytes:
    """An Apple configuration profile with one CalDAV account (Settings opens it to install).
    Unsigned, so the device shows it as unverified; the identifiers are fixed per connection,
    so installing it again replaces the account instead of adding a second one."""
    origin = urlsplit(ctx.settings.public_api_origin)
    ssl = origin.scheme == "https"
    account = uuid.uuid5(uuid.NAMESPACE_URL, f"semestra-caldav:{row.id}")
    payload = {
        "PayloadType": "com.apple.caldav.account",
        "PayloadVersion": 1,
        "PayloadIdentifier": f"app.semestra.caldav.{row.id}.account",
        "PayloadUUID": str(account).upper(),
        "PayloadDisplayName": "Semestra",
        "CalDAVAccountDescription": f"Semestra · {program_name}",
        "CalDAVHostName": origin.hostname or "",
        "CalDAVPort": origin.port or (443 if ssl else 80),
        "CalDAVUseSSL": ssl,
        "CalDAVPrincipalURL": f"{origin.scheme}://{origin.netloc}{PRINCIPAL}",
        "CalDAVUsername": row.username or email,
        "CalDAVPassword": password,
    }
    container = uuid.uuid5(uuid.NAMESPACE_URL, f"semestra-caldav:{row.id}:profile")
    return plistlib.dumps(
        {
            "PayloadType": "Configuration",
            "PayloadVersion": 1,
            "PayloadIdentifier": f"app.semestra.caldav.{row.id}",
            "PayloadUUID": str(container).upper(),
            "PayloadDisplayName": f"Semestra · {program_name}",
            "PayloadContent": [payload],
        }
    )


def authenticate(ctx: SyncCtx, password: str) -> CaldavConnection | None:
    """The connection a device's password belongs to (the user name is not checked: the
    password alone is long enough to name it)."""
    if not ctx.settings.caldav or not password:
        return None
    return ctx.db.scalar(
        select(CaldavConnection).where(CaldavConnection.token_hash == _hash(password))
    )


def authenticate_digest(
    ctx: SyncCtx, credentials: digest.Credentials, method: str
) -> CaldavConnection | None:
    """The connection whose password produced this Digest response (the user name narrows it
    to that person's devices; the password tells them apart)."""
    if not ctx.settings.caldav:
        return None
    rows = ctx.db.scalars(
        select(CaldavConnection).where(CaldavConnection.username == credentials.username)
    )
    for row in rows:
        if row.digest_ha1 is None:
            continue
        try:
            ha1 = decrypt(ctx.settings, row.digest_ha1)
        except InvalidToken:
            continue
        if digest.matches(credentials, ha1, method):
            return row
    return None


def mark_seen(ctx: AnyCtx, row: CaldavConnection, user_agent: str) -> bool:
    """Records the device and when it last synced; True when that changed what users see."""
    changed = False
    if row.client is None:
        row.client = _client(user_agent)
        changed = True
    if row.last_seen_at is None or row.last_seen_at <= ctx.now - SEEN_EVERY:
        row.last_seen_at = ctx.now
        changed = True
    return changed


def _client(user_agent: str) -> str:
    """Apple's sync daemon sends `iOS/18.1 (22B83) dataaccessd/1.0` or `macOS/15.1 …`."""
    agent = user_agent.lower()
    if agent.startswith(("ios/", "ipados/")) or "iphone" in agent or "ipad" in agent:
        return "ios"
    if agent.startswith(("macos/", "mac os x/", "mac_os_x/")) or "macintosh" in agent:
        return "macos"
    return "other"


def announce_seen(ctx: AnyCtx, row: CaldavConnection) -> None:
    _announce(ctx, row)


@periodic("caldav.cleanup", every=timedelta(hours=1))
def cleanup(ctx: SyncCtx) -> None:
    """Removes connections no device ever signed in with (`UNUSED_KEPT`)."""
    ctx.db.execute(
        delete(CaldavConnection).where(
            CaldavConnection.last_seen_at.is_(None),
            CaldavConnection.created_at < ctx.now - UNUSED_KEPT,
        )
    )
