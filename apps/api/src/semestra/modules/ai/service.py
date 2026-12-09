"""Provider management, model choices, status and usage (M06 §6). Model calls are in `calls.py`."""

from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import anyio
import anyio.to_thread
import httpx
from sqlalchemy import ColumnElement, and_, case, func, or_, select
from sqlalchemy import inspect as sa_inspect

from semestra.core.config import Settings
from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.http import safe_client
from semestra.core.security import encrypt, mask
from semestra.modules.ai import catalog, local_embedding, local_jobs, usage_limit
from semestra.modules.ai import local_ocr as ocr_local
from semestra.modules.ai.adapters import adapter_for
from semestra.modules.ai.adapters.base import Endpoint, ModelInfo
from semestra.modules.ai.llm import PURPOSE_NEEDS, PURPOSES, Purpose
from semestra.modules.ai.models import AiModelAssignment, AiProvider, AiUsageEvent
from semestra.modules.ai.resolve import (
    AiConfig,
    can_serve,
    check_choice,
    endpoint_for,
    instance_endpoint,
    load_config,
    provider_capabilities,
    resolve,
)
from semestra.modules.ai.runtime import runtime
from semestra.modules.ai.schemas import (
    AiStatusGet,
    Assignment,
    AssignmentList,
    AssignmentParamsInput,
    AssignmentUpdateInput,
    LocalModelDeleted,
    LocalModelDeleteInput,
    LocalModelDownload,
    LocalModelDownloadInput,
    LocalModels,
    ModelList,
    ModelOption,
    ModelParams,
    Provider,
    ProviderCheck,
    ProviderCreateInput,
    ProviderDeleted,
    ProviderUpdateInput,
    PurposeStatus,
    RecommendedModel,
    UsageDay,
    UsageInput,
    UsageLimit,
    UsageRow,
    UsageSummary,
    UsageTotals,
)

CHECK_TIMEOUT = httpx.Timeout(20.0, connect=10.0)

# --- providers ------------------------------------------------------------------------------


def to_schema(row: AiProvider) -> Provider:
    return Provider(
        id=row.id,
        kind=row.kind,  # pyright: ignore[reportArgumentType]
        display_name=row.display_name,
        base_url=row.base_url,
        key_hint=row.key_hint,
        capabilities=list(provider_capabilities(row)),
        capabilities_editable=catalog.KIND_INFO[row.kind].capabilities is None,  # pyright: ignore[reportArgumentType]
        enabled=row.enabled,
        max_concurrency=row.max_concurrency,
        prompt_cache=row.prompt_cache,  # pyright: ignore[reportArgumentType]
        last_checked_at=row.last_checked_at,
        last_error_code=row.last_error_code,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _get_row(ctx: SyncCtx, provider_id: str) -> AiProvider:
    row = ctx.db.get(AiProvider, provider_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("provider", provider_id)
    return row


def list_providers(ctx: SyncCtx) -> list[Provider]:
    rows = ctx.db.scalars(
        select(AiProvider)
        .where(AiProvider.user_id == ctx.user_id)
        .order_by(AiProvider.created_at, AiProvider.id)
    )
    return [to_schema(r) for r in rows]


def _invalid(field: str, code: str) -> AppError:
    return AppError("common.validation", 422, errors=[{"loc": [field], "code": code}])


def _clean_base_url(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    url = value.strip().rstrip("/")
    parsed = httpx.URL(url)
    if parsed.scheme not in ("http", "https") or not parsed.host:
        raise _invalid("base_url", "url")
    if parsed.userinfo or parsed.query or parsed.fragment:
        raise _invalid("base_url", "url")
    return url


async def _fetch_models(ctx: Ctx, ep: Endpoint) -> list[ModelInfo]:
    async with safe_client(ctx.settings, timeout=CHECK_TIMEOUT) as client:
        return await adapter_for(ep.kind).list_models(client, ep)


async def _check(ctx: Ctx, ep: Endpoint) -> None:
    """Verifies a key and URL by listing the provider's models (M06 §6)."""
    try:
        await _fetch_models(ctx, ep)
    except AppError as exc:
        raise AppError("ai.provider_check_failed", 400, reason=exc.code) from None


def _effective(ctx: SyncCtx) -> dict[Purpose, tuple[str | None, str] | None]:
    """Which provider and model each purpose resolves to now, to see what a change affected."""
    out: dict[Purpose, tuple[str | None, str] | None] = {}
    config = load_config(ctx)
    for purpose in PURPOSES:
        local = usage_limit.local_choice(ctx.settings, config, purpose)
        if local is not None:
            out[purpose] = (None, f"local:{local}")
            continue
        resolved = resolve(ctx.settings, config, purpose, with_key=False)
        out[purpose] = (resolved.endpoint.provider_id, resolved.model) if resolved else None
    return out


def _publish_changes(ctx: SyncCtx, before: dict[Purpose, tuple[str | None, str] | None]) -> None:
    """`ai.assignment.updated` for every purpose whose effective model changed, so M07 can
    rebuild vectors when the embedding model changes however it changed."""
    ctx.db.flush()
    after = _effective(ctx)
    for purpose in PURPOSES:
        if before[purpose] != after[purpose]:
            events.publish(ctx, "ai.assignment.updated", {"purpose": purpose})


async def create_provider(ctx: Ctx, inp: ProviderCreateInput) -> Provider:
    info = catalog.KIND_INFO[inp.kind]
    base_url = _clean_base_url(inp.base_url)
    key = inp.api_key.get_secret_value().strip() if inp.api_key else ""
    if info.needs_base_url and not base_url:
        raise _invalid("base_url", "missing")
    if info.needs_key and not key:
        raise _invalid("api_key", "missing")
    if info.capabilities is not None and inp.capabilities is not None:
        raise _invalid("capabilities", "not_editable")
    capabilities = (
        list(dict.fromkeys(inp.capabilities or catalog.DEFAULT_CHOSEN_CAPABILITIES[inp.kind]))
        if info.capabilities is None
        else []
    )
    row = AiProvider(
        user_id=ctx.user_id,
        kind=inp.kind,
        display_name=inp.display_name,
        base_url=base_url,
        api_key_encrypted=encrypt(ctx.settings, key) if key else None,
        key_hint=mask(key) if key else None,
        capabilities=capabilities,
        enabled=True,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    await _check(ctx, endpoint_for(ctx.settings, row))
    row.last_checked_at = ctx.now
    return await ctx.run(_insert_provider, row)


def _insert_provider(ctx: SyncCtx, row: AiProvider) -> Provider:
    before = _effective(ctx)
    ctx.db.add(row)
    ctx.db.flush()
    events.publish(ctx, "ai.provider.created", {"provider_id": row.id})
    _publish_changes(ctx, before)
    return to_schema(row)


async def update_provider(ctx: Ctx, inp: ProviderUpdateInput) -> Provider:
    # Read → check a new key or address with the provider → write (M00 §3.4).
    proposed = await ctx.run(_endpoint_to_check, inp)
    if proposed is not None:
        await _check(ctx, proposed)
    return await ctx.run(_apply_provider_update, inp, proposed is not None)


def _provider_changes(
    ctx: SyncCtx, row: AiProvider, inp: ProviderUpdateInput
) -> tuple[dict[str, Any], bool]:
    """The column values `inp` sets on `row`, and whether they change its key or address (so
    the provider has to be asked again)."""
    info = catalog.KIND_INFO[row.kind]  # pyright: ignore[reportArgumentType]
    sent = inp.model_fields_set
    changes: dict[str, Any] = {}
    recheck = False
    if "display_name" in sent:
        name = (inp.display_name or "").strip()
        if not name:
            raise _invalid("display_name", "missing")
        changes["display_name"] = name
    if "base_url" in sent:
        base_url = _clean_base_url(inp.base_url)
        if info.needs_base_url and not base_url:
            raise _invalid("base_url", "missing")
        recheck |= base_url != row.base_url
        changes["base_url"] = base_url
    if "api_key" in sent:
        key = inp.api_key.get_secret_value().strip() if inp.api_key else ""
        if info.needs_key and not key:
            raise _invalid("api_key", "missing")
        changes["api_key_encrypted"] = encrypt(ctx.settings, key) if key else None
        changes["key_hint"] = mask(key) if key else None
        recheck = True
    if "capabilities" in sent:
        if info.capabilities is not None:
            raise _invalid("capabilities", "not_editable")
        changes["capabilities"] = list(dict.fromkeys(inp.capabilities or []))
    if "enabled" in sent and inp.enabled is not None:
        changes["enabled"] = inp.enabled
    if "max_concurrency" in sent:
        changes["max_concurrency"] = inp.max_concurrency
    if "prompt_cache" in sent and inp.prompt_cache is not None:
        if row.kind != "anthropic":
            raise _invalid("prompt_cache", "not_editable")
        changes["prompt_cache"] = inp.prompt_cache
    return changes, recheck


def _endpoint_to_check(ctx: SyncCtx, inp: ProviderUpdateInput) -> Endpoint | None:
    """The endpoint the update would leave, when it changes the key or address; nothing is
    written yet."""
    row = _get_row(ctx, inp.id)
    changes, recheck = _provider_changes(ctx, row, inp)
    if not recheck:
        return None
    values = {a.key: getattr(row, a.key) for a in sa_inspect(AiProvider).column_attrs}
    return endpoint_for(ctx.settings, AiProvider(**(values | changes)))


def _apply_provider_update(ctx: SyncCtx, inp: ProviderUpdateInput, checked: bool) -> Provider:
    row = _get_row(ctx, inp.id)  # deleted while the provider was asked: not found
    before = _effective(ctx)
    changes, _ = _provider_changes(ctx, row, inp)
    for name, value in changes.items():
        setattr(row, name, value)
    if checked:
        row.last_checked_at = ctx.now
        row.last_error_code = None
        runtime(ctx.state).forget_provider(row.id)
    row.updated_at = ctx.now
    events.publish(ctx, "ai.provider.updated", {"provider_id": row.id})
    _publish_changes(ctx, before)
    return to_schema(row)


def delete_provider(ctx: SyncCtx, provider_id: str) -> ProviderDeleted:
    row = _get_row(ctx, provider_id)
    before = _effective(ctx)
    cleared = list(
        ctx.db.scalars(
            select(AiModelAssignment.purpose).where(
                AiModelAssignment.user_id == ctx.user_id,
                AiModelAssignment.provider_id == provider_id,
            )
        )
    )
    # Its purposes go back to Auto, keeping their parameters.
    for assignment in ctx.db.scalars(
        select(AiModelAssignment).where(
            AiModelAssignment.user_id == ctx.user_id,
            AiModelAssignment.provider_id == provider_id,
        )
    ):
        _save_assignment(ctx, assignment, assignment.purpose, None, None, assignment.params)  # pyright: ignore[reportArgumentType]
    ctx.db.flush()
    ctx.db.delete(row)
    events.publish(ctx, "ai.provider.deleted", {"provider_id": provider_id})
    _publish_changes(ctx, before)
    return ProviderDeleted(id=provider_id, cleared_purposes=cleared)  # pyright: ignore[reportArgumentType]


async def test_provider(ctx: Ctx, provider_id: str) -> ProviderCheck:
    row = await ctx.run(_get_row, provider_id)
    error: str | None = None
    try:
        await _fetch_models(ctx, endpoint_for(ctx.settings, row))
    except AppError as exc:
        error = exc.code
    row.last_checked_at = ctx.now
    row.last_error_code = error
    runtime(ctx.state).forget_provider(row.id)
    return ProviderCheck(ok=error is None, error_code=error, checked_at=ctx.now)


async def provider_models(ctx: Ctx, provider_id: str) -> ModelList:
    row = await ctx.run(_get_row, provider_id)
    rt = runtime(ctx.state)
    key = (row.id, row.updated_at.isoformat())
    cached = rt.cached_models(key, ctx.now)
    if cached is not None:
        models = cached.models
    else:
        error_code: str | None = None
        try:
            models = await _fetch_models(ctx, endpoint_for(ctx.settings, row))
        except AppError as exc:
            # Not an error of this request: the model is typed by name, and the provider is not
            # asked again for a few minutes, so opening the models page never waits on it. Why
            # it failed shows on the provider (an invalid key, ...).
            models = None
            error_code = exc.code
        rt.cache_models(key, ctx.now, models)
        rt.mark_provider(
            ctx.state, row.id, user_id=ctx.user_id, error_code=error_code, checked_at=ctx.now
        )
    return ModelList(
        items=[
            ModelOption(
                id=m.id,
                display_name=m.display_name,
                kind=m.kind or catalog.model_kind(m.id, row.kind, row.base_url),
            )
            for m in models or []
        ],
        manual_entry=not models and (models is None or row.kind in catalog.COMPATIBLE_KINDS),
    )


async def check_model_choice(ctx: Ctx, purpose: Purpose, provider_id: str, model: str) -> None:
    """A model picked for one use (Sem's model for a conversation): on one of the user's enabled
    providers that can serve the purpose, and among its models when the provider lists them
    (a provider that cannot list them takes any name, as in the AI settings)."""
    await ctx.run(check_choice, purpose, provider_id)
    listed = await provider_models(ctx, provider_id)
    item = next((item for item in listed.items if item.id == model), None)
    if listed.items and item is None:
        raise _invalid("model", "unknown")
    # A model known to produce something else (embeddings for a chat, speech) cannot serve it.
    wanted = "embedding" if purpose == "embedding" else "text"
    if item is not None and item.kind not in (None, wanted):
        raise _invalid("model", "unsuitable")


# --- assignments ----------------------------------------------------------------------------


def _recommended(ctx: SyncCtx, purpose: Purpose) -> RecommendedModel | None:
    rows = ctx.db.scalars(
        select(AiProvider)
        .where(AiProvider.user_id == ctx.user_id, AiProvider.enabled.is_(True))
        .order_by(AiProvider.created_at, AiProvider.id)
    )
    for row in rows:
        model = catalog.default_model(row.kind, purpose)
        if model and can_serve(provider_capabilities(row), purpose):
            return RecommendedModel(provider_id=row.id, model=model)
    return None


def list_assignments(ctx: SyncCtx) -> AssignmentList:
    rows = {
        a.purpose: a
        for a in ctx.db.scalars(
            select(AiModelAssignment).where(AiModelAssignment.user_id == ctx.user_id)
        )
    }
    items: list[Assignment] = []
    for purpose in PURPOSES:
        row = rows.get(purpose)
        items.append(
            Assignment(
                purpose=purpose,
                provider_id=row.provider_id if row else None,
                model=row.model if row else None,
                params=ModelParams(**row.params) if row else ModelParams(),
                recommended=_recommended(ctx, purpose),
            )
        )
    return AssignmentList(items=items)


async def update_assignment(ctx: Ctx, inp: AssignmentUpdateInput) -> AssignmentList:
    """Choose a purpose's model. Its parameters stay unless `params` is sent."""
    if inp.provider_id is None and inp.model is not None and inp.purpose == "embedding":
        before, row = await ctx.run(_assignment_before, inp.purpose)
        model = _local_model(ctx.settings, inp.purpose, inp.model)
        # A Hugging Face model the server cannot use is refused before it is saved.
        await local_embedding.check(ctx.settings, model)
        # Not fetched yet: it downloads the first time it is needed, or from the settings row.
        return await ctx.run(
            _save_choice, before, row, inp.purpose, None, model, _assignment_params(inp, row)
        )
    return await ctx.run(_update_assignment, inp)


def _assignment_before(
    ctx: SyncCtx, purpose: Purpose
) -> tuple[dict[Purpose, tuple[str | None, str] | None], AiModelAssignment | None]:
    before = _effective(ctx)
    return before, ctx.db.get(AiModelAssignment, (ctx.user_id, purpose))


def _assignment_params(inp: AssignmentUpdateInput, row: AiModelAssignment | None) -> dict[str, Any]:
    kept: dict[str, Any] = row.params if row is not None else {}
    return inp.params.model_dump(exclude_none=True) if inp.params is not None else kept


def _local_model(settings: Settings, purpose: Purpose, model: str) -> str:
    """A model this self-hosted server runs itself, as the user typed it."""
    model = model.strip()
    if purpose == "ocr":
        if not ocr_local.available(settings) or model not in ocr_local.MODELS:
            raise _invalid("model", "unknown")
    else:
        if not local_embedding.available(settings) or not local_embedding.valid(settings, model):
            raise _invalid("model", "unknown")
    return model


def _update_assignment(ctx: SyncCtx, inp: AssignmentUpdateInput) -> AssignmentList:
    before, row = _assignment_before(ctx, inp.purpose)
    params = _assignment_params(inp, row)
    provider_id: str | None = None
    model: str | None = None
    if inp.provider_id is None and inp.model is not None and inp.purpose in ("ocr", "embedding"):
        # A model this self-hosted server runs itself.
        model = _local_model(ctx.settings, inp.purpose, inp.model)
        # Not fetched yet: it downloads the first time it is needed, or from the settings row.
    elif inp.provider_id is not None:
        provider = _get_row(ctx, inp.provider_id)
        if not can_serve(provider_capabilities(provider), inp.purpose):
            raise AppError("ai.capability_unsupported", 400, capability=PURPOSE_NEEDS[inp.purpose])
        if not inp.model or not inp.model.strip():
            raise _invalid("model", "missing")
        provider_id, model = provider.id, inp.model.strip()
    return _save_choice(ctx, before, row, inp.purpose, provider_id, model, params)


def _save_choice(
    ctx: SyncCtx,
    before: dict[Purpose, tuple[str | None, str] | None],
    row: AiModelAssignment | None,
    purpose: Purpose,
    provider_id: str | None,
    model: str | None,
    params: dict[str, Any],
) -> AssignmentList:
    _save_assignment(ctx, row, purpose, provider_id, model, params)
    _publish_changes(ctx, before)
    return list_assignments(ctx)


def update_assignment_params(ctx: SyncCtx, inp: AssignmentParamsInput) -> AssignmentList:
    """A purpose's model parameters, kept whichever model serves it."""
    row = ctx.db.get(AiModelAssignment, (ctx.user_id, inp.purpose))
    provider_id = row.provider_id if row is not None else None
    model = row.model if row is not None else None
    _save_assignment(
        ctx, row, inp.purpose, provider_id, model, inp.params.model_dump(exclude_none=True)
    )
    ctx.db.flush()
    return list_assignments(ctx)


def _save_assignment(
    ctx: SyncCtx,
    row: AiModelAssignment | None,
    purpose: Purpose,
    provider_id: str | None,
    model: str | None,
    params: dict[str, Any],
) -> None:
    """Writes a purpose's choice; "Auto" with no parameters is no row at all."""
    if provider_id is None and model is None and not params:
        if row is not None:
            ctx.db.delete(row)
        return
    if row is None:
        ctx.db.add(
            AiModelAssignment(
                user_id=ctx.user_id,
                purpose=purpose,
                provider_id=provider_id,
                model=model,
                params=params,
            )
        )
        return
    row.provider_id, row.model, row.params = provider_id, model, params


# --- status ---------------------------------------------------------------------------------


# Errors of a provider the user has to fix in its settings; any other failure may pass.
PROVIDER_ERRORS = frozenset({"ai.invalid_key", "ai.out_of_credit", "ai.provider_unreachable"})


def _limit_and_config(ctx: SyncCtx) -> tuple[UsageLimit, AiConfig]:
    return usage_limit.state(ctx), load_config(ctx)


async def status(ctx: Ctx) -> AiStatusGet:
    items: list[PurposeStatus] = []
    limit, config = await ctx.run(_limit_and_config)
    by_id = {p.id: p for p in config.providers}
    # Whether anything is connected: then a purpose nothing serves is "unsupported".
    connected = bool(config.providers) or instance_endpoint(ctx.settings) is not None
    for purpose in PURPOSES:
        local = usage_limit.local_choice(ctx.settings, config, purpose)
        if local is not None:
            items.append(
                PurposeStatus(
                    purpose=purpose,
                    available=True,
                    source="local",
                    provider_id=None,
                    provider_kind=None,
                    provider_name=None,
                    model=local,
                )
            )
            continue
        resolved = resolve(ctx.settings, config, purpose, with_key=False)
        if resolved is None:
            items.append(
                PurposeStatus(
                    purpose=purpose,
                    available=False,
                    source=None,
                    provider_id=None,
                    provider_kind=None,
                    provider_name=None,
                    model=None,
                    reason="unsupported" if connected else "no_provider",
                )
            )
            continue
        ep = resolved.endpoint
        row = by_id.get(ep.provider_id or "")
        error = row.last_error_code if row is not None else None
        items.append(
            PurposeStatus(
                purpose=purpose,
                available=True,
                source=resolved.source,
                provider_id=ep.provider_id,
                provider_kind=ep.kind,  # pyright: ignore[reportArgumentType]
                provider_name=ep.display_name if ep.provider_id else None,
                model=resolved.model,
                provider_error=error if error in PROVIDER_ERRORS else None,
                usage_limited=limit.reached and usage_limit.counted(ctx, resolved),
            )
        )
    local_models: list[LocalModels] = []
    if ocr_local.available(ctx.settings):
        # The download shown in the OCR row is for the model that row uses.
        chosen = ocr_local.choice(ctx.settings, config)
        local_models.append(
            LocalModels(
                purpose="ocr",
                models=list(ocr_local.MODELS),
                default=ocr_local.default_model(ctx.settings),
                downloaded=(ocr_done := [m for m in ocr_local.MODELS if ocr_local.downloaded(m)]),
                sizes=await anyio.to_thread.run_sync(
                    lambda: {m: ocr_local.size(m) for m in ocr_done}
                ),
                downloading=ocr_local.downloading(),
                download_job=(
                    await ctx.run(local_jobs.latest_download, "ocr", chosen) if chosen else None
                ),
            )
        )
    if local_embedding.available(ctx.settings):
        settings = ctx.settings
        chosen = local_embedding.choice(settings, config)
        models = [*local_embedding.PRESETS, *local_embedding.custom_models(settings)]
        if chosen and chosen not in models:
            models.append(chosen)
        local_models.append(
            LocalModels(
                purpose="embedding",
                models=models,
                default=local_embedding.default_model(settings),
                downloaded=(done := [m for m in models if local_embedding.downloaded(settings, m)]),
                sizes=await anyio.to_thread.run_sync(
                    lambda: {m: local_embedding.size(settings, m) for m in done}
                ),
                downloading=local_embedding.downloading(),
                download_job=(
                    await ctx.run(local_jobs.latest_download, "embedding", chosen)
                    if chosen
                    else None
                ),
                custom=settings.local_embedding_custom,
            )
        )
    return AiStatusGet(items=items, usage_limit=limit, local=local_models)


def download_local_model(ctx: SyncCtx, inp: LocalModelDownloadInput) -> LocalModelDownload:
    """Starts downloading a model this server runs itself, unless it is already here."""
    model = inp.model or usage_limit.local_choice(ctx.settings, load_config(ctx), inp.purpose)
    if inp.purpose == "ocr":
        ok = ocr_local.available(ctx.settings) and model in ocr_local.MODELS
    else:
        ok = (
            local_embedding.available(ctx.settings)
            and model is not None
            and local_embedding.valid(ctx.settings, model)
        )
    if not ok or model is None:
        raise _invalid("model", "unknown")
    job = local_jobs.start_download(ctx, inp.purpose, model)
    return LocalModelDownload(job_id=job.id if job is not None else None)


async def delete_local_model(ctx: Ctx, inp: LocalModelDeleteInput) -> LocalModelDeleted:
    """Removes a downloaded local model from this server, for every user of it. Whoever uses it
    gets it downloaded again the next time it is needed (OCR at once; embedding with the next
    file, while search matches keywords only meanwhile)."""
    settings = ctx.settings
    if inp.purpose == "ocr":
        ok = ocr_local.available(settings) and inp.model in ocr_local.MODELS
        here = ok and ocr_local.downloaded(inp.model)
        busy = inp.model in ocr_local.downloading()
    else:
        ok = local_embedding.available(settings) and local_embedding.valid(settings, inp.model)
        here = ok and local_embedding.downloaded(settings, inp.model)
        busy = inp.model in local_embedding.downloading()
    if not here:
        raise not_found("local_model", inp.model)
    if busy:
        raise AppError("ai.local_model_busy", 409, model=inp.model)
    if inp.purpose == "ocr":
        await anyio.to_thread.run_sync(ocr_local.delete, inp.model)
    else:
        await anyio.to_thread.run_sync(local_embedding.delete, settings, inp.model)
    events.publish(ctx, "ai.local_model.deleted", {"purpose": inp.purpose, "model": inp.model})
    return LocalModelDeleted(purpose=inp.purpose, model=inp.model)


# --- usage ----------------------------------------------------------------------------------


class _Acc:
    def __init__(self) -> None:
        self.calls = 0
        self.errors = 0
        self.input_tokens = 0
        self.cached_tokens = 0
        self.output_tokens = 0
        self.cost: float | None = None
        self.cost_complete = True

    def add(self, row: Any) -> None:
        """Adds a group of calls summed up by the database (`usage_summary`)."""
        self.calls += row.calls
        self.errors += row.errors
        self.input_tokens += row.input_tokens
        self.cached_tokens += row.cached_tokens
        self.output_tokens += row.output_tokens
        if row.cost is not None:
            self.cost = round((self.cost or 0.0) + row.cost, 6)
        if row.unpriced:
            self.cost_complete = False

    def totals(self) -> UsageTotals:
        return UsageTotals(
            calls=self.calls,
            errors=self.errors,
            input_tokens=self.input_tokens,
            cached_tokens=self.cached_tokens,
            output_tokens=self.output_tokens,
            cost_usd=self.cost,
        )

    def row(self, key: str) -> UsageRow:
        return UsageRow(key=key, cost_complete=self.cost_complete, **self.totals().model_dump())


def _rows(groups: dict[str, _Acc]) -> list[UsageRow]:
    return sorted(
        (acc.row(key) for key, acc in groups.items()),
        key=lambda r: (-(r.input_tokens + r.output_tokens), r.key),
    )


def _local_day(column: Any, tz: ZoneInfo, first: datetime, last: datetime) -> ColumnElement[str]:
    """`column`'s day in `tz`, worked out by SQLite. SQLite knows no time zones, only fixed
    offsets, so the span is cut where the zone's offset changes (daylight saving time) and each
    piece shifts by its own offset."""
    pieces: list[tuple[datetime, int]] = []  # (until, offset in minutes)
    at, offset = first, _offset(tz, first)
    # Checked once a day: no zone changes its offset and back within one day.
    while at < last:
        step = min(at + timedelta(days=1), last)
        if _offset(tz, step) != offset:
            # Offsets change on a whole second: find it exactly, in whole POSIX seconds.
            low, high = int(at.timestamp()), int(step.timestamp())
            while high - low > 1:
                mid = (low + high) // 2
                low, high = (mid, high) if _offset(tz, _utc(mid)) == offset else (low, mid)
            change = _utc(high)
            pieces.append((change, offset))
            offset = _offset(tz, change)
            step = change
        at = step
    shifted = [func.date(column, f"{minutes:+d} minutes") for _, minutes in pieces]
    shifted.append(func.date(column, f"{offset:+d} minutes"))
    if not pieces:
        return shifted[0]
    whens = [(column < until, expr) for (until, _), expr in zip(pieces, shifted, strict=False)]
    return case(*whens, else_=shifted[-1])


def _utc(seconds: int) -> datetime:
    return datetime.fromtimestamp(seconds, UTC)


def _offset(tz: ZoneInfo, at: datetime) -> int:
    delta = at.astimezone(tz).utcoffset()
    return int(delta.total_seconds() // 60) if delta else 0


def usage_summary(ctx: SyncCtx, inp: UsageInput) -> UsageSummary:
    try:
        tz = ZoneInfo(inp.tz)
    except ZoneInfoNotFoundError, ValueError:
        raise _invalid("tz", "timezone") from None
    today = ctx.now.astimezone(tz).date()
    end_day = inp.end or today
    start_day = inp.start or (end_day - timedelta(days=inp.days - 1) if inp.days else None)
    if start_day is not None and start_day > end_day:
        raise _invalid("start", "after_end")
    mine = [
        AiUsageEvent.user_id == ctx.user_id,
        AiUsageEvent.created_at < datetime.combine(end_day + timedelta(days=1), time.min, tz),
    ]
    if start_day is not None:
        mine.append(AiUsageEvent.created_at >= datetime.combine(start_day, time.min, tz))
    first = ctx.db.scalar(select(func.min(AiUsageEvent.created_at)).where(*mine))
    total = _Acc()
    days: defaultdict[tuple[Any, str], _Acc] = defaultdict(_Acc)
    purposes: defaultdict[str, _Acc] = defaultdict(_Acc)
    modules: defaultdict[str, _Acc] = defaultdict(_Acc)
    models: defaultdict[str, _Acc] = defaultdict(_Acc)
    if first is not None:
        # Summed by the database per day and kind of call: a busy year is tens of thousands
        # of calls, but only a few hundred groups.
        last = datetime.combine(end_day + timedelta(days=1), time.min, tz)
        day = _local_day(AiUsageEvent.created_at, tz, first, last).label("day")
        keys = (
            day,
            AiUsageEvent.purpose,
            AiUsageEvent.source_module,
            AiUsageEvent.provider_kind,
            AiUsageEvent.model,
        )
        unpriced = and_(
            AiUsageEvent.cost_usd_estimate.is_(None),
            or_(AiUsageEvent.input_tokens > 0, AiUsageEvent.output_tokens > 0),
        )
        result = ctx.db.execute(
            select(
                *keys,
                func.count().label("calls"),
                func.sum(case((AiUsageEvent.status == "error", 1), else_=0)).label("errors"),
                func.sum(AiUsageEvent.input_tokens).label("input_tokens"),
                func.coalesce(func.sum(AiUsageEvent.cached_tokens), 0).label("cached_tokens"),
                func.sum(AiUsageEvent.output_tokens).label("output_tokens"),
                func.sum(AiUsageEvent.cost_usd_estimate).label("cost"),
                func.max(case((unpriced, 1), else_=0)).label("unpriced"),
            )
            .where(*mine)
            .group_by(*keys)
        )
        for row in result:
            local = date.fromisoformat(row.day)
            total.add(row)
            days[(local, row.purpose)].add(row)
            purposes[row.purpose].add(row)
            modules[row.source_module].add(row)
            models[f"{row.provider_kind}/{row.model}"].add(row)
    by_day = [
        UsageDay(
            date=day,
            purpose=purpose,  # pyright: ignore[reportArgumentType]
            calls=acc.calls,
            input_tokens=acc.input_tokens,
            output_tokens=acc.output_tokens,
            cost_usd=acc.cost,
            cost_complete=acc.cost_complete,
        )
        for (day, purpose), acc in sorted(days.items())
    ]
    if start_day is None:
        start_day = min((day for day, _ in days), default=end_day)
    return UsageSummary(
        since=datetime.combine(start_day, time.min, tz),
        until=end_day,
        totals=total.totals(),
        cost_complete=total.cost_complete,
        by_day=by_day,
        by_purpose=_rows(purposes),
        by_module=_rows(modules),
        by_model=_rows(models),
    )
