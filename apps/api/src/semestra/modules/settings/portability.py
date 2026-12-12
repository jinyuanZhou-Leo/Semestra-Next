"""M13 export/import adapter: preferences, UI state and module settings.

Preferences, UI state and account-level settings are imported only when the user asks for
preferences; settings of a Program, term or course go with that scope.

Version 2 only drops settings that no longer exist: `_v1_to_v2` removes the tasks setting
`auto_tasks_from_assessments` (assessment tasks always exist since 2.0, migration 0033). A
namespace whose rows a later migration moved (other levels, another namespace) is read by that
migration's reshape step, registered by the module that owns the namespace with `move_rows`:
M09's materials settings were per Program, and its `display` was the Canvas tab's.

Migration 0109's step is here (`_0109`), since it moves two modules' namespaces for the settings
dialog: calendar settings became personal, materials settings went back to the Program. Migration
0114's (`_0114`) gives preferences that followed the language a week start of their own, by the
rule the migration applies (`migration_rules.week_start_0114`).
"""

from collections.abc import Callable
from typing import Any

from semestra.migration_rules import week_start_0114
from semestra.modules.portability import Table
from semestra.modules.portability.registry import (
    OlderArchive,
    register_portability,
    register_reshape,
)
from semestra.modules.portability.tables import TableAdapter
from semestra.modules.settings.models import SettingsPreferences, SettingsUiState, SettingsValue

SCHEMA_VERSION = 2

# Settings removed since version 1, by namespace.
_REMOVED = {"tasks": ("auto_tasks_from_assessments",)}


def _v1_to_v2(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    del archive
    values: list[Any] = []
    for row in payload.get("values") or []:
        if isinstance(row, dict) and isinstance(data := row.get("data"), dict):  # pyright: ignore[reportUnknownMemberType]
            removed = _REMOVED.get(str(row.get("namespace")), ())  # pyright: ignore[reportUnknownMemberType]
            row = {**row, "data": {k: v for k, v in data.items() if k not in removed}}  # pyright: ignore[reportUnknownVariableType]
        values.append(row)
    return {**payload, "values": values}


def move_rows(
    payload: dict[str, Any],
    namespace: str,
    read: Callable[[list[dict[str, Any]]], list[dict[str, Any]]],
) -> dict[str, Any]:
    """For a reshape step of a migration that moved a namespace's settings (other levels,
    another namespace): its rows (each `{namespace, scope_type, scope_id, data, ...}`) as `read`
    gives them now. Rows that end up on the same scope of a namespace become one, the values
    the backup had there winning."""
    rows = [r for r in payload.get("values") or [] if isinstance(r, dict)]
    own = [r for r in rows if r.get("namespace") == namespace]
    if not own:
        return payload
    rows = [*(r for r in rows if r.get("namespace") != namespace), *read(own)]
    merged: dict[tuple[Any, ...], dict[str, Any]] = {}
    for r in rows:
        scope = (r.get("namespace"), r.get("scope_type"), r.get("scope_id"))
        if (first := merged.get(scope)) is None:
            merged[scope] = r
        else:
            data = {**(r.get("data") or {}), **(first.get("data") or {})}
            merged[scope] = {**first, "data": data}
    return {**payload, "values": list(merged.values())}


def _column_width(px: object) -> int:
    """As migration 0109: a day column width in pixels, as the nearest of the three choices."""
    if not isinstance(px, int) or px <= 0:
        return 0
    return 140 if px < 170 else 200


def _0109(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """As migration 0109: calendar settings of a Program or term go, and a day column width
    becomes one of the three choices; the account's materials settings become each Program's
    in the backup, unless the Program had its own."""
    values: list[Any] = []
    for r in payload.get("values") or []:
        if isinstance(r, dict) and r.get("namespace") == "calendar":  # pyright: ignore[reportUnknownMemberType]
            if r.get("scope_type") != "account":  # pyright: ignore[reportUnknownMemberType]
                continue
            data = r.get("data")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            if isinstance(data, dict) and "min_column_width" in data:
                width = _column_width(data["min_column_width"])
                r = {**r, "data": {**data, "min_column_width": width}}  # pyright: ignore[reportUnknownVariableType]
        values.append(r)
    payload = {**payload, "values": values}
    programs = [
        str(p.get("id"))
        for p in (archive.payload("academics") or {}).get("programs") or []
        if isinstance(p, dict)
    ]

    def read(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        account = next((r for r in rows if r.get("scope_type") == "account"), None)
        kept = [r for r in rows if r.get("scope_type") != "account"]
        if account is None or not account.get("data"):
            return kept
        made = [
            {
                **account,
                "id": f"{account.get('id')}:program:{program_id}",
                "scope_type": "program",
                "scope_id": program_id,
            }
            for program_id in programs
        ]
        # `move_rows` merges rows of one scope, the first one's values winning: the Program's own.
        return [*kept, *made]

    return move_rows(payload, "lms.materials", read)


def _0114(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """As migration 0114 (`week_start_0114`): a week start that followed the language gets the
    one its language gave; when the language followed the browser, the account's. A backup holds
    no account row, so that is the account it is restored into (`archive.account_locale`), the
    language the account's own row would have been read by."""
    rows: list[Any] = []
    for row in payload.get("preferences") or []:
        if isinstance(row, dict) and row.get("week_start") not in (1, 7):  # pyright: ignore[reportUnknownMemberType]
            locale = row.get("locale")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            locale = locale if isinstance(locale, str) else None
            week_start = week_start_0114(locale, archive.account_locale)
            row = {**row, "week_start": week_start}  # pyright: ignore[reportUnknownVariableType]
        rows.append(row)
    return {**payload, "preferences": rows}


ADAPTER = TableAdapter(
    "settings",
    SCHEMA_VERSION,
    (
        Table(
            SettingsPreferences,
            "preferences",
            id_column=None,
            refs={"active_program_id": "optional"},
            preferences=True,
            upsert_on=(),
        ),
        Table(SettingsUiState, "ui_state", id_column=None, preferences=True, upsert_on=("key",)),
        Table(
            SettingsValue,
            "values",
            refs={"scope_id": "scope"},
            preferences=("scope_type", "account"),
            upsert_on=("namespace", "scope_type", "scope_id"),
        ),
    ),
)

register_portability(
    module="settings",
    schema_version=SCHEMA_VERSION,
    depends_on=("academics",),
    export=ADAPTER.export,
    import_=ADAPTER.import_,
    preview=ADAPTER.preview,
    purge=ADAPTER.purge,
    purge_content=ADAPTER.purge_content,
    tables=tuple(t.model.__tablename__ for t in ADAPTER.tables),
    limits={t.model.__tablename__: t.limit for t in ADAPTER.tables if t.limit is not None},
    upgrades={1: _v1_to_v2},
)

register_reshape("0109", "settings", _0109)
register_reshape("0114", "settings", _0114)
