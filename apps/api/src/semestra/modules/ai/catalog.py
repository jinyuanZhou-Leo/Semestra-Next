"""Static knowledge about provider kinds: capabilities, endpoints, default models, prices."""

import tomllib
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from functools import cache
from pathlib import Path
from typing import Any, Literal

from genai_prices import Usage, calc_price
from genai_prices.data_snapshot import get_snapshot
from genai_prices.types import PriceCalculation

from semestra.modules.ai.adapters.base import ModelKind
from semestra.modules.ai.llm import ProviderCapability, Purpose

ProviderKind = Literal[
    "anthropic",
    "anthropic_compatible",
    "openai",
    "openai_compatible",
    "openai_responses",
    "gemini",
    "ollama",
]
KINDS: tuple[ProviderKind, ...] = (
    "anthropic",
    "anthropic_compatible",
    "openai",
    "openai_compatible",
    "openai_responses",
    "gemini",
    "ollama",
)
# Kinds whose endpoint the user brings: no recommended models, and a model name may be typed when
# the endpoint cannot list its models.
COMPATIBLE_KINDS: frozenset[str] = frozenset(
    ("anthropic_compatible", "openai_compatible", "openai_responses")
)

_HERE = Path(__file__).parent


@dataclass(frozen=True)
class KindInfo:
    default_base_url: str | None
    needs_key: bool  # an API key is required
    needs_base_url: bool
    # Fixed capabilities; None = the user chooses (endpoints and local models differ).
    capabilities: tuple[ProviderCapability, ...] | None
    reads_pdf: bool


KIND_INFO: dict[ProviderKind, KindInfo] = {
    "anthropic": KindInfo(
        "https://api.anthropic.com", True, False, ("chat", "tools", "vision", "structured"), True
    ),
    "anthropic_compatible": KindInfo(None, False, True, None, False),
    "openai": KindInfo(
        "https://api.openai.com/v1",
        True,
        False,
        ("chat", "tools", "vision", "structured", "embedding"),
        True,
    ),
    "openai_compatible": KindInfo(None, False, True, None, False),
    # The Responses API at any base URL (OpenAI's own is https://api.openai.com/v1).
    "openai_responses": KindInfo(None, False, True, None, False),
    "gemini": KindInfo(
        "https://generativelanguage.googleapis.com/v1beta",
        True,
        False,
        ("chat", "tools", "vision", "structured", "embedding"),
        True,
    ),
    "ollama": KindInfo(None, False, True, None, False),
}

# Offered when the user adds a provider whose capabilities they choose.
DEFAULT_CHOSEN_CAPABILITIES: dict[ProviderKind, tuple[ProviderCapability, ...]] = {
    "anthropic_compatible": ("chat", "tools"),
    "openai_compatible": ("chat", "tools"),
    "openai_responses": ("chat", "tools", "structured"),
    "ollama": ("chat", "tools", "structured", "embedding"),
}


@cache
def _load(name: str) -> dict[str, Any]:
    with (_HERE / name).open("rb") as f:
        return tomllib.load(f)


def _longest_prefix(table: dict[str, Any], model: str) -> Any | None:
    matches = [k for k in table if model.startswith(k)]
    return table[max(matches, key=len)] if matches else None


def default_model(kind: str, purpose: Purpose) -> str | None:
    table: dict[str, str] = _load("defaults.toml").get(kind, {})
    return table.get(purpose)


@dataclass(frozen=True)
class EmbeddingProfile:
    """How a provider's embedding model is called (`defaults.toml` `[embedding_profiles]`)."""

    query_prefix: str = ""
    document_prefix: str = ""
    dimensions: int | None = None

    @property
    def tag(self) -> str:
        """Part of the vector space's name: prefixes change what a vector means."""
        return "+prefixed" if self.query_prefix or self.document_prefix else ""


def embedding_profile(model: str) -> EmbeddingProfile:
    table: dict[str, dict[str, Any]] = _load("defaults.toml").get("embedding_profiles", {})
    name = model.lower().rpartition("/")[2].partition(":")[0]
    found = _longest_prefix(table, name)
    return EmbeddingProfile(**found) if found else EmbeddingProfile()


def embedding_max_distance(model: str) -> float | None:
    """`defaults.toml` `[embedding_max_distance]`: the cosine distance past which a text is
    unrelated to a query, for the exact model it was measured on. The name is taken without a
    `vendor/` or `local:` prefix, a `+prefixed` mark or a local file suffix, and `:` (an Ollama
    tag) reads as `-`, so `qwen3-embedding:0.6b` and `Qwen/Qwen3-Embedding-0.6B` are one name,
    and another size or quantization is not."""
    name = model.lower().removeprefix("local:").partition("@")[0].partition("+")[0]
    name = name.rpartition("/")[2].replace(":", "-")
    table: dict[str, float] = _load("defaults.toml").get("embedding_max_distance", {})
    return table.get(name)


def context_window(model: str, kind: str | None = None, base_url: str | None = None) -> int:
    """How many tokens the model takes: genai-prices' model data first (it knows gateways such
    as OpenRouter by their URL, and `vendor/model` names), then `defaults.toml`'s prefixes,
    tried again without a `vendor/` prefix, then its default."""
    found = _known_window(model, kind, base_url)
    if found is not None:
        return found
    table: dict[str, int] = dict(_load("defaults.toml")["context_window"])
    default = table.pop("default")
    name = model.lower()
    found = _longest_prefix(table, name) or _longest_prefix(table, name.rpartition("/")[2])
    return int(found) if found is not None else default


def _known_window(model: str, kind: str | None, base_url: str | None) -> int | None:
    snapshot = get_snapshot()
    lookups: list[tuple[str | None, str | None]] = []
    if base_url:
        lookups.append((None, base_url))
    if kind and (provider_id := _PRICE_PROVIDERS.get(kind)):
        lookups.append((provider_id, None))
    for provider_id, url in lookups:
        try:
            _, info = snapshot.find_provider_model(model, None, provider_id, url)
        except LookupError:
            continue
        if info.context_window:
            return info.context_window
    return None


def model_kind(
    model: str, kind: str | None = None, base_url: str | None = None
) -> ModelKind | None:
    """What a model produces when its provider does not say, from genai-prices' prices: a price
    for text output means it answers; input alone means embeddings; neither means speech, images
    or moderation. Models this catalog lists as embedding models count too. None when unknown.

    A best effort: models billed per text token that do something else (image generation,
    transcription, realtime audio) still read as text. Only the other direction hides a model,
    and a model with no price for text output cannot answer a chat."""
    snapshot = get_snapshot()
    lookups: list[tuple[str | None, str | None]] = []
    if base_url:
        lookups.append((None, base_url))
    if kind and (provider_id := _PRICE_PROVIDERS.get(kind)):
        lookups.append((provider_id, None))
    for provider_id, url in lookups:
        try:
            _, info = snapshot.find_provider_model(model, None, provider_id, url)
        except LookupError:
            continue
        prices = info.prices
        # Several prices over time: the latest says what the model is.
        price = prices[-1].prices if isinstance(prices, list) else prices
        if price.output_mtok is not None:
            return "text"
        if price.input_mtok is not None and not _other_prices(price):
            return "embedding"
        return "other"
    table: dict[str, Any] = _load("defaults.toml").get("embedding_profiles", {})
    if _longest_prefix(table, model.lower().rpartition("/")[2].partition(":")[0]) is not None:
        return "embedding"
    return None


def _other_prices(price: Any) -> bool:
    """Prices for anything but text input (characters for speech, audio hours)."""
    return any(
        value is not None
        for name, value in vars(price).items()
        if name not in ("input_mtok", "cache_read_mtok", "cache_write_mtok")
    )


# genai-prices provider ids for the first-party kinds; other kinds are matched by their base URL.
_PRICE_PROVIDERS: dict[str, str] = {
    "anthropic": "anthropic",
    "openai": "openai",
    "openai_responses": "openai",
    "gemini": "google",
}


def _price(
    kind: str, base_url: str | None, model: str, usage: Usage, at: datetime | None
) -> Decimal | None:
    """The price genai-prices lists for `usage` (the endpoint's URL first: it names DeepSeek,
    OpenRouter and the like; then the kind's own provider for first-party kinds behind a proxy),
    or None when the provider or model has no known price. Local models (ollama) are free."""
    if kind == "ollama":
        return Decimal(0)
    lookups: list[Callable[[], PriceCalculation]] = []
    if base_url:
        lookups.append(
            lambda: calc_price(usage, model, provider_api_url=base_url, genai_request_timestamp=at)
        )
    if provider_id := _PRICE_PROVIDERS.get(kind):
        lookups.append(
            lambda: calc_price(usage, model, provider_id=provider_id, genai_request_timestamp=at)
        )
    for lookup in lookups:
        try:
            return lookup().total_price
        # No price for this provider or model, or price data the library rejects: the call still
        # counts, it just has no estimate.
        except LookupError, ValueError:
            continue
    return None


def estimate_cost(
    kind: str,
    base_url: str | None,
    model: str,
    input_tokens: int,
    output_tokens: int,
    cached_tokens: int | None = None,
    cache_write_tokens: int | None = None,
    cache_write_1h_tokens: int | None = None,
    at: datetime | None = None,
) -> float | None:
    """USD estimate from genai-prices (cache reads, five-minute writes and one-hour writes, a
    part of `cache_write_tokens`, each at their own rate, the price in force at `at`), or None
    when the provider or model has no known price. Local models (ollama) are free."""
    read = min(cached_tokens or 0, input_tokens)
    written = min(cache_write_tokens or 0, input_tokens - read)
    usage = Usage(
        input_tokens=input_tokens,
        cache_read_tokens=read,
        cache_write_tokens=written,
        cache_write_1h_tokens=min(cache_write_1h_tokens or 0, written),
        output_tokens=output_tokens,
    )
    price = _price(kind, base_url, model, usage, at)
    return None if price is None else round(float(price), 6)


def is_free(kind: str, base_url: str | None, model: str, at: datetime | None = None) -> bool:
    """Whether the model is known to cost nothing (a local model, or a listed price of zero). A
    model without a known price is not free: nobody knows what it costs."""
    usage = Usage(input_tokens=1_000_000, output_tokens=1_000_000)
    return _price(kind, base_url, model, usage, at) == 0
