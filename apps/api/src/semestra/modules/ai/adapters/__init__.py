"""Model calls for every provider kind, through Pydantic AI's model layer (M06 §2).

Chat goes through the provider's Pydantic AI model wrapped in `model.SemestraModel` (M06's
retries, error codes and usage hook). Embeddings and model lists come from the providers'
official SDKs (Pydantic AI has no model listing). Every request goes through the `safe_client`
the caller passes in (`bridge.py`).
"""

from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from semestra.core.errors import AppError
from semestra.modules.ai import catalog
from semestra.modules.ai.adapters import convert, sdk
from semestra.modules.ai.adapters.base import (
    Adapter,
    Endpoint,
    ModelInfo,
    ModelKind,
    ModelParams,
    map_error,
)
from semestra.modules.ai.adapters.limits import Gate, no_gate
from semestra.modules.ai.adapters.model import Record, SemestraModel, retrying
from semestra.modules.ai.adapters.sdk import (
    ANTHROPIC_KINDS,
    anthropic_client,
    chat_model,
    google_client,
    openai_client,
)
from semestra.modules.ai.llm import Usage

# Compatible endpoints often have no model listing: the user types the model name instead.
_LISTING_OPTIONAL = frozenset(("anthropic_compatible", "openai_compatible", "openai_responses"))


async def _once[T](
    make: Callable[[], Awaitable[T]], model: str | None = None, gate: Gate = no_gate
) -> T:
    """One attempt, errors mapped like `retrying` (a search query does not wait for retries)."""
    try:
        async with gate():
            return await make()
    except AppError:
        raise
    except Exception as exc:
        raise map_error(exc, model) from None


def semestra_model(
    client: httpx.AsyncClient,
    ep: Endpoint,
    model: str,
    params: ModelParams,
    record: Record | None = None,
    gate: Gate = no_gate,
) -> SemestraModel:
    """The provider's Pydantic AI model wrapped with M06's retries, errors, usage hook and the
    endpoint's limit of requests at a time (`gate`)."""
    return SemestraModel(
        chat_model(client, ep, model),
        ep,
        defaults=convert.settings_for(ep.kind, params, base_url=ep.base_url),
        record=record,
        gate=gate,
    )


class ProviderAdapter:
    def __init__(self, kind: str) -> None:
        self.kind = kind

    async def embed(
        self,
        client: httpx.AsyncClient,
        ep: Endpoint,
        model: str,
        texts: list[str],
        *,
        query: bool = False,
        retry: bool = True,
        gate: Gate = no_gate,
    ) -> tuple[list[list[float]], Usage]:
        await sdk.load(self.kind)
        if self.kind in ANTHROPIC_KINDS:
            raise AppError("ai.capability_unsupported", 400, capability="embedding")
        profile = catalog.embedding_profile(model)
        prefix = profile.query_prefix if query else profile.document_prefix
        inputs = [prefix + t for t in texts] if prefix else list(texts)
        run = retrying if retry else _once
        if self.kind == "gemini":
            from google.genai.types import EmbedContentConfig

            google = google_client(client, ep)
            config = EmbedContentConfig(
                task_type="RETRIEVAL_QUERY" if query else "RETRIEVAL_DOCUMENT",
                output_dimensionality=profile.dimensions,
            )
            result = await run(
                lambda: google.aio.models.embed_content(
                    model=model, contents=list(inputs), config=config
                ),
                model,
                gate,
            )
            vectors = [list(e.values or []) for e in result.embeddings or []]
            # The Gemini API reports no token counts: estimate them for the usage log.
            used = Usage(input_tokens=sum(len(t) for t in inputs) // 4)
        else:
            from openai import omit as OMIT

            oai = openai_client(client, ep)
            dimensions = profile.dimensions or OMIT
            result = await run(
                lambda: oai.embeddings.create(model=model, input=inputs, dimensions=dimensions),
                model,
                gate,
            )
            vectors = [list(r.embedding) for r in sorted(result.data, key=lambda r: r.index)]
            used = Usage(input_tokens=result.usage.prompt_tokens if result.usage else 0)
        if len(vectors) != len(texts):
            raise AppError("ai.output_invalid", 502)
        return vectors, used

    async def list_models(self, client: httpx.AsyncClient, ep: Endpoint) -> list[ModelInfo]:
        await sdk.load(self.kind)
        try:
            return await retrying(lambda: self._list(client, ep))
        except AppError as exc:
            if self.kind in _LISTING_OPTIONAL and exc.code in (
                "ai.request_rejected",
                "ai.model_not_found",
            ):
                return []
            raise

    async def _list(self, client: httpx.AsyncClient, ep: Endpoint) -> list[ModelInfo]:
        if self.kind in ANTHROPIC_KINDS:
            page = await anthropic_client(client, ep).models.list(limit=1000)
            # Anthropic offers only models that answer.
            return [ModelInfo(m.id, m.display_name, "text") for m in page.data]
        if self.kind == "gemini":
            pager = await google_client(client, ep).aio.models.list(config={"page_size": 1000})
            return [
                ModelInfo(
                    m.name.removeprefix("models/"),
                    m.display_name,
                    _gemini_kind(m.supported_actions),
                )
                async for m in pager
                if m.name
            ]
        page = await openai_client(client, ep).models.list()
        return [ModelInfo(m.id, kind=_listed_kind(m.model_extra)) for m in page.data if m.id]


def _gemini_kind(actions: list[str] | None) -> ModelKind | None:
    """Gemini says what each model does: `generateContent` answers, `embedContent` embeds."""
    if not actions:
        return None
    if "generateContent" in actions:
        return "text"
    return "embedding" if "embedContent" in actions else "other"


def _listed_kind(extra: dict[str, Any] | None) -> ModelKind | None:
    """What an OpenAI-style listing says of a model, where it says anything: gateways such as
    OpenRouter give `architecture.output_modalities`."""
    architecture = (extra or {}).get("architecture")
    outputs = architecture.get("output_modalities") if isinstance(architecture, dict) else None
    if not isinstance(outputs, list) or not outputs:
        return None
    if "text" in outputs:
        return "text"
    return "embedding" if "embeddings" in outputs else "other"


KINDS = (
    "anthropic",
    "anthropic_compatible",
    "openai",
    "openai_compatible",
    "openai_responses",
    "gemini",
    "ollama",
)
ADAPTERS: dict[str, Adapter] = {kind: ProviderAdapter(kind) for kind in KINDS}


def adapter_for(kind: str) -> Adapter:
    return ADAPTERS[kind]
