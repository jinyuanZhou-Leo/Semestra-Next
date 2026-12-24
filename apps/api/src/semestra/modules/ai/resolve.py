"""Which provider and model serve a purpose for the current user (M06 §4)."""

from dataclasses import dataclass, replace

from cryptography.fernet import InvalidToken
from sqlalchemy import select

from semestra.core.config import Settings
from semestra.core.context import SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.security import decrypt
from semestra.modules.ai import catalog
from semestra.modules.ai.adapters.base import Endpoint, ModelParams
from semestra.modules.ai.llm import PURPOSE_NEEDS, ProviderCapability, Purpose
from semestra.modules.ai.models import AiModelAssignment, AiProvider
from semestra.modules.ai.schemas import Source


@dataclass(frozen=True)
class Resolved:
    purpose: Purpose
    endpoint: Endpoint
    model: str
    params: ModelParams
    source: Source


def provider_capabilities(row: AiProvider) -> tuple[ProviderCapability, ...]:
    fixed = catalog.KIND_INFO[row.kind].capabilities  # pyright: ignore[reportArgumentType]
    return fixed if fixed is not None else tuple(row.capabilities)  # pyright: ignore[reportReturnType]


def endpoint_for(settings: Settings, row: AiProvider, *, with_key: bool = True) -> Endpoint:
    key = None
    if row.api_key_encrypted and with_key:
        try:
            key = decrypt(settings, row.api_key_encrypted)
        except InvalidToken:  # the encryption key changed: the user has to enter the key again
            raise AppError("ai.invalid_key", 400) from None
    info = catalog.KIND_INFO[row.kind]  # pyright: ignore[reportArgumentType]
    return Endpoint(
        kind=row.kind,
        base_url=row.base_url or info.default_base_url or "",
        api_key=key,
        capabilities=provider_capabilities(row),
        provider_id=row.id,
        display_name=row.display_name,
        max_concurrency=row.max_concurrency,
        cache_hour=row.kind == "anthropic" and row.prompt_cache == "1h",
    )


def instance_endpoint(settings: Settings) -> Endpoint | None:
    """The self-hosted instance's shared provider from `SEMESTRA_INSTANCE_AI_*`, if any."""
    kind = settings.instance_ai_kind
    if not kind:
        return None
    info = catalog.KIND_INFO[kind]
    capabilities: list[ProviderCapability] = []
    if settings.instance_ai_chat_model:
        capabilities.extend(("chat", "tools", "structured"))
        # Local and compatible endpoints are mostly text-only.
        if kind != "ollama" and kind not in catalog.COMPATIBLE_KINDS:
            capabilities.append("vision")
    if settings.instance_ai_embedding_model:
        capabilities.append("embedding")
    return Endpoint(
        kind=kind,
        base_url=settings.instance_ai_base_url or info.default_base_url or "",
        api_key=settings.instance_ai_api_key or None,
        capabilities=tuple(capabilities),
        provider_id=None,
        display_name="instance",
        max_concurrency=settings.instance_ai_max_concurrency or None,
    )


def _instance_model(settings: Settings, purpose: Purpose) -> str | None:
    if purpose == "embedding":
        return settings.instance_ai_embedding_model or None
    return settings.instance_ai_chat_model or None


def can_serve(capabilities: tuple[ProviderCapability, ...], purpose: Purpose) -> bool:
    return PURPOSE_NEEDS[purpose] in capabilities


@dataclass(frozen=True)
class AiConfig:
    """What the rules of M06 §4 look at for one user: the enabled providers, oldest first, and
    the choice made for each purpose. Read once with `load_config`; `resolve` only reads it."""

    providers: tuple[AiProvider, ...]
    assignments: dict[str, AiModelAssignment]

    def assignment(self, purpose: Purpose) -> AiModelAssignment | None:
        return self.assignments.get(purpose)


def load_config(ctx: SyncCtx) -> AiConfig:
    providers = (
        ctx.db.scalars(
            select(AiProvider)
            .where(AiProvider.user_id == ctx.user_id, AiProvider.enabled.is_(True))
            .order_by(AiProvider.created_at, AiProvider.id)
        )
    ).all()
    assignments = (
        ctx.db.scalars(select(AiModelAssignment).where(AiModelAssignment.user_id == ctx.user_id))
    ).all()
    return AiConfig(tuple(providers), {a.purpose: a for a in assignments})


def resolve(
    settings: Settings, config: AiConfig, purpose: Purpose, *, with_key: bool = True
) -> Resolved | None:
    """Rules of M06 §4, in order; None when nothing can serve the purpose. `with_key=False`
    leaves the key encrypted (enough to report the status)."""
    by_id = {p.id: p for p in config.providers}

    # 1. The user's choice for this purpose (ignored while its provider is turned off, or once
    #    the capability it needs was unticked on an editable provider).
    assignment = config.assignment(purpose)
    # The purpose's parameters, whichever model serves it.
    params = ModelParams(**assignment.params) if assignment is not None else ModelParams()
    # (A local OCR choice has no provider; `local_ocr.choice` handles it before this.)
    row = by_id.get(assignment.provider_id or "") if assignment is not None else None
    if (
        assignment is not None
        and assignment.model
        and row is not None
        and can_serve(provider_capabilities(row), purpose)
    ):
        return Resolved(
            purpose,
            endpoint_for(settings, row, with_key=with_key),
            assignment.model,
            params,
            "assignment",
        )

    # Images are read by the model chosen for reading files: both pull the same details out of what
    # the user hands in, so one choice covers them. Only with a provider whose models all see
    # images; elsewhere a capability says what some model there can do, not this one.
    if purpose == "vision":
        reading = resolve(settings, config, "extraction", with_key=with_key)
        fixed = reading and catalog.KIND_INFO[reading.endpoint.kind].capabilities  # pyright: ignore[reportArgumentType]
        if reading and fixed and can_serve(fixed, purpose):
            return replace(reading, purpose=purpose, params=params)

    # 2. Any enabled provider that can do it, with that provider's recommended model.
    for row in config.providers:
        model = catalog.default_model(row.kind, purpose)
        if model and can_serve(provider_capabilities(row), purpose):
            return Resolved(
                purpose,
                endpoint_for(settings, row, with_key=with_key),
                model,
                params,
                "default",
            )

    # (A paid plan would go here: an active subscription → the platform provider, with a quota
    # check raising `ai.quota_exceeded`. Not implemented; BYOK only for now.)

    # 3. The instance-wide provider of a self-hosted deployment.
    instance = instance_endpoint(settings)
    model = _instance_model(settings, purpose)
    if instance is not None and model and can_serve(instance.capabilities, purpose):
        return Resolved(purpose, instance, model, params, "instance")

    # OCR split off from vision later: whatever reads images can read scanned pages, e.g. a
    # compatible endpoint the user gave a vision model but no OCR model.
    if purpose == "ocr":
        vision = resolve(settings, config, "vision", with_key=with_key)
        return replace(vision, purpose="ocr") if vision is not None else None
    return None


def required(resolved: Resolved | None, purpose: Purpose) -> Resolved:
    if resolved is None:
        # 4. Nothing configured: the frontend shows a quiet "connect AI" hint.
        raise AppError("ai.not_configured", 409, purpose=purpose)
    return resolved


def resolve_provider(ctx: SyncCtx, purpose: Purpose) -> Resolved:
    """What serves `purpose`, for a module making one call (`ai.not_configured` when nothing
    does). Code that asks about several purposes loads the config once and calls `resolve`."""
    return required(resolve(ctx.settings, load_config(ctx), purpose), purpose)


def check_choice(ctx: SyncCtx, purpose: Purpose, provider_id: str) -> None:
    """A model picked for one use (Sem's model for a conversation) must be on one of the user's
    enabled providers that can serve the purpose."""
    config = load_config(ctx)
    row = next((p for p in config.providers if p.id == provider_id), None)
    if row is None or not can_serve(provider_capabilities(row), purpose):
        raise not_found("provider", provider_id)


def resolve_choice(ctx: SyncCtx, purpose: Purpose, provider_id: str, model: str) -> Resolved:
    """`model` of the provider picked for one use; what the AI settings choose when that provider
    is gone, turned off or no longer serves the purpose. The settings' parameters go with it only
    when it is the model the settings choose."""
    config = load_config(ctx)
    row = next((p for p in config.providers if p.id == provider_id), None)
    if row is None or not can_serve(provider_capabilities(row), purpose):
        return required(resolve(ctx.settings, config, purpose), purpose)
    # The settings' parameters (reasoning effort, thinking budget) were set for their own model:
    # another model, of the same provider or not, may not take them or read them differently.
    assignment = config.assignment(purpose)
    same = assignment is not None and (assignment.provider_id, assignment.model) == (
        provider_id,
        model,
    )
    params = ModelParams(**assignment.params) if same and assignment else ModelParams()
    return Resolved(purpose, endpoint_for(ctx.settings, row), model, params, "assignment")
