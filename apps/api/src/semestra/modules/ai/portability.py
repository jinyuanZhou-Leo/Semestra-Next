"""M13 export/import adapter: AI providers and model assignments, and usage.

Keys are only in a backup the user asked to hold credentials. A provider that had a key and comes
back without it is disabled until the user enters one again.

Usage records name the kind of provider and the model as text, so they need neither the provider
nor its model to be restored. They are what the monthly limit (`usage_limit`) adds up: restoring
the same backup again adds none twice, and a "replace" import keeps the calls made since the
backup, since that money was spent.

Migration 0110's step (`_0110`) moves Sem's conversation cache setting (`assistant.prompt_cache`
in the settings payload) to the Anthropic providers, as the migration does. Migration 0124's step
(`_0124`) replaces the local models that are gone.
"""

from collections.abc import Callable, Mapping
from typing import Any

from cryptography.fernet import InvalidToken

from semestra.core.context import SyncCtx
from semestra.core.security import decrypt, encrypt, mask
from semestra.modules.ai import retention
from semestra.modules.ai.llm import PURPOSES
from semestra.modules.ai.models import AiModelAssignment, AiProvider, AiUsageEvent
from semestra.modules.portability import ImportOptions, Table, table_adapter
from semestra.modules.portability.registry import OlderArchive, register_reshape
from semestra.modules.portability.tables import Credential

SECRET_COLUMNS = ("api_key_encrypted", "key_hint", "last_checked_at", "last_error_code")


def _mark_key(obj: Any, row: dict[str, Any]) -> dict[str, Any]:
    return {**row, "had_key": obj.api_key_encrypted is not None}


def _provider(ctx: SyncCtx, row: dict[str, Any], options: ImportOptions) -> dict[str, Any]:
    del ctx
    goes_to = _CREDENTIAL.destination(row)
    if row.pop("had_key", False) and options.credential("ai", row.get("id"), goes_to) is None:
        row["enabled"] = False
    return row


def _key(ctx: SyncCtx, provider: Any) -> str | None:
    if provider.api_key_encrypted is None:
        return None
    try:
        return decrypt(ctx.settings, provider.api_key_encrypted)
    except InvalidToken:  # the encryption key changed: it is of no use here either
        return None


def _key_columns(ctx: SyncCtx, key: str) -> dict[str, Any]:
    return {"api_key_encrypted": encrypt(ctx.settings, key), "key_hint": mask(key)}


_CREDENTIAL = Credential(read=_key, columns=_key_columns, goes_to=("kind", "base_url"))


def _usage_kept(ctx: SyncCtx) -> Callable[[Mapping[str, Any]], bool]:
    """Leaves out calls the daily cleanup would delete again (`retention`), and calls for a purpose
    only a newer version knows: the usage page cannot name it."""
    since = retention.kept_since(ctx)
    return lambda row: row["created_at"] >= since and row["purpose"] in PURPOSES


ADAPTER = table_adapter(
    module="ai",
    schema_version=1,
    # The restored Programs, and which one is open, decide the time zone usage months are in
    # (`retention.kept_since`).
    depends_on=("academics", "settings"),
    tables=(
        Table(
            AiProvider,
            "providers",
            exclude=SECRET_COLUMNS,
            credential=_CREDENTIAL,
            preferences=True,
            on_export=_mark_key,
            transform=_provider,
        ),
        Table(
            AiModelAssignment,
            "model_assignments",
            id_column=None,
            # Null is a local OCR model (no provider); otherwise dropped with its provider.
            refs={"provider_id": "scope"},
            preferences=True,
            upsert_on=("purpose",),
        ),
        Table(
            AiUsageEvent,
            "usage_events",
            # The conversation, file or import a call was for: conversations and imports are not
            # in backups, and nothing reads it.
            exclude=("source_ref",),
            log_key=(
                "created_at",
                "purpose",
                "provider_kind",
                "model",
                "input_tokens",
                "output_tokens",
                "duration_ms",
            ),
            log_keeps=_usage_kept,
        ),
    ),
)


def _hour_chosen(settings: dict[str, Any] | None) -> bool:
    for row in (settings or {}).get("values") or []:
        if isinstance(row, dict) and row.get("namespace") == "assistant":  # pyright: ignore[reportUnknownMemberType]
            data = row.get("data")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            if isinstance(data, dict) and data.get("prompt_cache") == "1h":  # pyright: ignore[reportUnknownMemberType]
                return True
    return False


def _0110(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """As migration 0110: the hour, if the backup's Sem settings chose it, goes to each Anthropic
    provider."""
    hour = _hour_chosen(archive.payload("settings"))
    providers = [
        {**p, "prompt_cache": "1h" if hour and p.get("kind") == "anthropic" else "5m"}
        if isinstance(p, dict)
        else p
        for p in payload.get("providers") or []
    ]
    return {**payload, "providers": providers}


def _0110_settings(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    """As migration 0110: the setting leaves Sem's settings."""
    del archive
    values: list[Any] = []
    for row in payload.get("values") or []:
        if isinstance(row, dict) and row.get("namespace") == "assistant":  # pyright: ignore[reportUnknownMemberType]
            data = row.get("data")  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
            if isinstance(data, dict) and "prompt_cache" in data:
                row = {**row, "data": {k: v for k, v in data.items() if k != "prompt_cache"}}  # pyright: ignore[reportUnknownVariableType]
        values.append(row)
    return {**payload, "values": values}


register_reshape("0110", "ai", _0110)
register_reshape("0110", "settings", _0110_settings)


# As in migration 0124. Any other name was a Hugging Face model for search.
_REPLACED = {
    ("embedding", "bge-m3"): "qwen3-embedding-0.6b",
    ("ocr", "PP-OCRv6_tiny"): "PP-OCRv6_small",
    ("ocr", "PP-OCRv5_mobile"): "PP-OCRv6_small",
    ("ocr", "PP-OCRv5_server"): "PP-OCRv6_medium",
}


def _0124(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    del archive

    def replaced(row: Any) -> Any:
        if not isinstance(row, dict) or row.get("provider_id") or not row.get("model"):  # pyright: ignore[reportUnknownMemberType]
            return row  # pyright: ignore[reportUnknownVariableType]
        purpose, model = row.get("purpose"), row["model"]  # pyright: ignore[reportUnknownMemberType, reportUnknownVariableType]
        if (purpose, model) in _REPLACED:
            return {**row, "model": _REPLACED[purpose, model]}  # pyright: ignore[reportArgumentType]
        if purpose == "embedding" and model not in (
            "multilingual-e5-small",
            "qwen3-embedding-0.6b",
        ):
            return {**row, "model": "multilingual-e5-small"}
        return row  # pyright: ignore[reportUnknownVariableType]

    rows = payload.get("model_assignments") or []
    return {**payload, "model_assignments": [replaced(row) for row in rows]}


register_reshape("0124", "ai", _0124)
