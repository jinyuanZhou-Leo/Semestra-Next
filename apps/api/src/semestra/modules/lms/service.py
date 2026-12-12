"""Connections, Program bindings, course links and the read interface (M09 §3-§5).

Provider calls go through `call`: it decrypts the credentials, opens the guarded HTTP client
and, for reads, the cache (`cache.py`). Imports live in `imports.py`, the calendar source in
`calendar.py`.
"""

import json
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

import structlog
from cryptography.fernet import InvalidToken
from pydantic import BaseModel, SecretStr, ValidationError
from sqlalchemy import delete, func, select, update
from starlette.datastructures import State

from semestra.core.config import Settings
from semestra.core.context import AnyCtx, Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.http import safe_client
from semestra.core.security import decrypt, encrypt
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.lms import assignment_refs, cache, html
from semestra.modules.lms.answers import BUG
from semestra.modules.lms.errors import BROKEN_ON_READ, CONNECTION_ERRORS, lms_error
from semestra.modules.lms.gate import Gate
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAssignment,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsItemCheck,
    LmsMaterial,
    LmsProgramBinding,
)
from semestra.modules.lms.providers import (
    Io,
    LmsProvider,
    SignInProvider,
    all_providers,
    get_provider,
    sign_in_support,
)
from semestra.modules.lms.schemas.dto import (
    INTERNAL,
    ConnectionSummary,
    LmsCourse,
    LmsFeature,
)
from semestra.modules.lms.schemas.io import (
    BindingSetInput,
    Connection,
    ConnectionCheck,
    ConnectionCreateInput,
    ConnectionDeleted,
    ConnectionUpdateInput,
    ConnectionValidateInput,
    CourseLink,
    CourseLinkList,
    CourseLinkState,
    ExternalCourse,
    ExternalCourseList,
    LinkSetInput,
    MaterialCounts,
    ProgramBinding,
    ProviderInfo,
    SignInStart,
    SignInStartInput,
)
from semestra.modules.lms.suggest import CourseCode, matching_courses, suggest_links

log = structlog.get_logger()

# Bumped when the encryption scheme of stored credentials changes (M09 §3).
CREDENTIALS_VERSION = "v1"


# --- providers ------------------------------------------------------------------------------


def providers(settings: Settings) -> list[ProviderInfo]:
    return [
        ProviderInfo(
            kind=p.kind,
            display_name=p.display_name,
            features=sorted(p.features),
            config_schema=p.config_model.model_json_schema(),
            credentials_schema=p.credentials_model.model_json_schema(),
            sign_in=_sign_in_enabled(p, settings),
        )
        for p in all_providers()
    ]


def _sign_in_enabled(provider: LmsProvider, settings: Settings) -> bool:
    support = sign_in_support(provider)
    return support is not None and support.sign_in_enabled(settings)


def _sign_in(ctx: AnyCtx, provider: LmsProvider) -> SignInProvider:
    support = sign_in_support(provider)
    if support is None or not support.sign_in_enabled(ctx.settings):
        raise lms_error("lms.sign_in_disabled")
    return support


async def start_sign_in(ctx: Ctx, inp: SignInStartInput) -> SignInStart:
    provider = get_provider(inp.provider)
    support = _sign_in(ctx, provider)
    cfg = provider.normalize_config(inp.config, ctx.settings)
    async with io(ctx) as i:
        return SignInStart(authorize_url=await support.start_sign_in(i, cfg))


# --- credentials ----------------------------------------------------------------------------


def _plain(raw: dict[str, SecretStr] | None) -> dict[str, Any]:
    return {k: v.get_secret_value() for k, v in (raw or {}).items()}


async def _new_credentials(
    ctx: Ctx,
    provider: LmsProvider,
    cfg: BaseModel,
    credentials: dict[str, SecretStr] | None,
    pasted: SecretStr | None,
) -> BaseModel:
    """What the form sent: pasted credentials, or the address a sign-in ended on."""
    if pasted is None:
        return provider.normalize_credentials(_plain(credentials))
    support = _sign_in(ctx, provider)
    async with io(ctx) as i:
        return await support.finish_sign_in(i, cfg, pasted.get_secret_value(), ctx.now)


def _seal(ctx: AnyCtx, creds: BaseModel) -> str:
    dumped = {
        k: v.get_secret_value() if isinstance(v, SecretStr) else v for k, v in dict(creds).items()
    }
    plain = json.dumps(dumped, default=lambda v: v.isoformat())  # datetimes (expiry)
    return f"{CREDENTIALS_VERSION}:{encrypt(ctx.settings, plain)}"


def _open(ctx: AnyCtx, provider: LmsProvider, row: LmsConnection) -> BaseModel:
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


def _config(provider: LmsProvider, row: LmsConnection) -> BaseModel:
    return provider.config_model.model_validate(row.config_json)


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


# --- connections ----------------------------------------------------------------------------


def get_connection_row(ctx: SyncCtx, connection_id: str) -> LmsConnection:
    row = ctx.get_owned(LmsConnection, connection_id)
    if row is None:
        raise not_found("connection", connection_id)
    return row


def _usage(ctx: SyncCtx, connection_ids: list[str]) -> tuple[dict[str, list[str]], dict[str, int]]:
    bindings: dict[str, list[str]] = {c: [] for c in connection_ids}
    for b in ctx.db.scalars(
        select(LmsProgramBinding).where(
            LmsProgramBinding.user_id == ctx.user_id,
            LmsProgramBinding.connection_id.in_(connection_ids),
        )
    ):
        bindings[b.connection_id].append(b.program_id)
    result = ctx.db.execute(
        select(LmsCourseLink.connection_id, func.count())
        .where(
            LmsCourseLink.user_id == ctx.user_id,
            LmsCourseLink.connection_id.in_(connection_ids),
        )
        .group_by(LmsCourseLink.connection_id)
    )
    counts = {connection_id: int(n) for connection_id, n in result.all()}
    return bindings, counts


def _connection_out(
    row: LmsConnection, programs: list[str] | None = None, links: int = 0
) -> Connection:
    return Connection(
        id=row.id,
        provider=row.provider,
        display_name=row.display_name,
        config=row.config_json,
        credentials_hint=row.credentials_hint_json,
        has_credentials=bool(row.credentials_encrypted),
        account_name=row.account_name,
        status=row.status,  # pyright: ignore[reportArgumentType]
        last_checked_at=row.last_checked_at,
        last_error_code=row.last_error_code,
        program_ids=sorted(programs or []),
        link_count=links,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def connection_out(ctx: SyncCtx, row: LmsConnection) -> Connection:
    bindings, counts = _usage(ctx, [row.id])
    return _connection_out(row, bindings[row.id], counts.get(row.id, 0))


def list_connections(ctx: SyncCtx) -> list[Connection]:
    rows = list(
        ctx.db.scalars(
            select(LmsConnection)
            .where(LmsConnection.user_id == ctx.user_id)
            .order_by(LmsConnection.created_at, LmsConnection.id)
        )
    )
    bindings, counts = _usage(ctx, [r.id for r in rows])
    return [_connection_out(r, bindings[r.id], counts.get(r.id, 0)) for r in rows]


async def _check(
    ctx: Ctx, provider: LmsProvider, cfg: BaseModel, creds: BaseModel
) -> ConnectionSummary:
    try:
        async with io(ctx) as i:
            return await provider.validate(i, cfg, creds)
    except AppError as exc:
        # A reachable host without the platform's API answers the profile read with 404.
        if exc.code == "lms.not_found":
            raise lms_error("lms.invalid_config", field="base_url", reason="not_canvas") from exc
        raise


async def create_connection(ctx: Ctx, inp: ConnectionCreateInput) -> Connection:
    provider = get_provider(inp.provider)
    cfg = provider.normalize_config(inp.config, ctx.settings)
    creds = await _new_credentials(ctx, provider, cfg, inp.credentials, inp.sign_in)
    summary = await _check(ctx, provider, cfg, creds)
    row = LmsConnection(
        user_id=ctx.user_id,
        provider=provider.kind,
        display_name=(inp.display_name or "").strip()
        or summary.instance_name
        or provider.display_name,
        config_json=cfg.model_dump(mode="json"),
        credentials_encrypted=_seal(ctx, creds),
        credentials_hint_json=provider.mask_credentials(creds),
        account_name=summary.account_name,
        status="connected",
        last_checked_at=ctx.now,
        last_error_code=None,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    await ctx.run(_add_connection, row)
    return _connection_out(row)


def _add_connection(ctx: SyncCtx, row: LmsConnection) -> None:
    ctx.db.add(row)
    ctx.db.flush()
    events.publish(ctx, "lms.connection.created", {"connection_id": row.id})


async def update_connection(ctx: Ctx, inp: ConnectionUpdateInput) -> Connection:
    row = await ctx.run(get_connection_row, inp.id)
    provider = get_provider(row.provider)
    sent = inp.model_fields_set
    cfg = _config(provider, row)
    changed = False
    if "config" in sent and inp.config is not None:
        new_cfg = provider.normalize_config(inp.config, ctx.settings)
        changed |= new_cfg != cfg
        cfg = new_cfg
    if inp.sign_in is not None or ("credentials" in sent and inp.credentials is not None):
        creds = await _new_credentials(ctx, provider, cfg, inp.credentials, inp.sign_in)
        changed = True
    elif changed:
        # The saved credentials never go to a new address: a typo would hand them to that host.
        raise lms_error("lms.credentials_missing")
    else:
        creds = None
    checked = None
    if changed and creds is not None:
        checked = (creds, await _check(ctx, provider, cfg, creds))
    return await ctx.run(_save_update, row, provider, inp, cfg, checked)


def _save_update(
    ctx: SyncCtx,
    row: LmsConnection,
    provider: LmsProvider,
    inp: ConnectionUpdateInput,
    cfg: BaseModel,
    checked: tuple[BaseModel, ConnectionSummary] | None,
) -> Connection:
    """`update_connection`'s writes, once the platform accepted new credentials (`checked`)."""
    if "display_name" in inp.model_fields_set and inp.display_name is not None:
        row.display_name = inp.display_name.strip()
    if checked is not None:
        creds, summary = checked
        _revoke_later(ctx, provider, row)
        row.config_json = cfg.model_dump(mode="json")
        row.credentials_encrypted = _seal(ctx, creds)
        row.credentials_hint_json = provider.mask_credentials(creds)
        row.account_name = summary.account_name
        row.last_checked_at = ctx.now
        before = row.status
        row.status, row.last_error_code = "connected", None
        cache.drop_connection(ctx, row.id)
        if before != row.status:
            _status_changed(ctx, row)
    row.updated_at = ctx.now
    events.publish(ctx, "lms.connection.updated", {"connection_id": row.id})
    return connection_out(ctx, row)


def _status_changed(ctx: SyncCtx, row: LmsConnection) -> None:
    events.publish(
        ctx,
        "lms.connection.status_changed",
        {"connection_id": row.id, "status": row.status, "error_code": row.last_error_code},
        user_id=row.user_id,
    )


def delete_connection(ctx: SyncCtx, connection_id: str, detach_all: bool) -> ConnectionDeleted:
    row = get_connection_row(ctx, connection_id)
    bindings, _ = _usage(ctx, [row.id])
    programs = bindings[row.id]
    if programs and not detach_all:
        raise lms_error("lms.connection_in_use", programs=programs)
    links = list(ctx.db.scalars(select(LmsCourseLink).where(LmsCourseLink.connection_id == row.id)))
    for link in links:
        _remove_link(ctx, link)
    ctx.db.execute(delete(LmsProgramBinding).where(LmsProgramBinding.connection_id == row.id))
    cache.drop_connection(ctx, row.id)
    _revoke_later(ctx, get_provider(row.provider), row)
    ctx.db.delete(row)
    ctx.db.flush()
    events.publish(ctx, "lms.connection.deleted", {"connection_id": connection_id})
    return ConnectionDeleted(
        id=connection_id, unbound_programs=len(programs), unlinked_courses=len(links)
    )


async def validate(ctx: Ctx, inp: ConnectionValidateInput) -> ConnectionCheck:
    """Tests settings before saving, or re-checks a saved connection (and records the result)."""
    row = await ctx.run(get_connection_row, inp.connection_id) if inp.connection_id else None
    kind = row.provider if row is not None else inp.provider
    if kind is None:
        raise AppError("common.validation", 422, errors=[{"loc": ["provider"], "code": "missing"}])
    provider = get_provider(kind)
    record = row is not None and inp.config is None and inp.credentials is None
    try:
        cfg = (
            provider.normalize_config(inp.config, ctx.settings)
            if inp.config is not None
            else _config(provider, row)  # pyright: ignore[reportArgumentType]
        )
        if inp.credentials is not None:
            creds = provider.normalize_credentials(_plain(inp.credentials))
            summary = await _check(ctx, provider, cfg, creds)
        elif row is not None and cfg == _config(provider, row):
            summary = await _check_saved(ctx, bound(ctx, row))
        else:
            raise lms_error("lms.credentials_missing")
    except AppError as exc:
        return await ctx.run(_checked, row, record, exc, None)
    return await ctx.run(_checked, row, record, None, summary)


def _checked(
    ctx: SyncCtx,
    row: LmsConnection | None,
    record: bool,
    error: AppError | None,
    summary: ConnectionSummary | None,
) -> ConnectionCheck:
    """`validate`'s answer, recording it on a saved connection checked as saved (`record`)."""
    if error is not None:
        if row is not None and record:
            _record(ctx, row, error.code)
        return ConnectionCheck(
            ok=False,
            error_code=error.code,
            error_params=_jsonable(error.params),
            summary=None,
            connection=connection_out(ctx, row) if row is not None else None,
        )
    assert summary is not None
    if row is not None and record:
        row.account_name = summary.account_name or row.account_name
        _record(ctx, row, None)
    return ConnectionCheck(
        ok=True,
        error_code=None,
        summary=summary,
        connection=connection_out(ctx, row) if row is not None else None,
    )


def _jsonable(params: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in params.items() if isinstance(v, str | int | float | bool | list)}


def _record(ctx: SyncCtx, row: LmsConnection, error_code: str | None) -> None:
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
        _status_changed(ctx, row)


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
        _record(ctx, row, code)


# --- calling providers ----------------------------------------------------------------------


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
    creds = renewed if renewed is not None else _open(ctx, provider, row)
    return Bound(row, provider, _config(provider, row), creds)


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
    ctx.after_commit.append(_StoreRenewed(ctx.state, b.row.id, sealed, _seal(ctx, b.creds)))
    return True


async def _with_fresh[T](ctx: Ctx, b: Bound, run: Callable[[], Awaitable[T]]) -> T:
    """`run` with renewed credentials, once more after renewing them if the platform refused
    them (revoked meanwhile, or the server's clock is off)."""
    await fresh(ctx, b)
    try:
        return await run()
    except AppError as exc:
        if exc.code != "lms.invalid_credentials" or not await fresh(ctx, b, force=True):
            raise
    return await run()


async def _check_saved(ctx: Ctx, b: Bound) -> ConnectionSummary:
    return await _with_fresh(ctx, b, lambda: _check(ctx, b.provider, b.cfg, b.creds))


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


def _revoke_later(ctx: AnyCtx, provider: LmsProvider, row: LmsConnection) -> None:
    """Ends a sign-in on the platform once the connection dropping it is committed: the user
    no longer sees it listed under the platform's approved integrations. Best effort, so a
    failure is only logged."""
    support = sign_in_support(provider)
    if support is None or not row.credentials_encrypted:
        return
    try:
        renewed = cache.runtime(ctx.state).renewed(row.id, row.credentials_encrypted)
        creds = renewed if renewed is not None else _open(ctx, provider, row)
        cfg = _config(provider, row)
    except AppError:
        return
    if not support.can_refresh(creds):
        return
    settings, now = ctx.settings, ctx.now

    async def revoke() -> None:
        try:
            async with safe_client(settings) as client:
                io_ = Io(client=client, settings=settings)
                await support.revoke_credentials(io_, cfg, creds, now)
        except AppError as exc:
            log.warning("lms_sign_in_revoke_failed", error=exc.code, params=exc.params)
        except Exception:
            log.warning("lms_sign_in_revoke_failed", exc_info=True)

    ctx.after_commit.append(revoke)


def require_feature(b: Bound, feature: LmsFeature) -> None:
    if feature not in b.provider.features:
        raise lms_error("lms.feature_unsupported", feature=feature)


async def attempt[T](ctx: Ctx, b: Bound, run: Callable[[], Awaitable[T]]) -> T:
    """One read from the platform: `run` with renewed credentials, marking the connection if the
    failure says it is broken. `run` reads `b.creds` itself, because a retry changes them."""
    try:
        return await _with_fresh(ctx, b, run)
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


# --- Program bindings -----------------------------------------------------------------------


def binding_row(ctx: SyncCtx, program_id: str) -> LmsProgramBinding | None:
    row = ctx.db.get(LmsProgramBinding, program_id)
    return row if row is not None and row.user_id == ctx.user_id else None


def _program_link_count(ctx: SyncCtx, program_id: str) -> int:
    return int(
        ctx.db.scalar(
            select(func.count()).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id
            )
        )
        or 0
    )


def get_binding(ctx: SyncCtx, program_id: str) -> ProgramBinding:
    academics.get_program_row(ctx, program_id)
    row = binding_row(ctx, program_id)
    connection = None
    if row is not None:
        connection = connection_out(ctx, get_connection_row(ctx, row.connection_id))
    return ProgramBinding(
        program_id=program_id,
        connection_id=row.connection_id if row else None,
        connection=connection,
        link_count=_program_link_count(ctx, program_id),
    )


def set_binding(ctx: SyncCtx, inp: BindingSetInput) -> ProgramBinding:
    academics.get_program_row(ctx, inp.program_id)
    get_connection_row(ctx, inp.connection_id)
    row = binding_row(ctx, inp.program_id)
    if row is not None and row.connection_id == inp.connection_id:
        return get_binding(ctx, inp.program_id)
    added = row is None
    if row is not None:
        count = _program_link_count(ctx, inp.program_id)
        if count:
            raise lms_error("lms.program_has_links", count=count)
        row.connection_id = inp.connection_id
        row.updated_at = ctx.now
    else:
        ctx.db.add(
            LmsProgramBinding(
                program_id=inp.program_id,
                user_id=ctx.user_id,
                connection_id=inp.connection_id,
                created_at=ctx.now,
                updated_at=ctx.now,
            )
        )
    ctx.db.flush()
    # `added`: the Program had no platform before (M12 adds its announcement routine).
    events.publish(ctx, "lms.program.bound", {"program_id": inp.program_id, "added": added})
    return get_binding(ctx, inp.program_id)


def clear_binding(ctx: SyncCtx, program_id: str) -> ProgramBinding:
    academics.get_program_row(ctx, program_id)
    row = binding_row(ctx, program_id)
    if row is not None:
        count = _program_link_count(ctx, program_id)
        if count:
            raise lms_error("lms.program_has_links", count=count)
        from semestra.modules.lms import announcement_changes  # it reads the sync, which reads here

        announcement_changes.discard_waiting(ctx, program_id)
        ctx.db.delete(row)
        ctx.db.flush()
        events.publish(ctx, "lms.program.bound", {"program_id": program_id})
    return get_binding(ctx, program_id)


def program_connection(ctx: SyncCtx, program_id: str) -> LmsConnection:
    """The Program's bound connection, or `lms.program_not_configured`."""
    row = binding_row(ctx, program_id)
    if row is None:
        raise lms_error("lms.program_not_configured")
    return get_connection_row(ctx, row.connection_id)


# --- external courses and links -------------------------------------------------------------


def link_out(
    row: LmsCourseLink, provider: str, sync_state: Literal["ok", "stale", "failed"] = "ok"
) -> CourseLink:
    """A link as the app shows it; `sync_state` from `sync_state.states`."""
    return CourseLink(
        id=row.id,
        course_id=row.course_id,
        program_id=row.program_id,
        connection_id=row.connection_id,
        provider=provider,
        external_course_id=row.external_course_id,
        external_code=row.external_code,
        external_name=row.external_name,
        external_term=row.external_term,
        web_url=row.web_url,
        sync_enabled=row.sync_enabled,
        synced_at=row.synced_at,
        sync_state=sync_state,
        features=provider_features(provider),
        created_at=row.created_at,
    )


def provider_features(kind: str) -> list[LmsFeature]:
    """What a provider supports; nothing when it is no longer installed."""
    try:
        return sorted(get_provider(kind).features)
    except AppError:
        return []


def program_links(ctx: SyncCtx, program_id: str) -> list[LmsCourseLink]:
    return list(
        ctx.db.scalars(
            select(LmsCourseLink).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id
            )
        )
    )


def term_links(ctx: SyncCtx, term_id: str) -> list[LmsCourseLink]:
    """The links of a term's courses."""
    term = academics.get_term_row(ctx, term_id)
    links = program_links(ctx, term.program_id)
    in_term = set(academics.term_course_ids(ctx, term_id))
    return [li for li in links if li.course_id in in_term]


def link_list(ctx: SyncCtx, program_id: str, term_id: str | None = None) -> CourseLinkList:
    academics.get_program_row(ctx, program_id)
    query = (
        select(LmsCourseLink, LmsConnection.provider)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id)
    )
    if term_id is not None:
        academics.get_term_row(ctx, term_id)
        ids = academics.term_course_ids(ctx, term_id)
        query = query.where(LmsCourseLink.course_id.in_(ids))
    rows = (ctx.db.execute(query)).all()
    from semestra.modules.lms import sync_state  # imports this module

    states = sync_state.states(ctx, [link for link, _ in rows])
    return CourseLinkList(
        items=[link_out(link, provider, states[link.id]) for link, provider in rows]
    )


async def external_courses(
    ctx: Ctx, program_id: str, *, include_past: bool, refresh: bool = False
) -> ExternalCourseList:
    program, connection = await ctx.run(_program_and_connection, program_id)
    b = bound(ctx, connection)
    require_feature(b, "courses")
    data, truncated = await cached(
        ctx,
        b,
        "courses",
        {"include_past": include_past},
        lambda i: b.provider.list_courses(i, b.cfg, b.creds, include_past=include_past),
        refresh=refresh,
    )
    links, titles, program_courses = await ctx.run(_linked_titles, program)
    listed = [LmsCourse.model_validate(course) for course in data]
    linked_ids = {li.course_id for li in links.values()}
    unlinked = [c for c in program_courses if c.id not in linked_ids]
    suggested = suggest_links(unlinked, listed, set(links), ZoneInfo(program.timezone))
    items = []
    for course in listed:
        link = links.get(course.external_id)
        items.append(
            ExternalCourse.model_validate(
                {
                    **course.model_dump(),
                    "linked_course_id": link.course_id if link else None,
                    "linked_course_name": titles.get(link.course_id) if link else None,
                    "matching_course_ids": matching_courses(program_courses, course),
                    "suggested_course_id": suggested.get(course.external_id),
                }
            )
        )
    return ExternalCourseList(
        connection_id=b.row.id, provider=b.row.provider, items=items, truncated=truncated
    )


def _program_and_connection(
    ctx: SyncCtx, program_id: str
) -> tuple[AcademicsProgram, LmsConnection]:
    return academics.get_program_row(ctx, program_id), program_connection(ctx, program_id)


def _linked_titles(
    ctx: SyncCtx, program: AcademicsProgram
) -> tuple[dict[str, LmsCourseLink], dict[str, str], list[CourseCode]]:
    """The Program's links by platform course, the names of their courses and every course's
    code."""
    links = {link.external_course_id: link for link in program_links(ctx, program.id)}
    titles: dict[str, str] = {}
    if links:
        rows = academics.courses_by_id(ctx, [li.course_id for li in links.values()])
        titles = {
            c.id: c.alias or c.code or c.title for c in academics.courses_out(ctx, program, rows)
        }
    spans = {t.id: (t.start_date, t.end_date) for t in academics.program_terms(ctx, program.id)}
    codes = [
        CourseCode(c.id, c.code, tuple(spans[t] for t in c.term_ids if t in spans))
        for c in academics.program_courses(ctx, program.id)
    ]
    return links, titles, codes


def linked_course_ids(ctx: SyncCtx, course_ids: list[str]) -> set[str]:
    """Which of the courses are linked (academics' `sources` of a course: `lms`)."""
    rows = ctx.db.scalars(
        select(LmsCourseLink.course_id).where(
            LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id.in_(course_ids)
        )
    )
    return set(rows)


def link_row(ctx: SyncCtx, course_id: str) -> LmsCourseLink | None:
    return ctx.db.scalar(
        select(LmsCourseLink).where(
            LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id == course_id
        )
    )


def require_link(ctx: SyncCtx, course_id: str) -> tuple[LmsCourseLink, Bound]:
    academics.get_course_row(ctx, course_id)
    link = link_row(ctx, course_id)
    if link is None:
        raise lms_error("lms.course_not_linked")
    return link, bound(ctx, get_connection_row(ctx, link.connection_id))


def link_state(ctx: SyncCtx, course_id: str) -> CourseLinkState:
    course = academics.get_course_row(ctx, course_id)
    link = link_row(ctx, course_id)
    binding = binding_row(ctx, course.program_id)
    out = counts = None
    if link is not None:
        from semestra.modules.lms import sync_state  # imports this module
        from semestra.modules.lms.material_items import (
            has_copy,
            synced_items,
        )  # imports this module

        conn = get_connection_row(ctx, link.connection_id)
        out = link_out(link, conn.provider, (sync_state.states(ctx, [link]))[link.id])
        rows = synced_items(ctx, link.id)
        local = sum(1 for r in rows if has_copy(r))
        counts = MaterialCounts(local=local, online=len(rows) - local)
    return CourseLinkState(
        course_id=course_id,
        link=out,
        program_connection_id=binding.connection_id if binding else None,
        materials=counts,
    )


def _apply_meta(link: LmsCourseLink, course: dict[str, Any]) -> bool:
    """Sets the external course's code, name, term and address; whether any of them changed."""
    meta = (course.get("code"), course.get("name"), course.get("term"), course.get("web_url"))
    if meta == (link.external_code, link.external_name, link.external_term, link.web_url):
        return False
    link.external_code, link.external_name, link.external_term, link.web_url = meta
    return True


def create_link(
    ctx: SyncCtx,
    *,
    course_id: str,
    connection: LmsConnection,
    external: dict[str, Any],
    sync_enabled: bool = True,
) -> LmsCourseLink:
    """Links a course through the Program's current connection; used by imports too."""
    course = academics.get_course_row(ctx, course_id)
    taken = ctx.db.scalar(
        select(LmsCourseLink).where(
            LmsCourseLink.program_id == course.program_id,
            LmsCourseLink.connection_id == connection.id,
            LmsCourseLink.external_course_id == external["external_id"],
        )
    )
    if taken is not None and taken.course_id != course_id:
        raise lms_error("lms.course_already_linked", course_id=taken.course_id)
    link = link_row(ctx, course_id)
    if link is not None and (
        link.connection_id != connection.id or link.external_course_id != external["external_id"]
    ):
        _remove_link(ctx, link)
        link = None
    if link is None:
        link = LmsCourseLink(
            user_id=ctx.user_id,
            course_id=course_id,
            program_id=course.program_id,
            connection_id=connection.id,
            external_course_id=external["external_id"],
            sync_enabled=sync_enabled,
            created_at=ctx.now,
            updated_at=ctx.now,
        )
        ctx.db.add(link)
    link.sync_enabled = sync_enabled
    _apply_meta(link, external)
    # Not synced yet: the scheduler's next round picks it up first.
    link.synced_at, link.sync_problems = None, {}
    link.updated_at = ctx.now
    ctx.db.flush()
    # The link is written first, so this transaction holds the write lock: a binding change
    # that slipped in while the platform was being asked has committed and shows up here, and
    # none can commit after. Re-read rather than trust the session's copy.
    binding = ctx.db.scalar(
        select(LmsProgramBinding)
        .where(LmsProgramBinding.program_id == course.program_id)
        .execution_options(populate_existing=True)
    )
    if binding is None or binding.connection_id != connection.id:
        raise lms_error("lms.program_not_configured")
    data = {"course_id": course_id, "program_id": course.program_id, "link_id": link.id}
    events.publish(ctx, "lms.course.linked", data)
    events.publish(ctx, "calendar.changed", {"program_id": course.program_id})
    return link


def check_link(ctx: SyncCtx, inp: LinkSetInput) -> None:
    """Refuses replacing an existing link unless asked to (also before the agent's card)."""
    academics.get_course_row(ctx, inp.course_id)
    current = link_row(ctx, inp.course_id)
    if (
        current is not None
        and not inp.replace
        and current.external_course_id != inp.external_course_id
    ):
        # Replacing drops the tracking of what came through the old link: only on request. The
        # same platform course through a new connection (reconnected) is not a replacement.
        raise lms_error(
            "lms.course_link_exists",
            external_course_id=current.external_course_id,
            external_code=current.external_code,
            external_name=current.external_name,
        )


async def set_link(ctx: Ctx, inp: LinkSetInput) -> CourseLinkState:
    connection = await ctx.run(_link_connection, inp)
    b = bound(ctx, connection)
    external, _ = await call(
        ctx, b, lambda i: b.provider.get_course(i, b.cfg, b.creds, inp.external_course_id)
    )
    return await ctx.run(_save_link, inp, connection, external)


def _link_connection(ctx: SyncCtx, inp: LinkSetInput) -> LmsConnection:
    """`set_link`'s checks; the connection of the course's Program."""
    check_link(ctx, inp)
    course = academics.get_course_row(ctx, inp.course_id)
    return program_connection(ctx, course.program_id)


def _save_link(
    ctx: SyncCtx, inp: LinkSetInput, connection: LmsConnection, external: LmsCourse
) -> CourseLinkState:
    create_link(
        ctx,
        course_id=inp.course_id,
        connection=connection,
        external=external.model_dump(mode="json"),
        sync_enabled=inp.sync_enabled,
    )
    return link_state(ctx, inp.course_id)


def update_link(ctx: SyncCtx, course_id: str, sync_enabled: bool | None) -> CourseLinkState:
    link, _ = require_link(ctx, course_id)
    if sync_enabled is not None and link.sync_enabled != sync_enabled:
        link.sync_enabled = sync_enabled
        link.updated_at = ctx.now
        events.publish(ctx, "calendar.changed", {"program_id": link.program_id})
        events.publish(
            ctx, "lms.course.link_updated", {"course_id": course_id, "program_id": link.program_id}
        )
    return link_state(ctx, course_id)


async def read_course(ctx: Ctx, link: LmsCourseLink, b: Bound) -> LmsCourse:
    """The course stage of the sync, its read: the external course. Reading it also tells
    whether the connection works."""
    external, _ = await call(
        ctx, b, lambda i: b.provider.get_course(i, b.cfg, b.creds, link.external_course_id)
    )
    return external


def refresh_link(ctx: SyncCtx, link: LmsCourseLink, b: Bound, external: LmsCourse) -> None:
    """The course stage of the sync, its write: the external course's code, name, term and
    address (the course itself is untouched), and the connection known to work. A round where
    they are as kept writes nothing and tells nobody."""
    if b.row.status != "connected" or b.row.last_error_code is not None:
        _record(ctx, b.row, None)
    if not _apply_meta(link, external.model_dump(mode="json")):
        return
    link.updated_at = ctx.now
    # Only what shows the course's own details; its content is not affected.
    key = cache.cache_key(ctx.user_id, b.row.id, "overview", {"course": link.external_course_id})
    cache.drop(ctx, key)
    events.publish(
        ctx, "lms.course.link_updated", {"course_id": link.course_id, "program_id": link.program_id}
    )


def _forget_tracked(ctx: SyncCtx, links: Sequence[LmsCourseLink]) -> None:
    """The assignments, materials and announcements the sync kept for the links, and what it
    read of the platform courses."""
    link_ids = [link.id for link in links]
    for model in (LmsImportedRef, LmsAssignment, LmsMaterial, LmsAnnouncement, LmsItemCheck):
        ctx.db.execute(delete(model).where(model.link_id.in_(link_ids)))
    for link in links:
        link.area_reads = {}


def _remove_link(ctx: SyncCtx, link: LmsCourseLink) -> None:
    data = {"course_id": link.course_id, "program_id": link.program_id, "link_id": link.id}
    # While the refs are still there: what was only read from the platform course goes too.
    events.publish_in_transaction(ctx, "lms.course.unlinking", data)
    # The objects stay: each keeps its assignment's content as last read (M09 table 4b, §3.2).
    refs = ctx.db.scalars(select(LmsImportedRef).where(LmsImportedRef.link_id == link.id))
    for ref in list(refs):
        assignment_refs.enter(ctx, ref, "unlink", link=link, external_id=ref.external_id, hold=True)
    _forget_tracked(ctx, [link])
    ctx.db.delete(link)
    ctx.db.flush()
    events.publish(ctx, "lms.course.unlinked", data)
    events.publish(ctx, "calendar.changed", {"program_id": link.program_id})


def delete_link(ctx: SyncCtx, course_id: str) -> CourseLinkState:
    link, _ = require_link(ctx, course_id)
    _remove_link(ctx, link)
    return link_state(ctx, course_id)


# --- clean-up (subscribers) -----------------------------------------------------------------


def forget_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    links = list(
        ctx.db.scalars(
            select(LmsCourseLink).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id.in_(course_ids)
            )
        )
    )
    _forget_links(ctx, links)


def forget_program(ctx: SyncCtx, program_id: str) -> None:
    _forget_links(ctx, program_links(ctx, program_id))
    row = binding_row(ctx, program_id)
    if row is not None:
        ctx.db.delete(row)
    ctx.db.flush()


def _forget_links(ctx: SyncCtx, links: Sequence[LmsCourseLink]) -> None:
    if not links:
        return
    _forget_tracked(ctx, links)
    for link in links:
        ctx.db.delete(link)
    ctx.db.flush()


def forget_targets(ctx: SyncCtx, target_kind: str, target_ids: Sequence[str]) -> bool:
    """Forgets what was imported as these deleted objects, and what was held for them; whether
    anything was imported."""
    refs = list(
        ctx.db.scalars(
            select(LmsImportedRef).where(
                LmsImportedRef.user_id == ctx.user_id,
                LmsImportedRef.target_kind == target_kind,
                LmsImportedRef.target_id.in_(target_ids),
            )
        )
    )
    for ref in refs:
        link = ctx.db.get_one(LmsCourseLink, ref.link_id)
        assignment_refs.enter(ctx, ref, "detach", link=link, external_id=ref.external_id)
    ctx.db.execute(
        delete(LmsAssignment).where(
            LmsAssignment.user_id == ctx.user_id,
            LmsAssignment.held_for_kind == target_kind,
            LmsAssignment.held_for_id.in_(target_ids),
        )
    )
    return bool(refs)


def any_imported(ctx: SyncCtx, target_kind: str, target_ids: Sequence[str]) -> bool:
    return (
        ctx.db.scalar(
            select(LmsImportedRef.id)
            .where(
                LmsImportedRef.user_id == ctx.user_id,
                LmsImportedRef.target_kind == target_kind,
                LmsImportedRef.target_id.in_(target_ids),
            )
            .limit(1)
        )
    ) is not None
