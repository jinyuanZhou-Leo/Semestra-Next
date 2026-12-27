"""Preferences, scoped configuration values and UI state (M11)."""

import json
from collections.abc import Sequence
from typing import Any, cast

from pydantic import BaseModel, JsonValue, ValidationError
from sqlalchemy import delete, or_, select

from semestra.core.capability import registry
from semestra.core.config import Settings
from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.auth.models import AuthUser
from semestra.modules.auth.service import set_locale_cache
from semestra.modules.settings.models import SettingsPreferences, SettingsUiState, SettingsValue
from semestra.modules.settings.registry import (
    LEVELS,
    ScopeChain,
    ScopeType,
    SettingsDef,
    resolve_scope,
    resolve_scopes,
    settings_registry,
)
from semestra.modules.settings.schemas import (
    UI_STATE_VALUE_MAX_BYTES,
    InheritedValue,
    Preferences,
    PreferencesUpdateInput,
    ResolvedSettings,
    SettingsSchemaList,
    SettingsSchemaOut,
    UiStateItems,
    ValuesUpdateInput,
    WeekStart,
)

# --- preferences ----------------------------------------------------------------------------

_NULLABLE_PREFERENCES = {"locale", "active_program_id"}
_DEFAULTS: dict[str, Any] = {
    "locale": None,
    "theme": "system",
    "accent": "blue",
    "time_format": "auto",
    "reduce_motion": "system",
    "start_page": "today",
    "keep_course_tab": True,
    "holiday_touches": True,
    "active_program_id": None,
}


def default_week_start(locale: str | None) -> WeekStart:
    """The week start of an account that has not chosen one: Monday if its language is Chinese,
    else Sunday. Read from the account's language (`auth_users.locale`: the one chosen at sign-up
    or last in settings, empty after "follow the browser"), never from a request, so every reader
    gets the same week numbers (M11 §2)."""
    return 1 if locale is not None and locale.startswith("zh") else 7


def _preferences_out(ctx: SyncCtx, row: SettingsPreferences | None) -> Preferences:
    if row is None:
        user = ctx.db.get(AuthUser, ctx.user_id)
        week_start = default_week_start(user.locale if user is not None else None)
        return Preferences(**_DEFAULTS, week_start=week_start, updated_at=None)
    return Preferences.model_validate(row, from_attributes=True)


def get_preferences(ctx: SyncCtx) -> Preferences:
    return _preferences_out(ctx, ctx.db.get(SettingsPreferences, ctx.user_id))


def update_preferences(ctx: SyncCtx, inp: PreferencesUpdateInput) -> Preferences:
    sent = inp.model_fields_set
    bad = sorted(f for f in sent if getattr(inp, f) is None and f not in _NULLABLE_PREFERENCES)
    if bad:
        raise AppError(
            "settings.invalid_value",
            422,
            errors=[{"loc": [f], "code": "none_not_allowed"} for f in bad],
        )
    row = ctx.db.get(SettingsPreferences, ctx.user_id)
    current = _preferences_out(ctx, row)
    changed = sorted(f for f in sent if getattr(current, f) != getattr(inp, f))
    if not changed:
        return current
    if row is None:
        # The first change keeps the default week start: it no longer depends on the language.
        row = SettingsPreferences(user_id=ctx.user_id, **_DEFAULTS, week_start=current.week_start)
        ctx.db.add(row)
    for field in changed:
        setattr(row, field, getattr(inp, field))
    row.updated_at = ctx.now
    if "locale" in changed:
        set_locale_cache(ctx, row.locale)
    ctx.db.flush()
    events.publish(ctx, "settings.preferences.updated", {"fields": changed})
    return _preferences_out(ctx, row)


# --- scoped values --------------------------------------------------------------------------


def _check_level(definition: SettingsDef, level: ScopeType) -> None:
    if level not in definition.levels:
        raise AppError(
            "settings.level_not_allowed", 422, namespace=definition.namespace, level=level
        )


def _scope_id_for_storage(level: ScopeType, chain_id: str | None) -> str:
    return "" if level == "account" else (chain_id or "")


def _layers(definition: SettingsDef, chain: ScopeChain) -> list[tuple[ScopeType, str]]:
    """The (level, stored scope id) pairs that apply to the chain, lowest priority first."""
    return [
        (level, scope_id)
        for level in LEVELS
        if level in definition.levels and (scope_id := chain.id_for(level)) is not None
    ]


def _layer_rows_many(
    ctx: SyncCtx, definition: SettingsDef, chains: Sequence[ScopeChain]
) -> list[list[tuple[ScopeType, SettingsValue | None]]]:
    """For each chain, the rows of its levels, lowest priority first: one read for all."""
    layers = [_layers(definition, chain) for chain in chains]
    wanted = {pair for chain_layers in layers for pair in chain_layers}
    rows = (
        (
            ctx.db.scalars(
                select(SettingsValue).where(
                    SettingsValue.user_id == ctx.user_id,
                    SettingsValue.namespace == definition.namespace,
                    or_(
                        *[
                            (SettingsValue.scope_type == level)
                            & (SettingsValue.scope_id == scope_id)
                            for level, scope_id in sorted(wanted)
                        ]
                    ),
                )
            )
        ).all()
        if wanted
        else []
    )
    by_scope = {(r.scope_type, r.scope_id): r for r in rows}
    return [[(level, by_scope.get((level, sid))) for level, sid in ls] for ls in layers]


def _layer_rows(
    ctx: SyncCtx, definition: SettingsDef, chain: ScopeChain
) -> list[tuple[ScopeType, SettingsValue | None]]:
    """Rows of the levels that apply to the chain, lowest priority first."""
    return (_layer_rows_many(ctx, definition, [chain]))[0]


def _effective(
    definition: SettingsDef, layers: list[tuple[ScopeType, SettingsValue | None]]
) -> tuple[dict[str, Any], dict[str, str]]:
    """Merge the explicit keys level by level, then complete with the schema defaults.

    Stored data can outlive its schema (a field removed or tightened in an update); such keys
    fall back to the default instead of breaking every page that reads the namespace.
    """
    fields = definition.schema.model_fields
    explicit: dict[str, Any] = {}
    sources: dict[str, str] = {}
    for level, row in layers:
        for key, value in (row.data if row else {}).items():
            if key in fields:
                explicit[key] = value
                sources[key] = level
    model = _validate_dropping_invalid(definition.schema, explicit, sources)
    values = model.model_dump(mode="json")
    return values, {key: sources.get(key, "default") for key in values}


def _validate_dropping_invalid(
    schema: type[BaseModel], explicit: dict[str, Any], sources: dict[str, str]
) -> BaseModel:
    try:
        return schema.model_validate(explicit)
    except ValidationError as exc:
        for error in exc.errors():
            key = str(error["loc"][0]) if error["loc"] else ""
            explicit.pop(key, None)
            sources.pop(key, None)
        try:
            return schema.model_validate(explicit)
        except ValidationError:  # a cross-field rule that no dropped key explains
            sources.clear()
            return schema.model_validate({})


def _resolved_from(
    definition: SettingsDef,
    layers: list[tuple[ScopeType, SettingsValue | None]],
    scope_type: ScopeType,
    scope_id: str | None,
) -> ResolvedSettings:
    values, sources = _effective(definition, layers)
    above, above_sources = _effective(
        definition, [layer for layer in layers if layer[0] != scope_type]
    )
    return ResolvedSettings(
        namespace=definition.namespace,
        scope_type=scope_type,
        scope_id=None if scope_type == "account" else scope_id,
        values=values,
        sources=cast("dict[str, Any]", sources),
        inherited={
            key: InheritedValue(value=value, source=cast("Any", above_sources[key]))
            for key, value in above.items()
        },
    )


def _resolved(
    ctx: SyncCtx,
    definition: SettingsDef,
    chain: ScopeChain,
    scope_type: ScopeType,
    scope_id: str | None,
) -> ResolvedSettings:
    return _resolved_from(definition, _layer_rows(ctx, definition, chain), scope_type, scope_id)


def get_values(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, scope_id: str | None
) -> ResolvedSettings:
    definition = settings_registry.get(namespace)
    registry.require_plugin(ctx, definition.plugin_id)
    chain = resolve_scope(ctx, scope_type, scope_id)
    return _resolved(ctx, definition, chain, scope_type, scope_id)


def get_values_many(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, scope_ids: Sequence[str]
) -> dict[str, ResolvedSettings]:
    """`get_values` for several scopes of one type (the LMS status of every linked course), by
    id in the order given, in a fixed number of reads however many there are."""
    definition = settings_registry.get(namespace)
    registry.require_plugin(ctx, definition.plugin_id)
    chains = resolve_scopes(ctx, scope_type, scope_ids)
    ids = list(dict.fromkeys(scope_ids))  # in the order asked, once each
    layers = _layer_rows_many(ctx, definition, [chains[i] for i in ids])
    return {
        i: _resolved_from(definition, rows, scope_type, i)
        for i, rows in zip(ids, layers, strict=True)
    }


def _own_row(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, stored_scope_id: str
) -> SettingsValue | None:
    return ctx.db.scalar(
        select(SettingsValue).where(
            SettingsValue.user_id == ctx.user_id,
            SettingsValue.namespace == namespace,
            SettingsValue.scope_type == scope_type,
            SettingsValue.scope_id == stored_scope_id,
        )
    )


def update_values(
    ctx: SyncCtx,
    namespace: str,
    scope_type: ScopeType,
    scope_id: str | None,
    values: dict[str, JsonValue],
) -> ResolvedSettings:
    definition = settings_registry.get(namespace)
    registry.require_plugin(ctx, definition.plugin_id)
    _check_level(definition, scope_type)
    chain = resolve_scope(ctx, scope_type, scope_id)
    unknown = sorted(set(values) - set(definition.schema.model_fields))
    if unknown:
        raise AppError(
            "settings.invalid_value",
            422,
            errors=[{"loc": [key], "code": "extra_forbidden"} for key in unknown],
        )
    # Validate the result the user would end up with (what they inherit plus this change), so a
    # rule across fields, such as start before end, sees the inherited values and not defaults.
    effective, _ = _effective(definition, _layer_rows(ctx, definition, chain))
    try:
        validated = definition.schema.model_validate({**effective, **values})
    except ValidationError as exc:
        errors = [{"loc": list(e["loc"]), "code": e["type"]} for e in exc.errors()]
        raise AppError("settings.invalid_value", 422, errors=errors) from exc
    # Store the validated (coerced) form of exactly the keys that were sent.
    clean = validated.model_dump(mode="json", include=set(values))
    changed = sorted(key for key, value in clean.items() if effective.get(key) != value)
    stored_id = _scope_id_for_storage(scope_type, chain.id_for(scope_type))
    row = _own_row(ctx, namespace, scope_type, stored_id)
    if row is None:
        ctx.db.add(
            SettingsValue(
                user_id=ctx.user_id,
                namespace=namespace,
                scope_type=scope_type,
                scope_id=stored_id,
                data=clean,
            )
        )
    else:
        row.data = {**row.data, **clean}
    ctx.db.flush()
    _publish_values_updated(ctx, namespace, scope_type, stored_id, changed)
    return _resolved(ctx, definition, chain, scope_type, scope_id)


def reset_value(
    ctx: SyncCtx, namespace: str, key: str, scope_type: ScopeType, scope_id: str | None
) -> ResolvedSettings:
    if key not in settings_registry.get(namespace).schema.model_fields:
        raise AppError(
            "settings.invalid_value", 422, errors=[{"loc": [key], "code": "extra_forbidden"}]
        )
    return _reset(ctx, namespace, scope_type, scope_id, key)


def reset_values(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, scope_id: str | None
) -> ResolvedSettings:
    """Every value set at the scope goes at once, so it follows the level above again."""
    return _reset(ctx, namespace, scope_type, scope_id, None)


def _reset(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, scope_id: str | None, key: str | None
) -> ResolvedSettings:
    definition = settings_registry.get(namespace)
    registry.require_plugin(ctx, definition.plugin_id)
    _check_level(definition, scope_type)
    chain = resolve_scope(ctx, scope_type, scope_id)
    stored_id = _scope_id_for_storage(scope_type, chain.id_for(scope_type))
    row = _own_row(ctx, namespace, scope_type, stored_id)
    if row is None or (key is not None and key not in row.data):
        return _resolved(ctx, definition, chain, scope_type, scope_id)
    before = _resolved(ctx, definition, chain, scope_type, scope_id).values
    remaining = {k: v for k, v in row.data.items() if k != key} if key is not None else {}
    if remaining:
        row.data = remaining
    else:
        ctx.db.delete(row)
    ctx.db.flush()
    after = _resolved(ctx, definition, chain, scope_type, scope_id)
    changed = sorted(k for k, value in after.values.items() if before.get(k) != value)
    _publish_values_updated(ctx, namespace, scope_type, stored_id, changed)
    return after


def _publish_values_updated(
    ctx: SyncCtx, namespace: str, scope_type: ScopeType, stored_id: str, changed: list[str]
) -> None:
    """`changed`: the keys whose effective value at this scope changed; empty when only where the
    values come from did (set to, or reset to, the same value).
    Subscribers that must change with the settings (or stop the change) run in this
    transaction (`in_transaction=True`), the rest after it commits."""
    data = {
        "namespace": namespace,
        "scope": {"type": scope_type, "id": stored_id or None},
        "changed": changed,
    }
    events.publish_in_transaction(ctx, "settings.values.updated", data)
    events.publish(
        ctx,
        "settings.values.updated",
        data,
    )


def check_update(ctx: SyncCtx, inp: ValuesUpdateInput) -> None:
    """Sem and MCP clients (tokens on REST routes too) cannot change namespaces registered with
    `agent_writable=False`."""
    if ctx.delegated and not settings_registry.get(inp.namespace).agent_writable:
        raise AppError("settings.user_only", 403, namespace=inp.namespace)


def list_schemas(settings: Settings) -> SettingsSchemaList:
    return SettingsSchemaList(
        items=[
            SettingsSchemaOut(
                namespace=d.namespace,
                levels=list(d.levels),
                plugin_id=d.plugin_id,
                agent_writable=d.agent_writable,
                json_schema=d.json_schema(settings),
            )
            for d in settings_registry.list()
        ]
    )


# --- cleanup (event subscribers and tests) ---------------------------------------------------


def purge_scope(
    ctx: SyncCtx, user_id: str, scope_type: ScopeType, scope_ids: Sequence[str]
) -> None:
    """Remove every value stored for scopes that no longer exist."""
    ctx.db.execute(
        delete(SettingsValue).where(
            SettingsValue.user_id == user_id,
            SettingsValue.scope_type == scope_type,
            SettingsValue.scope_id.in_(scope_ids),
        )
    )


def purge_plugin(ctx: SyncCtx, user_id: str, plugin_id: str) -> None:
    """Remove the configuration of an uninstalled plugin (`plugins.purge`)."""
    namespace = f"plugin.{plugin_id}"
    ctx.db.execute(
        delete(SettingsValue).where(
            SettingsValue.user_id == user_id,
            or_(
                SettingsValue.namespace == namespace,
                SettingsValue.namespace.startswith(f"{namespace}.", autoescape=True),
            ),
        )
    )


def forget_ui_state(ctx: SyncCtx, user_id: str, keys: Sequence[str]) -> None:
    """Remove these remembered UI state keys (what was kept for files that are gone, say)."""
    ctx.db.execute(
        delete(SettingsUiState).where(
            SettingsUiState.user_id == user_id, SettingsUiState.key.in_(keys)
        )
    )


def purge_ui_state(ctx: SyncCtx, user_id: str, prefix: str) -> None:
    """Remove the remembered UI state under `prefix` (a plugin's timers, say) with its data."""
    ctx.db.execute(
        delete(SettingsUiState).where(
            SettingsUiState.user_id == user_id,
            SettingsUiState.key.startswith(prefix, autoescape=True),
        )
    )


def forget_active_program(ctx: SyncCtx, user_id: str, program_id: str) -> None:
    row = ctx.db.get(SettingsPreferences, user_id)
    if row is not None and row.active_program_id == program_id:
        row.active_program_id = None
        row.updated_at = ctx.now


# --- UI state -------------------------------------------------------------------------------


def get_ui_state(ctx: SyncCtx, keys: list[str], prefixes: list[str]) -> UiStateItems:
    if not keys and not prefixes:
        return UiStateItems(items={})
    conditions = [SettingsUiState.key.in_(keys)] if keys else []
    conditions += [SettingsUiState.key.startswith(p, autoescape=True) for p in prefixes]
    rows = (
        ctx.db.scalars(
            select(SettingsUiState).where(SettingsUiState.user_id == ctx.user_id, or_(*conditions))
        )
    ).all()
    return UiStateItems(items={r.key: r.value for r in rows})


def set_ui_state(ctx: SyncCtx, key: str, value: JsonValue) -> None:
    if len(json.dumps(value, separators=(",", ":")).encode()) > UI_STATE_VALUE_MAX_BYTES:
        raise AppError("settings.ui_state_too_large", 413, key=key)
    row = ctx.db.get(SettingsUiState, (ctx.user_id, key))
    if row is None:
        ctx.db.add(SettingsUiState(user_id=ctx.user_id, key=key, value=value))
    else:
        row.value = value
        row.updated_at = ctx.now
    ctx.db.flush()
