"""Local OCR of scanned pages with PaddleOCR (PP-OCR) on ONNX Runtime (M06, used by M07 §3.1).

Only self-hosted installs have it (`uv sync --extra ocr`, or the `-ocr` image). Inference runs on
the CPU, so the same code serves Linux containers and a Mac running the API natively. It runs in a
child process (`files.isolated.ocr_session`), which renders a document's pages, loads the engine
(`semestra.parsing.ocr_engine`) once and reads the pages one at a time.

Models are not part of the install: each is downloaded the first time it is needed (`download`),
into PaddleX's cache (`PADDLE_PDX_CACHE_HOME`, under `/data` in the image), and shared by every
user of the server.
"""

import contextlib
import importlib.util
import os
import shutil
from functools import cache
from pathlib import Path

import anyio
import structlog

from semestra.core.config import Settings
from semestra.core.context import SyncCtx
from semestra.modules.ai import local_download
from semestra.modules.ai.local_download import Download, Progress
from semestra.modules.ai.models import AiModelAssignment
from semestra.modules.ai.resolve import AiConfig

log = structlog.get_logger(__name__)

# The PP-OCR models a user can pick, smallest first. `SEMESTRA_LOCAL_OCR_MODEL` is the one used
# until a user picks.
MODELS = ("PP-OCRv6_small", "PP-OCRv6_medium")


@cache
def _installed() -> bool:
    return all(importlib.util.find_spec(m) is not None for m in ("paddleocr", "onnxruntime"))


def available(settings: Settings) -> bool:
    return settings.local_ocr and _installed()


def default_model(settings: Settings) -> str:
    return settings.local_ocr_model if settings.local_ocr_model in MODELS else "PP-OCRv6_medium"


def choice(settings: Settings, config: AiConfig) -> str | None:
    """The local model that reads this user's scanned pages, or None when they go to an AI
    model: local OCR is not installed, or the user picked a provider's model for OCR."""
    if not available(settings):
        return None
    row = config.assignment("ocr")
    if row is None or (row.provider_id is None and row.model is None):  # Auto
        return default_model(settings)
    if row.provider_id is not None:
        return None
    return row.model if row.model in MODELS else default_model(settings)


def picked(ctx: SyncCtx) -> bool:
    """Whether the user chose a local model for OCR themselves, rather than leaving it on Auto."""
    row = ctx.db.get(AiModelAssignment, (ctx.user_id, "ocr"))
    return row is not None and row.provider_id is None and row.model is not None


def model_tag(model: str) -> str:
    """Goes into the parser fingerprint, so changing the model re-reads documents."""
    return f"local:{model}"


# --- downloads --------------------------------------------------------------------------------


def _parts(model: str) -> tuple[str, str]:
    """PaddleX's names for the model's ONNX packages, which are also their cache directories."""
    return f"{model}_det_onnx", f"{model}_rec_onnx"


def models_dir() -> Path:
    """Where PaddleX keeps downloaded models (same rule as `paddlex.utils.cache`)."""
    home = os.environ.get("PADDLE_PDX_CACHE_HOME") or os.path.join(Path.home(), ".paddlex")
    return Path(home) / "official_models"


def downloaded(model: str) -> bool:
    return all((models_dir() / part).is_dir() for part in _parts(model))


def size(model: str) -> int:
    """Bytes the model takes on disk (blocking)."""
    return sum(local_download.dir_size(models_dir() / part) for part in _parts(model))


def delete(model: str) -> None:
    """Removes the model's files (blocking); the next scan that needs it downloads it again.
    A page being read with it finishes with the copy its process has open."""
    for part in _parts(model):
        local_download.remove(models_dir() / part)


# Seconds between progress reports while a model downloads.
DOWNLOAD_POLL_SECONDS = 0.5
_KEY = "ocr:"


def _fetch(model: str, state: Download) -> None:
    """Downloads the model's missing packages, from Hugging Face with a known size when it can
    (so progress has a total), otherwise through PaddleX's own list of mirrors. Each package is
    staged next to the cache and moved in whole, so a stopped download leaves nothing half done."""
    target = models_dir()
    missing = [part for part in _parts(model) if not (target / part).is_dir()]
    try:
        _fetch_from_hugging_face(missing, state)
    except Exception as exc:  # any failure falls back to the mirrors
        log.warning("local_ocr_download_hf_failed", model=model, error=repr(exc))
        state.total = None
        _fetch_from_mirrors(missing)
        return
    for part in missing:
        # Another process may have finished the same package first.
        with contextlib.suppress(OSError):
            (state.staging / part).rename(target / part)


def _fetch_from_hugging_face(parts: list[str], state: Download) -> None:
    # Plain HTTPS rather than Xet: each file grows on disk as it arrives (what the progress
    # measures), and no chunk cache is left behind. Read when huggingface_hub is first imported.
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    from huggingface_hub import HfApi, snapshot_download  # pyright: ignore[reportMissingImports]

    endpoint = os.environ.get("PADDLE_PDX_HUGGING_FACE_ENDPOINT", "https://huggingface.co")
    api = HfApi(endpoint=endpoint)
    repos = [f"PaddlePaddle/{part}" for part in parts]
    infos = [api.model_info(repo, files_metadata=True) for repo in repos]
    state.total = sum(s.size or 0 for info in infos for s in info.siblings or []) or None
    for part, repo in zip(parts, repos, strict=True):
        snapshot_download(repo_id=repo, local_dir=state.staging / part, endpoint=endpoint)
        # huggingface_hub's own bookkeeping for the download; the model does not need it.
        shutil.rmtree(state.staging / part / ".cache", ignore_errors=True)


def _fetch_from_mirrors(parts: list[str]) -> None:
    from paddlex.inference.utils.official_models import (  # pyright: ignore[reportMissingImports]
        official_models,
    )

    for part in parts:
        official_models.get_model_path(part.removesuffix("_onnx"), model_formats=("onnx",))


async def download(model: str, progress: Progress | None = None) -> None:
    """Makes sure the model is on disk, reporting `progress(bytes_received, total_bytes)` while
    it downloads (shared by everyone waiting for it; see `local_download.ensure`)."""
    if model not in MODELS:
        raise ValueError(f"unknown local OCR model {model!r}")
    await local_download.ensure(
        _KEY + model,
        parent=models_dir(),
        present=lambda: downloaded(model),
        fetch=lambda state: _fetch(model, state),
        progress=progress,
        poll_seconds=DOWNLOAD_POLL_SECONDS,
    )


def downloading() -> list[str]:
    """The models this process is downloading now, whoever asked for them."""
    return [m for m in local_download.downloading(_KEY) if m in MODELS]


def download_blocking(model: str) -> None:
    """`download` for the command line (`semestra ocr-models`)."""
    anyio.run(download, model)
