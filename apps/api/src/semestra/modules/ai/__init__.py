"""M06 AI 接入层: bring-your-own-key providers, model calls, structured extraction, usage.

Every module calls models through the functions exported here, never through a provider SDK.
"""

from fastapi import FastAPI

from semestra.core.events import events
from semestra.modules.ai import (  # noqa: F401  (registers on import)
    capabilities,
    local_embedding,
    local_jobs,
    local_ocr,
    models,
    portability,
    retention,
    usage_limit,
)
from semestra.modules.ai.calls import (
    UNTRUSTED_NOTICE,
    AgentModel,
    agent_model,
    available,
    complete,
    complete_with,
    embed,
    embedding_max_distance,
    embedding_model,
    structured,
    wrap_untrusted,
)
from semestra.modules.ai.extraction import (
    Evidence,
    Evidenced,
    Extraction,
    ExtractionWarning,
    extract,
)
from semestra.modules.ai.llm import (
    Completion,
    Document,
    EmbeddingResult,
    Image,
    Message,
    PageText,
    Purpose,
    Rasterize,
    Text,
    Usage,
)
from semestra.modules.ai.resolve import (
    load_config,
    resolve,
    resolve_provider,
)
from semestra.modules.ai.runtime import AiRuntime
from semestra.modules.ai.service import check_model_choice

__all__ = [
    "UNTRUSTED_NOTICE",
    "AgentModel",
    "Completion",
    "Document",
    "EmbeddingResult",
    "Evidence",
    "Evidenced",
    "Extraction",
    "ExtractionWarning",
    "Image",
    "Message",
    "PageText",
    "Purpose",
    "Rasterize",
    "Text",
    "Usage",
    "agent_model",
    "available",
    "check_model_choice",
    "complete",
    "complete_with",
    "embed",
    "embedding_max_distance",
    "embedding_model",
    "extract",
    "load_config",
    "local_embedding",
    "local_jobs",
    "local_ocr",
    "register",
    "resolve",
    "resolve_provider",
    "structured",
    "usage_limit",
    "wrap_untrusted",
]

events.declare(
    "ai.assignment.updated",
    "ai.local_embedding.downloaded",
    "ai.local_model.deleted",
    "ai.local_ocr.downloaded",
    "ai.provider.created",
    "ai.provider.deleted",
    "ai.provider.updated",
    "ai.usage.limit_reached",
)


def register(app: FastAPI) -> None:
    app.state.ai = AiRuntime()
