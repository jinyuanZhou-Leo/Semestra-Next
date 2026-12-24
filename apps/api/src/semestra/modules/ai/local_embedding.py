"""Local search models (M06 §8, used by M07 for vector search): which there are, who uses which,
and having them here. `ai.engine` runs them.

A model is one file, downloaded the first time it is needed into `<DATA_DIR>/models/embedding`
and shared by every user of the server. Where the program that runs it is not here yet, it comes
along with it.
"""

import os
import shutil
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import anyio

from semestra.core.config import Settings
from semestra.modules.ai import local_download
from semestra.modules.ai.engine import Engine, Model, builds
from semestra.modules.ai.engine.server import Pooling
from semestra.modules.ai.local_download import Download, Progress, RemoteFile
from semestra.modules.ai.resolve import AiConfig, resolve


@dataclass(frozen=True)
class Preset:
    # A fixed revision. Conversions differ: some of e5-small's split texts into the wrong tokens
    # without any error (2026-12-24), so another file has to be measured first.
    repo: str
    revision: str
    file: str
    size: int
    sha256: str
    pooling: Pooling
    max_tokens: int
    # Names the vectors it writes. Another name has every user's files embedded again.
    space: str
    query_prefix: str = ""
    passage_prefix: str = ""


# Smallest first.
PRESETS: dict[str, Preset] = {
    "multilingual-e5-small": Preset(
        repo="TwinSunsLLC/multilingual-e5-small-gguf",
        revision="b6cac9615d4ecce28d7f22539b7322d695fc2886",
        file="multilingual-e5-small-q8_0.gguf",
        size=132_439_008,
        sha256="e011debc1208e31bf7b6aebee2d9fc8bd2ca11694a77ed66ac9d0c9d0a877c93",
        pooling="mean",
        max_tokens=511,  # as the file says; 512 are refused
        space="q8_0",
        query_prefix="query: ",
        passage_prefix="passage: ",
    ),
    "qwen3-embedding-0.6b": Preset(
        repo="Qwen/Qwen3-Embedding-0.6B-GGUF",
        revision="370f27d7550e0def9b39c1f16d3fbaa13aa67728",
        file="Qwen3-Embedding-0.6B-Q8_0.gguf",
        size=639_150_592,
        sha256="06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439",
        pooling="last",
        max_tokens=512,
        # The ONNX file it ran from until 2026-12: the vectors are the same (cosine 1.000).
        space="model_fp16",
        query_prefix=(
            "Instruct: Given a web search query, retrieve relevant passages that answer the query\n"
            "Query:"
        ),
    ),
}
DEFAULT = "multilingual-e5-small"
# The longest input given to a model (longer input only costs time); M07 sizes its chunks to fit.
MAX_TOKENS = 512

_KEY = "embedding:"
DOWNLOAD_POLL_SECONDS = 0.5


def available(settings: Settings) -> bool:
    return settings.local_embedding and builds.supported(settings)


def default_model(settings: Settings) -> str:
    chosen = settings.local_embedding_model
    return chosen if chosen in PRESETS else DEFAULT


def choice(settings: Settings, config: AiConfig) -> str | None:
    """The local model that embeds this user's texts, or None when a provider's model does:
    local embedding is not available, the user picked a provider's model, or (on automatic) a
    provider or the instance has an embedding model. Automatic only falls back to the local
    model, so turning local embedding on never moves anyone's vectors to a different model."""
    if not available(settings):
        return None
    row = config.assignment("embedding")
    if row is None or (row.provider_id is None and row.model is None):  # Auto
        if resolve(settings, config, "embedding", with_key=False) is not None:
            return None
        return default_model(settings)
    if row.provider_id is not None:
        return None
    return row.model if row.model in PRESETS else default_model(settings)


def model_tag(model: str) -> str:
    """The model's name in the vector space's fingerprint: changing models rebuilds vectors."""
    return f"local:{model}@{PRESETS[model].space}"


async def embed(
    engine: Engine, settings: Settings, model: str, texts: Sequence[str], *, query: bool
) -> list[list[float]]:
    preset = PRESETS[model]
    prefix = preset.query_prefix if query else preset.passage_prefix
    return await engine.embed(
        builds.program(settings),
        Model(_file(settings, model), preset.pooling, preset.max_tokens),
        settings,
        [prefix + text for text in texts],
        query=query,
    )


# --- files ------------------------------------------------------------------------------------


def models_dir(settings: Settings) -> Path:
    return settings.local_embedding_dir or settings.data_dir / "models" / "embedding"


def model_dir(settings: Settings, model: str) -> Path:
    return models_dir(settings) / model


def _file(settings: Settings, model: str) -> Path:
    return model_dir(settings, model) / PRESETS[model].file


def downloaded(settings: Settings, model: str) -> bool:
    return _file(settings, model).is_file()


def ready(settings: Settings, model: str) -> bool:
    """The model and what runs it are here. After an update that brings a new release of the
    engine, a model that is here waits for that."""
    return downloaded(settings, model) and builds.installed(settings)


def downloading() -> list[str]:
    return local_download.downloading(_KEY)


def size(settings: Settings, model: str) -> int:
    """Bytes the model takes on disk (blocking)."""
    return local_download.dir_size(model_dir(settings, model))


async def delete(engine: Engine, settings: Settings, model: str) -> None:
    """Removes the model. Its server is ended first, as it holds the file."""
    await engine.stop(_file(settings, model))
    await anyio.to_thread.run_sync(local_download.remove, model_dir(settings, model))


def remove_onnx_models(settings: Settings) -> None:
    """Removes what versions before 2.20 downloaded (blocking): nothing reads it any more, and
    the settings do not list it."""
    for note in models_dir(settings).glob("*/semestra.json"):
        local_download.remove(note.parent)


def _fetch(settings: Settings, model: str, state: Download) -> None:
    preset = PRESETS[model]
    here = downloaded(settings, model)
    state.total = builds.missing_bytes(settings) + (0 if here else preset.size)
    if not here:
        host = os.environ.get("HF_ENDPOINT", "https://huggingface.co").rstrip("/")
        url = f"{host}/{preset.repo}/resolve/{preset.revision}/{preset.file}"
        folder = state.staging / "model"
        folder.mkdir()
        file = RemoteFile(url, preset.size, preset.sha256)
        local_download.fetch_file(file, folder / preset.file)
        target = model_dir(settings, model)
        shutil.rmtree(target, ignore_errors=True)  # the ONNX model of an older version
        folder.rename(target)
        state.placed += preset.size
    builds.fetch(settings, state)


async def download(settings: Settings, model: str, progress: Progress | None = None) -> None:
    """Makes sure the model, and what runs it, is here, reporting `progress(bytes_received,
    total_bytes)` meanwhile (shared by everyone waiting for it; see `local_download.ensure`)."""
    if model not in PRESETS:
        raise ValueError(f"unknown local embedding model {model!r}")
    await local_download.ensure(
        _KEY + model,
        parent=models_dir(settings),
        present=lambda: ready(settings, model),
        fetch=lambda state: _fetch(settings, model, state),
        progress=progress,
        poll_seconds=DOWNLOAD_POLL_SECONDS,
    )


def download_blocking(settings: Settings, model: str) -> None:
    """`download` for the command line (`semestra embedding-models`)."""
    anyio.run(download, settings, model)
