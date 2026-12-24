"""Running `llama-server`: with a stand-in that fails on demand, and (`live`, on every system the
desktop app is built for, in `desktop.yml`) the real one with a model of random numbers."""

import asyncio
import json
import subprocess
import sys
import threading
from pathlib import Path

import httpx
import pytest
import respx
from pydantic import ValidationError

from devtools import windows_dlls
from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.modules.ai import local_download
from semestra.modules.ai.engine import Engine, Model, builds, keeper, server
from semestra.modules.ai.local_download import Download, RemoteFile

# `tiny.gguf`: a BERT with one layer of 16 random numbers per token, whose words are letters.
TINY = Path(__file__).with_name("tiny.gguf")

# Answers as `llama-server` does. A token is a letter's code, between 1 and 2. Next to the model,
# `events` gets what happened. A text that names a failure has it on the graphics card, and after
# "always" on the CPU too.
STAND_IN = """
import json, os, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

args = sys.argv[1:]
option = lambda name: args[args.index(name) + 1] if name in args else None
events = Path(option("--model")).with_name("events")

graphics = option("--device") != "none"

def note(*event):
    with events.open("a") as out:
        out.write(json.dumps(event) + "\\n")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def answer(self, body, status=200):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        never = graphics and "slow start" in option("--model")
        self.answer({}, 503 if never else 200)
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.headers["Authorization"] != "Bearer " + os.environ["LLAMA_API_KEY"]:
            return self.answer({}, 401)
        if self.path == "/tokenize":
            text = body["content"]
            failure = text.removeprefix("always ") if graphics or "always" in text else ""
            if failure == "crash": os._exit(1)
            if failure == "hang": time.sleep(60)
            if failure == "error": return self.answer({}, 500)
            if failure == "refuse": return self.answer({}, 400)
            tokens = [1, *map(ord, text), 2]
            return self.answer({"tokens": [0] if failure == "nan" else tokens})
        note("embed", body["input"])
        sizes = enumerate(map(len, body["input"]))
        rows = [{"index": n, "embedding": [float(size), 0.0]} for n, size in sizes]
        if body["input"] == [[0]]: rows[0]["embedding"] = [None, None]
        self.answer({"data": rows[::-1]})

if "broken" in option("--model"): sys.exit(1)
note("start", option("--device"))
ThreadingHTTPServer(("127.0.0.1", int(option("--port"))), Handler).serve_forever()
"""

stand_in = pytest.mark.skipif(sys.platform == "win32", reason="a script is no program on Windows")


class Rig:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.program = folder / "llama-server"
        self.program.write_text(f"#!{sys.executable}\n{STAND_IN}")
        self.program.chmod(0o755)
        self.engine = Engine()
        self.made: set[str] = set()
        self.settings = Settings(env="dev", data_dir=folder)

    def events(self) -> list[list[object]]:
        lines = (self.folder / "events").read_text().splitlines()
        return [json.loads(line) for line in lines]

    async def embed(
        self, *texts: str, query: bool = True, model: str = "model.gguf"
    ) -> list[list[float]]:
        path = self.folder / model
        if model not in self.made:
            self.made.add(model)
            path.touch()
        used = Model(path, "mean", 8)
        return await self.engine.embed(self.program, used, self.settings, texts, query=query)


@pytest.fixture
async def rig(tmp_path: Path):
    made = Rig(tmp_path)
    yield made
    await made.engine.stop_all()


@stand_in
async def test_one_server_answers_all_and_texts_are_cut_to_size(rig: Rig) -> None:
    assert await rig.embed("ab") == [[4.0, 0.0]]
    texts = ["x" * n for n in range(1, 11)]
    vectors = await rig.embed(*texts, query=False)
    # In the order of the texts, though the server answers in another; at most 8 tokens each.
    assert [v[0] for v in vectors] == [3, 4, 5, 6, 7, 8, 8, 8, 8, 8]
    start, _, first, second = rig.events()
    assert start == ["start", None]
    assert [len(batch[1]) for batch in (first, second)] == [server.BATCH, 2]  # pyright: ignore[reportArgumentType]
    assert second[1] == [[1, *[ord("x")] * 6, 2]] * 2  # the closing token stays


@stand_in
async def test_a_search_goes_between_the_batches_of_a_document(rig: Rig) -> None:
    await rig.embed("warm")
    document = asyncio.create_task(rig.embed(*["d"] * server.BATCH * 40, query=False))
    async with asyncio.timeout(10):
        while len(rig.events()) < 4:  # noqa: ASYNC110 (another process writes them)
            await asyncio.sleep(0)
    await rig.embed("search")
    assert not document.done()
    await document


def _starts(rig: Rig) -> list[object]:
    """The `--device` of each server started."""
    return [device for what, device in rig.events() if what == "start"]


@stand_in
@pytest.mark.parametrize("failure", ["crash", "hang", "error", "nan"])
async def test_when_the_graphics_card_fails_the_cpu_takes_over(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    monkeypatch.setattr(server, "GRAPHICS_SECONDS", 1)
    monkeypatch.setattr(server, "BATCH_SECONDS", 1)
    await rig.embed("ab")
    # The callers notice nothing, nor does one that only shared the server.
    answers = await asyncio.gather(rig.embed(failure), rig.embed("ab"))
    assert answers == [[[float(min(len(failure) + 2, 8)), 0.0]], [[4.0, 0.0]]]
    assert _starts(rig) == [None, "none"]
    # Only when the CPU fails as well is it an error, and the next one has a new server.
    with pytest.raises(AppError) as failed:
        await rig.embed(f"always {failure}")
    assert failed.value.code == ("ai.timeout" if failure == "hang" else "ai.local_model_failed")
    assert await rig.embed("ab") == [[4.0, 0.0]]
    assert _starts(rig) == [None, "none", "none"]


@stand_in
async def test_a_graphics_card_that_never_gets_ready_leaves_it_to_the_cpu(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(server, "GRAPHICS_SECONDS", 1)
    assert await rig.embed("ab", model="slow start.gguf") == [[4.0, 0.0]]
    assert _starts(rig) == [None, "none"]


@stand_in
async def test_what_the_server_refuses_says_nothing_about_the_graphics_card(rig: Rig) -> None:
    with pytest.raises(AppError) as refused:
        await rig.embed("refuse")
    assert refused.value.code == "ai.local_model_failed"
    assert await rig.embed("ab") == [[4.0, 0.0]]
    assert _starts(rig) == [None]


@stand_in
async def test_a_program_that_does_not_start_is_an_error(rig: Rig) -> None:
    with pytest.raises(AppError) as broken:
        await rig.embed("ab", model="broken.gguf")
    assert broken.value.code == "ai.local_model_failed"


@stand_in
async def test_a_search_while_the_model_is_deleted_starts_nothing(rig: Rig) -> None:
    await rig.embed("ab")
    model = rig.folder / "model.gguf"
    process = rig.engine._servers[model].process  # pyright: ignore[reportPrivateUsage]
    waiting = asyncio.create_task(rig.embed("hang"))
    while model not in rig.engine._servers or len(rig.events()) < 2:  # noqa: ASYNC110  # pyright: ignore[reportPrivateUsage]
        await asyncio.sleep(0.01)
    removing, go = threading.Event(), threading.Event()

    def remove() -> None:
        assert process.poll() is not None  # it holds the file no more
        removing.set()
        go.wait(10)
        model.unlink()

    deleting = asyncio.create_task(rig.engine.remove(model, remove))
    await asyncio.to_thread(removing.wait, 10)
    late = asyncio.create_task(rig.embed("ab"))  # between the end of the server and of the file
    await asyncio.sleep(0.05)
    go.set()
    await deleting
    for asked in (waiting, late):
        with pytest.raises(AppError) as gone:
            await asked
        assert gone.value.code == "ai.local_model_missing"
    assert _starts(rig) == [None]


@stand_in
async def test_ending_a_server_twice_waits_for_its_end_twice(rig: Rig) -> None:
    await rig.embed("ab")
    (running,) = rig.engine._servers.values()  # pyright: ignore[reportPrivateUsage]

    async def stop() -> bool:
        await running.stop()
        return running.process.poll() is not None

    assert await asyncio.gather(stop(), stop()) == [True, True]


def test_the_time_until_a_model_gives_its_memory_back_is_at_least_a_second() -> None:
    # The server takes whole seconds, and does not start with 0.
    with pytest.raises(ValidationError):
        Settings(env="dev", local_embedding_idle_seconds=0.5)


def test_the_server_ends_with_the_api(tmp_path: Path) -> None:
    # The API's end of the pipe closes however it ends; the program below says so by its own pipe.
    child = [sys.executable, "-c", "import time; print('here', flush=True); time.sleep(60)"]
    process = subprocess.Popen(  # noqa: S603
        [sys.executable, keeper.__file__, *child], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    )
    assert process.stdin is not None
    assert process.stdout is not None
    assert process.stdout.readline().strip() == b"here"
    process.stdin.close()
    assert process.stdout.read() == b""  # both let go of it
    process.stdout.close()
    process.wait(10)


def test_a_file_that_is_not_the_expected_one_is_refused(tmp_path: Path) -> None:
    with respx.mock as mock:
        mock.get("https://files.test/a").mock(httpx.Response(302, headers={"location": "/b"}))
        mock.get("https://files.test/b").respond(content=b"other")
        with pytest.raises(ValueError, match="not the file"):
            local_download.fetch_file(
                RemoteFile("https://files.test/a", 5, "0" * 64), tmp_path / "f"
            )


def test_two_models_downloading_at_once_bring_one_engine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(env="dev", data_dir=tmp_path)
    monkeypatch.setattr(builds, "_machine", lambda: ("linux", "x86_64"))
    old = tmp_path / "engine" / "b1-ubuntu-x64"
    old.mkdir(parents=True)
    unpacked: list[Path] = []

    def unpack(build: builds.Build, staging: Path, folder: Path) -> None:
        unpacked.append(folder)
        folder.mkdir()
        builds.program(settings).touch()

    monkeypatch.setattr(builds, "unpack", unpack)
    threads = [
        threading.Thread(target=builds.fetch, args=(settings, Download(tmp_path))) for _ in "ab"
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(unpacked) == 1
    assert builds.installed(settings)
    assert not old.exists()  # the release before


# Parts of Windows itself.
WINDOWS = {
    *("advapi32.dll", "bcrypt.dll", "bcryptprimitives.dll", "crypt32.dll", "iphlpapi.dll"),
    *("kernel32.dll", "ntdll.dll", "psapi.dll", "ws2_32.dll"),
}


@pytest.mark.live
def test_the_windows_build_has_beside_it_what_windows_lacks(tmp_path: Path) -> None:
    folder = tmp_path / "engine"
    builds.unpack(builds.BUILDS["win32", "x86_64"], tmp_path, folder)
    here = windows_dlls.names(folder)
    found = windows_dlls.programs(folder)
    assert "llama-server.exe" in here
    for program in found:
        lacking = {
            name
            for name in windows_dlls.imports(program) - here - WINDOWS
            if not name.startswith("api-ms-win-")
        }
        # Comes with the driver of a graphics card; without one, the CPU does the work.
        assert lacking <= ({"vulkan-1.dll"} if program.name == "ggml-vulkan.dll" else set())


@pytest.mark.live
async def test_the_real_engine(tmp_path: Path) -> None:
    settings = Settings(env="dev", data_dir=tmp_path / "data", local_embedding_idle_seconds=1)
    staging = tmp_path / "staging"
    staging.mkdir()
    await asyncio.to_thread(builds.fetch, settings, Download(staging))
    engine, program = Engine(), builds.program(settings)
    model = Model(TINY, "mean", 511)
    try:
        (query,) = await engine.embed(program, model, settings, ["query: abc"], query=True)
        assert len(query) == 16
        assert sum(x * x for x in query) == pytest.approx(1, abs=1e-3)
        long = ["a b c " * 400, "query: abc"] * server.BATCH
        vectors = await engine.embed(program, model, settings, long, query=False)
        assert vectors[1] == pytest.approx(query, abs=1e-3)
        await asyncio.sleep(3)  # it gave the model's memory back, and loads it again
        (again,) = await engine.embed(program, model, settings, ["query: abc"], query=True)
        assert again == pytest.approx(query, abs=1e-3)
    finally:
        await engine.stop_all()
