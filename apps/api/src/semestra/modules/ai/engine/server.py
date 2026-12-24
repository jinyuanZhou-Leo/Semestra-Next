"""Vectors from `llama-server`, one server for each model in use.

Embedding happens for every search as well as for every new document, so a server stays once it
is started: a query takes milliseconds then. After `local_embedding_idle_seconds` without a
request it lets go of the model's memory by itself and loads it again for the next one.

It listens on this computer only and answers only to a key made up for it. A server that ends by
itself is started again on the next request; when it was using the graphics card, that may be
why (a driver that cannot do what it says), so from then on it runs on the CPU.
"""

import asyncio
import os
import secrets
import socket
import subprocess
import sys
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import anyio
import anyio.to_thread
import httpx
import structlog

from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.modules.ai.engine import keeper

log = structlog.get_logger(__name__)

type Pooling = Literal["mean", "last"]

# Documents go in batches of this many texts, one batch at a time over all users, and a search
# goes in between them: it waits for one batch at most.
BATCH = 8
# Room for one text of `Model.max_tokens` in each place of a batch.
CONTEXT = 576
# A model loads from disk within this; the first time on a graphics card, its programs are made.
START_SECONDS = 300
# Only catches a stuck server: a slow computer takes a minute for a batch of the larger model.
BATCH_SECONDS = 600


@dataclass(frozen=True)
class Model:
    """A model file and how to use it."""

    path: Path
    pooling: Pooling
    max_tokens: int  # of a text, with what the model puts around it


class _Ended(Exception):
    """The server is not running any more."""


def _threads(setting: int) -> int:
    return setting if setting > 0 else max(1, (os.cpu_count() or 2) // 2)


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@dataclass
class _Server:
    process: subprocess.Popen[bytes]
    client: httpx.AsyncClient
    stopped: bool = False
    deleted: bool = False  # stopped because its model is going away

    @property
    def running(self) -> bool:
        return not self.stopped and self.process.poll() is None

    def _end(self) -> None:
        assert self.process.stdin is not None
        self.process.stdin.close()  # the keeper ends the server, then itself
        try:
            self.process.wait(10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()

    async def stop(self) -> None:
        if self.stopped:
            return
        self.stopped = True
        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(self._end)
            await self.client.aclose()

    async def ready(self) -> None:
        deadline = time.monotonic() + START_SECONDS
        while time.monotonic() < deadline:
            if not self.running:
                raise _Ended
            try:
                if (await self.client.get("/health")).status_code == 200:
                    return
            except httpx.TransportError:
                pass
            await asyncio.sleep(0.05)
        raise TimeoutError

    async def _ask(self, path: str, body: dict[str, Any]) -> Any:
        try:
            answer = await self.client.post(path, json=body)
        except httpx.TimeoutException as exc:
            raise TimeoutError from exc
        except httpx.TransportError as exc:
            raise _Ended from exc
        if answer.status_code != 200:
            raise AppError("ai.local_model_failed", 500) from RuntimeError(
                f"{path} answered {answer.status_code}: {answer.text[:300]}"
            )
        return answer.json()

    async def embed(self, texts: Sequence[str], max_tokens: int) -> list[list[float]]:
        """The server refuses a text that is too long, so each goes as tokens, cut to size with
        the model's closing token kept."""
        inputs: list[list[int]] = []
        for text in texts:
            answer = await self._ask("/tokenize", {"content": text, "add_special": True})
            tokens: list[int] = answer["tokens"]
            if len(tokens) > max_tokens:
                tokens = [*tokens[: max_tokens - 1], tokens[-1]]
            inputs.append(tokens)
        answer = await self._ask("/v1/embeddings", {"input": inputs})
        rows = sorted(answer["data"], key=lambda row: row["index"])
        return [row["embedding"] for row in rows]


async def _start(program: Path, model: Model, settings: Settings, *, cpu: bool) -> _Server:
    port, key = _free_port(), secrets.token_urlsafe(32)
    size = str(CONTEXT * BATCH)
    command = [
        *(sys.executable, "-I", "-S", keeper.__file__, str(program), "--model", str(model.path)),
        *("--host", "127.0.0.1", "--port", str(port), "--offline", "--no-ui"),
        *("--embedding", "--pooling", model.pooling, "--parallel", str(BATCH)),
        *("--ctx-size", size, "--batch-size", size, "--ubatch-size", size),
        *("--threads", str(_threads(settings.local_embedding_threads))),
        *("--sleep-idle-seconds", str(int(settings.local_embedding_idle_seconds))),
        *("--log-verbosity", "1"),  # errors, to the API's own log
        *(("--device", "none") if cpu else ()),
    ]
    # The key where other users of the computer cannot see it, unlike the command; and nothing
    # that was meant for a llama.cpp of the user's own.
    environment = {k: v for k, v in os.environ.items() if not k.startswith("LLAMA_")}
    environment["LLAMA_API_KEY"] = key
    process = await anyio.to_thread.run_sync(
        lambda: subprocess.Popen(  # noqa: S603
            command,
            env=environment,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
    )
    client = httpx.AsyncClient(
        base_url=f"http://127.0.0.1:{port}",
        headers={"Authorization": f"Bearer {key}"},
        timeout=httpx.Timeout(BATCH_SECONDS, connect=5),
        trust_env=False,  # never through a proxy
    )
    server = _Server(process, client)
    try:
        await server.ready()
    except BaseException:
        await server.stop()
        raise
    log.info("local_engine_started", model=model.path.name, cpu=cpu)
    return server


class Engine:
    """The servers of one API process."""

    def __init__(self) -> None:
        self._servers: dict[Path, _Server] = {}
        self._starting = asyncio.Lock()
        self._documents = asyncio.Lock()
        self._cpu = False  # after the graphics card failed

    async def _server(self, program: Path, model: Model, settings: Settings) -> _Server:
        async with self._starting:
            server = self._servers.get(model.path)
            if server is None or not server.running:
                server = await _start(program, model, settings, cpu=self._cpu)
                self._servers[model.path] = server
            return server

    async def _batch(
        self, program: Path, model: Model, settings: Settings, texts: Sequence[str]
    ) -> list[list[float]]:
        while True:
            cpu = self._cpu
            server = None
            try:
                server = await self._server(program, model, settings)
                return await server.embed(texts, model.max_tokens)
            except TimeoutError:
                if server is not None:
                    await server.stop()
                raise AppError("ai.timeout", 504) from None
            except _Ended as exc:
                if server is not None and server.deleted:
                    raise AppError("ai.local_model_missing", 409, model=model.path.stem) from exc
                if server is not None and server.stopped:
                    continue  # another request saw it end first: this one was not the reason
                self._cpu = True
                if server is not None:
                    await server.stop()  # its process may be a moment behind
                log.warning("local_engine_ended", model=model.path.name, cpu=cpu)
                if cpu:
                    raise AppError("ai.local_model_failed", 500) from exc

    async def embed(
        self, program: Path, model: Model, settings: Settings, texts: Sequence[str], *, query: bool
    ) -> list[list[float]]:
        """Unit vectors of `texts`. Raises `ai.timeout`, `ai.local_model_failed`, or
        `ai.local_model_missing` when the model was deleted meanwhile."""
        if query:
            return await self._batch(program, model, settings, texts)
        vectors: list[list[float]] = []
        for start in range(0, len(texts), BATCH):
            async with self._documents:
                vectors += await self._batch(program, model, settings, texts[start : start + BATCH])
        return vectors

    async def stop(self, path: Path) -> None:
        """Ends the server of the model at `path`, which lets go of the file."""
        async with self._starting:
            server = self._servers.pop(path, None)
            if server is not None:
                server.deleted = True
                await server.stop()

    async def stop_all(self) -> None:
        for path in list(self._servers):
            await self.stop(path)
