"""Settings capabilities (M11 §4)."""

from semestra.core.capability import Http, NoInput, capability
from semestra.core.context import SyncCtx
from semestra.core.errors import agent_hints
from semestra.modules.settings import service
from semestra.modules.settings.schemas import (
    Preferences,
    PreferencesUpdateInput,
    ResolvedSettings,
    SettingsSchemaList,
    UiStateEntry,
    UiStateGetManyInput,
    UiStateItems,
    UiStateSetInput,
    ValuesGetInput,
    ValuesResetInput,
    ValuesUpdateInput,
)

HTTP_ONLY = ("http",)


agent_hints(
    {
        "settings.unknown_namespace": "No settings namespace has this name; check the namespaces "
        "with settings.schema.list.",
        "settings.invalid_value": "A field is unknown or its value is not allowed; check the "
        "schema with settings.schema.list.",
        "settings.user_only": "Only the user can change this setting in the app; tell them where "
        "it is.",
    }
)


@capability(
    name="settings.preference.get",
    summary="Get the user's personal preferences.",
    description="""Use when you need the user's language, clock format (12h/24h) or first day of
the week, for example to format a time or date in the way the user expects.
Do not use to read per-module settings such as the calendar default view;
use settings.value.get.""",
    effect="read",
    http=Http("GET", "/me/preferences"),
    tags=("settings",),
    agent_output_fields=("locale", "time_format", "week_start"),
)
def preferences_get(ctx: SyncCtx, inp: NoInput) -> Preferences:
    return service.get_preferences(ctx)


@capability(
    name="settings.preference.update",
    summary="Change personal preferences (language, theme, accent, clock, week start).",
    description="Partial update: only the fields that are sent change. Not for agents.",
    effect="write",
    http=Http("PATCH", "/me/preferences"),
    expose=HTTP_ONLY,
    tags=("settings",),
)
def preferences_update(ctx: SyncCtx, inp: PreferencesUpdateInput) -> Preferences:
    return service.update_preferences(ctx, inp)


@capability(
    name="settings.schema.list",
    summary="List every settings namespace with its fields.",
    description="""Use before changing a module setting to find the namespace, the field names,
their allowed values and the levels (account, program, term, course) where they can be set.
Do not use to read current values; use settings.value.get.""",
    effect="read",
    http=Http("GET", "/me/settings-schemas"),
    tags=("settings",),
)
def schemas_list(ctx: SyncCtx, inp: NoInput) -> SettingsSchemaList:
    return service.list_schemas(ctx.settings)


@capability(
    name="settings.value.get",
    summary="Get the effective settings of a module or plugin at a scope.",
    description="""Use when the user asks how a module is configured, e.g. the default calendar
view. Returns the effective value of every field and the level it is inherited from
(default, account, program, term or course).
Do not use for personal preferences such as language or theme; use settings.preference.get.""",
    effect="read",
    http=Http("GET", "/me/settings/{namespace}"),
    tags=("settings",),
)
def values_get(ctx: SyncCtx, inp: ValuesGetInput) -> ResolvedSettings:
    return service.get_values(ctx, inp.namespace, inp.scope_type, inp.scope_id)


@capability(
    name="settings.value.update",
    summary="Change settings of a module or plugin at one scope level.",
    description="""Use when the user wants to change a module setting, e.g. make the calendar
open in month view. Only the given fields are set at that level; deeper levels still override them.
Look up namespace and field names with settings.schema.list first.
Namespaces whose schema says agent_writable false can only be changed by the user in the settings
page: tell the user where to find it instead.
Do not use to change language, theme or other personal preferences.""",
    effect="write",
    http=Http("PATCH", "/me/settings/{namespace}"),
    tags=("settings",),
    check=service.check_update,
    agent_output_fields=("namespace", "scope_type", "scope_id", "values"),
)
def values_update(ctx: SyncCtx, inp: ValuesUpdateInput) -> ResolvedSettings:
    return service.update_values(ctx, inp.namespace, inp.scope_type, inp.scope_id, inp.values)


@capability(
    name="settings.value.reset",
    summary="Remove one setting at a scope level so it is inherited again.",
    description="""Restores a field to the value of the level above (or the default).
Not available to agents.""",
    effect="write",
    http=Http("DELETE", "/me/settings/{namespace}/keys/{key}"),
    expose=HTTP_ONLY,
    tags=("settings",),
)
def values_reset(ctx: SyncCtx, inp: ValuesResetInput) -> ResolvedSettings:
    return service.reset_value(ctx, inp.namespace, inp.key, inp.scope_type, inp.scope_id)


@capability(
    name="settings.value.reset_all",
    summary="Remove every setting of a namespace at a scope level so all are inherited again.",
    description="""Restores all fields to the values of the level above (or the defaults).
Not available to agents.""",
    effect="write",
    http=Http("DELETE", "/me/settings/{namespace}"),
    expose=HTTP_ONLY,
    tags=("settings",),
)
def values_reset_all(ctx: SyncCtx, inp: ValuesGetInput) -> ResolvedSettings:
    return service.reset_values(ctx, inp.namespace, inp.scope_type, inp.scope_id)


@capability(
    name="settings.ui_state.get_many",
    summary="Read several UI state entries at once.",
    description="""Reads interface state (sort orders, collapsed panels) by key or key prefix.
Not available to agents.""",
    effect="read",
    http=Http("POST", "/me/ui-state:get"),
    expose=HTTP_ONLY,
    tags=("settings",),
)
def ui_state_get_many(ctx: SyncCtx, inp: UiStateGetManyInput) -> UiStateItems:
    return service.get_ui_state(ctx, inp.keys, inp.prefixes)


@capability(
    name="settings.ui_state.set",
    summary="Save one UI state entry.",
    description="Stores interface state under a key. Not available to agents.",
    effect="write",
    http=Http("PUT", "/me/ui-state/{key}"),
    expose=HTTP_ONLY,
    tags=("settings",),
)
def ui_state_set(ctx: SyncCtx, inp: UiStateSetInput) -> UiStateEntry:
    service.set_ui_state(ctx, inp.key, inp.value)
    return UiStateEntry(key=inp.key, value=inp.value)
