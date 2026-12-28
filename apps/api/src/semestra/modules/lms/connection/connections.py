"""The user's connections (M09 §3): the providers they can be made to, signing in, checking,
saving and deleting them.
"""

from datetime import datetime
from typing import Any

import structlog
from pydantic import BaseModel, SecretStr
from sqlalchemy import delete, func, select

from semestra.core.config import Settings
from semestra.core.context import AnyCtx, Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.core.http import safe_client
from semestra.modules.lms.connection import cache, calls, link_rows
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import (
    LmsConnection,
    LmsCourseLink,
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
    ConnectionSummary,
)
from semestra.modules.lms.schemas.io import (
    Connection,
    ConnectionCheck,
    ConnectionCreateInput,
    ConnectionDeleted,
    ConnectionUpdateInput,
    ConnectionValidateInput,
    ProviderInfo,
    SignInStart,
    SignInStartInput,
)

log = structlog.get_logger()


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
    async with calls.io(ctx) as i:
        return SignInStart(authorize_url=await support.start_sign_in(i, cfg))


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
    async with calls.io(ctx) as i:
        return await support.finish_sign_in(i, cfg, pasted.get_secret_value(), ctx.now)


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
        async with calls.io(ctx) as i:
            return await provider.validate(i, cfg, creds)
    except AppError as exc:
        # A reachable host without the platform's API answers the profile read with 404.
        if exc.code == "lms.not_found":
            raise lms_error("lms.invalid_config", field="base_url", reason="not_canvas") from exc
        raise


async def _check_new(
    ctx: Ctx, provider: LmsProvider, cfg: BaseModel, creds: BaseModel
) -> ConnectionSummary:
    """`_check` for credentials about to be stored. Ones made for Semestra that the check
    refuses are ended on the platform: nothing would ever end them otherwise."""
    try:
        return await _check(ctx, provider, cfg, creds)
    except AppError:
        support = sign_in_support(provider)
        if support is not None and support.can_revoke(creds):
            await _revoke(ctx.settings, support, cfg, creds, ctx.now)
        raise


async def create_connection(ctx: Ctx, inp: ConnectionCreateInput) -> Connection:
    provider = get_provider(inp.provider)
    cfg = provider.normalize_config(inp.config, ctx.settings)
    creds = await _new_credentials(ctx, provider, cfg, inp.credentials, inp.sign_in)
    summary = await _check_new(ctx, provider, cfg, creds)
    row = LmsConnection(
        user_id=ctx.user_id,
        provider=provider.kind,
        display_name=(inp.display_name or "").strip()
        or summary.instance_name
        or provider.display_name,
        config_json=cfg.model_dump(mode="json"),
        credentials_encrypted=calls.seal(ctx, creds),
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
    row = await ctx.run(calls.get_connection_row, inp.id)
    provider = get_provider(row.provider)
    sent = inp.model_fields_set
    cfg = calls.config_of(provider, row)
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
        check = _check_new if inp.sign_in or inp.credentials else _check
        checked = (creds, await check(ctx, provider, cfg, creds))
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
        row.credentials_encrypted = calls.seal(ctx, creds)
        row.credentials_hint_json = provider.mask_credentials(creds)
        row.account_name = summary.account_name
        row.last_checked_at = ctx.now
        before = row.status
        row.status, row.last_error_code = "connected", None
        cache.drop_connection(ctx, row.id)
        if before != row.status:
            calls.status_changed(ctx, row)
    row.updated_at = ctx.now
    events.publish(ctx, "lms.connection.updated", {"connection_id": row.id})
    return connection_out(ctx, row)


def delete_connection(ctx: SyncCtx, connection_id: str, detach_all: bool) -> ConnectionDeleted:
    row = calls.get_connection_row(ctx, connection_id)
    bindings, _ = _usage(ctx, [row.id])
    programs = bindings[row.id]
    if programs and not detach_all:
        raise lms_error("lms.connection_in_use", programs=programs)
    links = list(ctx.db.scalars(select(LmsCourseLink).where(LmsCourseLink.connection_id == row.id)))
    for link in links:
        link_rows.remove_link(ctx, link)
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
    row = await ctx.run(calls.get_connection_row, inp.connection_id) if inp.connection_id else None
    kind = row.provider if row is not None else inp.provider
    if kind is None:
        raise AppError("common.validation", 422, errors=[{"loc": ["provider"], "code": "missing"}])
    provider = get_provider(kind)
    record = row is not None and inp.config is None and inp.credentials is None
    try:
        cfg = (
            provider.normalize_config(inp.config, ctx.settings)
            if inp.config is not None
            else calls.config_of(provider, row)  # pyright: ignore[reportArgumentType]
        )
        if inp.credentials is not None:
            creds = provider.normalize_credentials(_plain(inp.credentials))
            summary = await _check(ctx, provider, cfg, creds)
        elif row is not None and cfg == calls.config_of(provider, row):
            summary = await _check_saved(ctx, calls.bound(ctx, row))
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
            calls.record(ctx, row, error.code)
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
        calls.record(ctx, row, None)
    return ConnectionCheck(
        ok=True,
        error_code=None,
        summary=summary,
        connection=connection_out(ctx, row) if row is not None else None,
    )


def _jsonable(params: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in params.items() if isinstance(v, str | int | float | bool | list)}


async def _check_saved(ctx: Ctx, b: calls.Bound) -> ConnectionSummary:
    return await calls.with_fresh(ctx, b, lambda: _check(ctx, b.provider, b.cfg, b.creds))


def _revoke_later(ctx: SyncCtx, provider: LmsProvider, row: LmsConnection) -> None:
    """Ends a sign-in, or a token made for Semestra, on the platform once the connection
    dropping it is committed: the user no longer sees it listed under the platform's approved
    integrations. Best effort, so a
    failure is only logged."""
    support = sign_in_support(provider)
    if support is None or not row.credentials_encrypted:
        return
    try:
        renewed = cache.runtime(ctx.state).renewed(row.id, row.credentials_encrypted)
        creds = renewed if renewed is not None else calls.open_credentials(ctx, provider, row)
        cfg = calls.config_of(provider, row)
    except AppError:
        return
    if not support.can_revoke(creds) or _used_elsewhere(ctx, support, row, creds):
        return
    settings, now = ctx.settings, ctx.now

    async def revoke() -> None:
        await _revoke(settings, support, cfg, creds, now)

    ctx.after_commit.append(revoke)


def _used_elsewhere(
    ctx: SyncCtx, support: SignInProvider, row: LmsConnection, creds: BaseModel
) -> bool:
    """Whether another of the user's connections has the same sign-in: a backup with credentials
    restored next to the connection it was made from (M13 §2.1)."""
    others = ctx.db.scalars(
        select(LmsConnection).where(
            LmsConnection.user_id == row.user_id,
            LmsConnection.provider == row.provider,
            LmsConnection.id != row.id,
            LmsConnection.credentials_encrypted.is_not(None),
        )
    )
    for other in others:
        try:
            if support.same_sign_in(creds, calls.bound(ctx, other).creds):
                return True
        except AppError:
            continue
    return False


async def _revoke(
    settings: Settings, support: SignInProvider, cfg: BaseModel, creds: BaseModel, now: datetime
) -> None:
    """Best effort: a failure is only logged."""
    try:
        async with safe_client(settings) as client:
            io_ = Io(client=client, settings=settings)
            await support.revoke_credentials(io_, cfg, creds, now)
    except AppError as exc:
        log.warning("lms_sign_in_revoke_failed", error=exc.code, params=exc.params)
    except Exception:
        log.warning("lms_sign_in_revoke_failed", exc_info=True)
