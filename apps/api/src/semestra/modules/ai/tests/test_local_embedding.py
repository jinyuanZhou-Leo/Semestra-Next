"""Local search models: picking one, downloading it, embedding with it. The downloads and the
engine are replaced with fakes; `engine/tests` has the engine itself."""

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
import respx

from semestra.core.errors import AppError
from semestra.modules import ai as ai_module
from semestra.modules.ai import local_download, local_embedding
from semestra.modules.ai.engine import Engine, Model, builds
from semestra.modules.ai.local_download import RemoteFile
from semestra.modules.ai.resolve import load_config
from semestra.modules.ai.tests.conftest import Ai, models_ok
from semestra.testing import network_wait

RunJobs = Callable[[], Awaitable[None]]


@pytest.fixture
def local(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Any]:
    """Local embedding turned on, with files "downloaded" by writing something."""
    seen: dict[str, Any] = {"fetched": [], "embedded": []}
    names = {preset.file: model for model, preset in local_embedding.PRESETS.items()}
    program = tmp_path / "engine" / "llama-server"
    monkeypatch.setattr(local_embedding, "available", lambda settings: True)
    monkeypatch.setattr(local_embedding, "models_dir", lambda settings: tmp_path / "models")
    monkeypatch.setattr(local_embedding, "DOWNLOAD_POLL_SECONDS", 0.01)
    monkeypatch.setattr(builds, "program", lambda settings: program)
    monkeypatch.setattr(builds, "missing_bytes", lambda settings: 0)

    def fetch_file(file: RemoteFile, into: Path) -> None:
        seen["fetched"].append(names[into.name])
        into.write_text("model")

    def fetch_engine(settings: Any, state: Any) -> None:
        program.parent.mkdir(exist_ok=True)
        program.touch()

    async def embed(
        self: Engine, program: Path, model: Model, settings: Any, texts: Any, *, query: bool
    ) -> list[list[float]]:
        network_wait("local embedding")
        seen["embedded"].append((model.path.name, query, list(texts)))
        return [[1.0, 0.0, 0.0] for _ in texts]

    monkeypatch.setattr(local_download, "fetch_file", fetch_file)
    monkeypatch.setattr(builds, "fetch", fetch_engine)
    monkeypatch.setattr(Engine, "embed", embed)
    return seen


def _entry(status: dict[str, Any]) -> dict[str, Any]:
    return next(e for e in status["local"] if e["purpose"] == "embedding")


async def test_auto_uses_the_default_model_once_it_is_here(
    ai: Ai, local: dict[str, Any], run_jobs: RunJobs
):
    status = await ai.call("GET", "/ai/status")
    entry = _entry(status)
    assert entry["models"] == list(local_embedding.PRESETS)
    assert (entry["default"], entry["downloaded"]) == ("multilingual-e5-small", [])
    row = next(s for s in status["items"] if s["purpose"] == "embedding")
    assert (row["source"], row["model"]) == ("local", "multilingual-e5-small")

    # Not here yet: features that need vectors wait (files are indexed by keyword meanwhile).
    async with ai.ctx() as ctx:
        assert not await ctx.run(ai_module.available, "embedding")
        with pytest.raises(AppError) as missing:
            await ai_module.embed(ctx, ["x"], source_module="test")
        assert missing.value.code == "ai.local_model_missing"
        await ctx.run(ai_module.local_jobs.prepare_embedding)
        await ctx.commit()
    await run_jobs()
    assert local["fetched"] == ["multilingual-e5-small"]

    async with ai.ctx() as ctx:
        assert await ctx.run(ai_module.available, "embedding")
        result = await ai_module.embed(ctx, ["a", "b"], source_module="test")
        query = await ai_module.embed(ctx, ["q"], source_module="test", query=True)
        assert await ctx.run(ai_module.embedding_model) == (
            "local",
            "local:multilingual-e5-small@q8_0",
        )
    assert (result.provider_kind, result.model, result.dim) == (
        "local",
        "local:multilingual-e5-small@q8_0",
        3,
    )
    assert len(query.vectors) == 1
    assert local["embedded"][-2:] == [
        ("multilingual-e5-small-q8_0.gguf", False, ["passage: a", "passage: b"]),
        ("multilingual-e5-small-q8_0.gguf", True, ["query: q"]),
    ]


async def test_a_deleted_model_is_gone_until_it_is_needed_again(
    ai: Ai, local: dict[str, Any], run_jobs: RunJobs, monkeypatch: pytest.MonkeyPatch
):
    stopped: list[bool] = []

    real = Engine.remove

    async def remove(self: Engine, path: Path, remove: Callable[[], None]) -> None:
        stopped.append(path.exists())  # noqa: ASYNC240
        await real(self, path, remove)

    monkeypatch.setattr(Engine, "remove", remove)
    async with ai.ctx() as ctx:
        await ctx.run(ai_module.local_jobs.prepare_embedding)
        await ctx.commit()
    await run_jobs()
    model = "multilingual-e5-small"
    assert _entry(await ai.call("GET", "/ai/status"))["sizes"][model] > 0

    monkeypatch.setattr(local_embedding, "downloading", lambda: [model])
    body = {"purpose": "embedding", "model": model}
    busy = await ai.call("POST", "/ai/local-models/delete", json=body, status=409)
    assert busy["error"]["code"] == "ai.local_model_busy"
    monkeypatch.setattr(local_embedding, "downloading", lambda: [])

    await ai.call("POST", "/ai/local-models/delete", json=body)
    assert stopped == [True]  # through the engine, which has its server let go of the file
    assert not local_embedding.model_dir(ai.app.state.settings, model).exists()
    entry = _entry(await ai.call("GET", "/ai/status"))
    assert (entry["downloaded"], entry["sizes"]) == ([], {})
    async with ai.ctx() as ctx:
        assert not await ctx.run(ai_module.available, "embedding")
    await ai.call("POST", "/ai/local-models/delete", json=body, status=404)

    # Search brings it back (files keep their vectors, so nothing else would), unless the last
    # download failed: that one is retried from the settings.
    async with ai.ctx() as ctx:
        await ctx.run(ai_module.local_jobs.restore_embedding)
        await ctx.commit()
    await run_jobs()
    assert local["fetched"] == [model, model]
    await ai.call("POST", "/ai/local-models/delete", json=body)
    monkeypatch.setattr(
        local_download, "fetch_file", lambda *args: (_ for _ in ()).throw(OSError())
    )
    async with ai.ctx() as ctx:
        await ctx.run(ai_module.local_jobs.restore_embedding)
        await ctx.commit()
    await run_jobs()
    async with ai.ctx() as ctx:
        failed = await ctx.run(ai_module.local_jobs.latest_download, "embedding", model)
        await ctx.run(ai_module.local_jobs.restore_embedding)
        await ctx.commit()
        assert await ctx.run(ai_module.local_jobs.latest_download, "embedding", model) == failed


async def test_the_model_someone_picks_replaces_the_one_in_use(
    ai: Ai, local: dict[str, Any], run_jobs: RunJobs
):
    body = {"purpose": "embedding", "provider_id": None}
    await ai.call("PUT", "/ai/assignments", status=422, json={**body, "model": "bge-m3"})
    await ai.call("PUT", "/ai/assignments", json={**body, "model": "qwen3-embedding-0.6b"})
    assert _entry(await ai.call("GET", "/ai/status"))["download_job"] is None
    await run_jobs()  # the vector rebuild has nothing to embed, so it fetches nothing
    assert local["fetched"] == []
    await ai.call("POST", "/ai/local-models/download", json={"purpose": "embedding"})
    await run_jobs()
    assert local["fetched"] == ["qwen3-embedding-0.6b"]
    async with ai.ctx() as ctx:
        # The name its vectors had when it ran on ONNX Runtime: they are kept.
        assert await ctx.run(ai_module.embedding_model) == (
            "local",
            "local:qwen3-embedding-0.6b@model_fp16",
        )
        await ai_module.embed(ctx, ["q"], source_module="test", query=True)
    prefix = "Instruct: Given a web search query, retrieve relevant passages that answer the query"
    assert local["embedded"][-1:] == [
        ("Qwen3-Embedding-0.6B-Q8_0.gguf", True, [f"{prefix}\nQuery:q"])
    ]


async def test_an_update_of_the_engine_is_fetched_for_a_model_that_is_here(
    ai: Ai, local: dict[str, Any], run_jobs: RunJobs, monkeypatch: pytest.MonkeyPatch
):
    model = "multilingual-e5-small"
    await ai.call("POST", "/ai/local-models/download", json={"purpose": "embedding"})
    await run_jobs()
    builds.program(ai.app.state.settings).unlink()
    # It cannot be used, so the settings offer the download, which brings what is missing.
    assert _entry(await ai.call("GET", "/ai/status"))["downloaded"] == []
    async with ai.ctx() as ctx:
        assert not await ctx.run(ai_module.available, "embedding")
        await ctx.run(ai_module.local_jobs.restore_embedding)
        await ctx.commit()
    await run_jobs()
    async with ai.ctx() as ctx:
        assert await ctx.run(ai_module.available, "embedding")
    assert local["fetched"] == [model]  # the engine alone
    assert _entry(await ai.call("GET", "/ai/status"))["downloaded"] == [model]


async def test_onnx_models_of_earlier_versions_go(ai: Ai, local: dict[str, Any]):
    settings = ai.app.state.settings
    old = local_embedding.models_dir(settings) / "bge-m3"
    old.mkdir(parents=True)
    (old / "semestra.json").write_text("{}")
    kept = local_embedding.model_dir(settings, "multilingual-e5-small")
    kept.mkdir()
    local_embedding.remove_onnx_models(settings)
    assert [p.name for p in local_embedding.models_dir(settings).iterdir()] == [kept.name]


async def test_auto_keeps_a_providers_embedding_model(
    ai: Ai, local: dict[str, Any], mock: respx.MockRouter
):
    # Turning local embedding on (e.g. by upgrading the image) must not move vectors elsewhere.
    models_ok(mock)
    await ai.provider("openai")
    row = next(
        s for s in (await ai.call("GET", "/ai/status"))["items"] if s["purpose"] == "embedding"
    )
    assert row["source"] != "local"
    async with ai.ctx() as ctx:
        assert local_embedding.choice(ctx.settings, await ctx.run(load_config)) is None
        await ctx.run(ai_module.local_jobs.prepare_embedding)
    assert local["fetched"] == []
