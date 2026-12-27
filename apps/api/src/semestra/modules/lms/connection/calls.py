"""Calling a platform through one of the user's connections (M09 §3, §5): the connection's
config and credentials (`Bound`), renewed as needed, the guarded HTTP client, the gate and the
cache. Everything that reads or writes a platform goes through `call` or `cached`.

The lowest layer over the providers: it knows nothing of courses or of the sync.
"""

import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any
from urllib.parse import urljoin

import structlog
from cryptography.fernet import InvalidToken
from pydantic import BaseModel, SecretStr, ValidationError
from sqlalchemy import update
from starlette.datastructures import State

from semestra.core.context import AnyCtx, Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.http import safe_client
from semestra.core.security import decrypt, encrypt
from semestra.modules.lms import html
from semestra.modules.lms.answers import BUG
from semestra.modules.lms.connection import cache
from semestra.modules.lms.errors import BROKEN_ON_READ, CONNECTION_ERRORS, lms_error
from semestra.modules.lms.models import (
    LmsConnection,
)
from semestra.modules.lms.providers import (
    Io,
    LmsProvider,
    get_provider,
    sign_in_support,
)
from semestra.modules.lms.providers.gate import Gate
from semestra.modules.lms.schemas.dto import (
    INTERNAL,
    LmsFeature,
)

log = structlog.get_logger()


# Bumped when the encryption scheme of stored credentials changes (M09 §3).
CREDENTIALS_VERSION = "v1"


def plain(creds: BaseModel) -> str:
    """Credentials as JSON with their secrets, to be encrypted."""
    dumped = {
        k: v.get_secret_value() if isinstance(v, SecretStr) else v for k, v in dict(creds).items()
    }
    return json.dumps(dumped, default=lambda v: v.isoformat())  # datetimes (expiry)


def seal(ctx: AnyCtx, creds: BaseModel) -> str:
    return f"{CREDENTIALS_VERSION}:{encrypt(ctx.settings, plain(creds))}"


def open_credentials(ctx: AnyCtx, provider: LmsProvider, row: LmsConnection) -> BaseModel:
    sealed = row.credentials_encrypted
    if not sealed:
        raise lms_error("lms.credentials_missing")
    version, _, token = sealed.partition(":")
    if version != CREDENTIALS_VERSION:
        raise lms_error("lms.credentials_missing")
    try:
        data = json.loads(decrypt(ctx.settings, token))
    except InvalidToken:  # the encryption key changed: the user enters the token again
        raise lms_error("lms.credentials_missing") from None
    return provider.credentials_model.model_validate(data)


def config_of(provider: LmsProvider, row: LmsConnection) -> BaseModel:
    return provider.config_model.model_validate(row.config_json)


def get_connection_row(ctx: SyncCtx, connection_id: str) -> LmsConnection:
    row = ctx.get_owned(LmsConnection, connection_id)
    if row is None:
        raise not_found("connection", connection_id)
    return row


def record(ctx: SyncCtx, row: LmsConnection, error_code: str | None) -> None:
    # Same-status changes count too: a transient error appearing or clearing shows on the row.
    before = (row.status, row.last_error_code)
    row.last_checked_at = ctx.now
    if error_code is None:
        row.status, row.last_error_code = "connected", None
    elif error_code in CONNECTION_ERRORS:
        row.status, row.last_error_code = "error", error_code
    else:  # unreachable, rate limited: the connection itself may be fine
        row.last_error_code = error_code
    if before != (row.status, row.last_error_code):
        status_changed(ctx, row)


def status_changed(ctx: SyncCtx, row: LmsConnection) -> None:
    events.publish(
        ctx,
        "lms.connection.status_changed",
        {"connection_id": row.id, "status": row.status, "error_code": row.last_error_code},
        user_id=row.user_id,
    )


async def _record_failure(ctx: Ctx, connection_id: str, code: str) -> None:
    """A read failed because the connection is broken: mark it, outside the failing request's
    transaction (which is rolled back)."""
    try:
        await run_as_system(ctx.state, ctx.user_id, _record_by_id, connection_id, code)
    except Exception:
        log.exception("lms_record_failure_failed")


def _record_by_id(ctx: SyncCtx, connection_id: str, code: str) -> None:
    row = ctx.db.get(LmsConnection, connection_id)
    if row is not None:
        record(ctx, row, code)


# Answers shared by the provider calls of one course's sync round (`Io.shared`).
_shared_reads: ContextVar[dict[Any, Any] | None] = ContextVar("lms_shared_reads", default=None)


@contextmanager
def shared_reads() -> Iterator[None]:
    """The provider calls inside share their answers (`Io.shared`): one sync round."""
    token = _shared_reads.set({})
    try:
        yield
    finally:
        _shared_reads.reset(token)


@asynccontextmanager
async def io(ctx: Ctx, b: Bound | None = None) -> AsyncIterator[Io]:
    """What a provider call uses; with `b`, through its connection's gate (`gate.py`)."""
    async with safe_client(ctx.settings) as client:
        yield Io(
            client=client, settings=ctx.settings, gate=gate(ctx, b), shared=_shared_reads.get()
        )


def gate(ctx: AnyCtx, b: Bound | None) -> Gate | None:
    return None if b is None else cache.runtime(ctx.state).gate(b.row.id)


@dataclass
class Bound:
    """A connection ready to call: the row, its provider, config and credentials."""

    row: LmsConnection
    provider: LmsProvider
    cfg: BaseModel
    creds: BaseModel

    def rewrite(self, url: str, course: str | None = None) -> Any:
        """What a platform link points at; with `course`, only links into that course (a link
        to another course's page would otherwise open the same slug in this one)."""
        ref = self.provider.rewrite_internal_link(self.cfg, url)
        if ref is not None and course is not None and ref.course not in (None, course):
            return None
        return ref

    def clean(
        self, raw: str | None, web_url: str | None = None, course: str | None = None
    ) -> str | None:
        """Cleans HTML of an item of platform course `course`; its relative links resolve
        against `web_url`, the item's own address on the platform, like they do there, and only
        links into the same course are marked as items the app can open."""
        base = urljoin(self.provider.web_base(self.cfg), web_url or "")
        return html.clean(
            raw,
            base=base,
            rewrite=lambda url: self.rewrite(url, course),
            formula=lambda url: self.provider.image_formula(self.cfg, url),
        )


def bound(ctx: AnyCtx, row: LmsConnection) -> Bound:
    provider = get_provider(row.provider)
    renewed = cache.runtime(ctx.state).renewed(row.id, row.credentials_encrypted)
    creds = renewed if renewed is not None else open_credentials(ctx, provider, row)
    return Bound(row, provider, config_of(provider, row), creds)


async def fresh(ctx: Ctx, b: Bound, *, force: bool = False) -> bool:
    """Renews signed-in credentials that are about to expire (or, with `force`, ones the
    platform just refused); True when `b.creds` changed. Renewed credentials are used at once,
    kept in memory and stored once the request commits, in a short transaction of their own:
    reads never write in the request's transaction (see `cache.py`). Once the server turns the
    sign-in off nothing renews, so these connections fail when their access token expires."""
    support = sign_in_support(b.provider)
    if support is None or not support.sign_in_enabled(ctx.settings):
        return False
    if not support.can_refresh(b.creds):
        return False
    if not force and not support.credentials_stale(b.creds, ctx.now):
        return False
    rt = cache.runtime(ctx.state)
    sealed = b.row.credentials_encrypted
    async with rt.renewal_lock(b.row.id):
        # Another request may have renewed them while this one waited.
        latest = rt.renewed(b.row.id, sealed)
        if latest is not None and latest != b.creds:
            b.creds = latest
            return True
        async with io(ctx, b) as i:
            b.creds = await support.refresh_credentials(i, b.cfg, b.creds, ctx.now)
        rt.renew(b.row.id, sealed, b.creds)
    ctx.after_commit.append(_StoreRenewed(ctx.state, b.row.id, sealed, seal(ctx, b.creds)))
    return True


async def with_fresh[T](ctx: Ctx, b: Bound, run: Callable[[], Awaitable[T]]) -> T:
    """`run` with renewed credentials, once more after renewing them if the platform refused
    them (revoked meanwhile, or the server's clock is off)."""
    await fresh(ctx, b)
    try:
        return await run()
    except AppError as exc:
        if exc.code != "lms.invalid_credentials" or not await fresh(ctx, b, force=True):
            raise
    return await run()


class _StoreRenewed:
    """Writes renewed credentials after the request commits (an `after_commit` callback),
    unless the user replaced the credentials meanwhile."""

    def __init__(self, state: State, connection_id: str, replaces: str | None, sealed: str):
        self.state, self.connection_id = state, connection_id
        self.replaces, self.sealed = replaces, sealed

    async def __call__(self) -> None:
        try:
            await run_as_system(self.state, None, self._store)
        except Exception:
            # Memory still has them; the next renewal stores them again.
            log.warning("lms_credentials_store_failed", exc_info=True)

    def _store(self, ctx: SyncCtx) -> None:
        ctx.db.execute(
            update(LmsConnection)
            .where(
                LmsConnection.id == self.connection_id,
                LmsConnection.credentials_encrypted == self.replaces,
            )
            .values(credentials_encrypted=self.sealed)
        )


def require_feature(b: Bound, feature: LmsFeature) -> None:
    if feature not in b.provider.features:
        raise lms_error("lms.feature_unsupported", feature=feature)


async def attempt[T](ctx: Ctx, b: Bound, run: Callable[[], Awaitable[T]]) -> T:
    """One read from the platform: `run` with renewed credentials, marking the connection if the
    failure says it is broken. `run` reads `b.creds` itself, because a retry changes them."""
    try:
        return await with_fresh(ctx, b, run)
    except AppError as exc:
        if exc.code in BROKEN_ON_READ:
            await _record_failure(ctx, b.row.id, exc.code)
        raise


async def call[T](ctx: Ctx, b: Bound, fn: Callable[[Io], Awaitable[T]]) -> tuple[T, bool]:
    """Runs one provider call; returns its result and whether a list was truncated."""

    async def run() -> tuple[T, bool]:
        async with io(ctx, b) as i:
            try:
                result = await fn(i)
            except AppError:
                raise
            except Exception as exc:
                raise provider_failure(b, exc) from None
            return result, i.truncated

    return await attempt(ctx, b, run)


def provider_failure(b: Bound, exc: Exception) -> AppError:
    """What a provider call raised other than an answer (`AppError`), in the `except` block that
    caught it; about this read only, and logged. It is Semestra's own bug, `common.internal`
    (M09 table 2, row 20), never told as the platform's: a value of the platform's answer that
    its DTO can't take included (`ValidationError`), as what the platform may send is the DTO's
    to take, fitted to Semestra's objects later (table 5c); its fields go into the log."""
    if isinstance(exc, ValidationError):
        fields = [".".join(str(p) for p in e["loc"]) for e in exc.errors()]
        log.error("lms.provider_failed", exc_info=True, provider=b.row.provider, fields=fields)
    else:
        log.error("lms.provider_failed", exc_info=True, provider=b.row.provider)
    return AppError(BUG, 500)


class NotCached(Exception):
    """A read under `cache_only()` that the cache can't answer."""


_cache_only: ContextVar[bool] = ContextVar("lms_cache_only", default=False)


@contextmanager
def cache_only() -> Iterator[None]:
    """Reads inside answer from the cache or raise `NotCached`, never calling the LMS: the
    assistant's confirmation cards name what they can without waiting on the platform."""
    token = _cache_only.set(True)
    try:
        yield
    finally:
        _cache_only.reset(token)


async def cached(
    ctx: Ctx,
    b: Bound,
    method: str,
    params: dict[str, Any],
    fn: Callable[[Io], Awaitable[Any]],
    *,
    refresh: bool = False,
    scope: str | None = None,
) -> tuple[Any, bool]:
    """A read through the cache. `fn` returns DTOs (or lists of them); what comes back is their
    JSON form, the same whether it came from the LMS or the cache. `scope` groups entries that
    are dropped together (`cache.course_scope`)."""
    key = cache.cache_key(ctx.user_id, b.row.id, method, params)
    if not refresh:
        hit = cache.get(ctx, key)
        if hit is not None:
            return hit["data"], bool(hit["truncated"])
    if _cache_only.get():
        raise NotCached
    result, truncated = await call(ctx, b, fn)
    data = dump(result)
    entry = {"data": data, "truncated": truncated}
    cache.put(ctx, key, b.row.id, entry, scope=scope)
    return data, truncated


def dump(value: Any) -> Any:
    """JSON form for the cache, with the fields kept from clients (`dto.INTERNAL`), nested
    DTOs included: the cache is server-side, and reads rebuild their DTOs from it."""
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json", context=INTERNAL)
    if isinstance(value, list):
        return [dump(v) for v in value]  # pyright: ignore[reportUnknownVariableType]
    return value
