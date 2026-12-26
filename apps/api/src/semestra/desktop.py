"""`semestra desktop`: the API as the desktop app runs it (M19 §3-§5).

The app starts this process and talks to it over the pipes it gave it, one JSON object per line:

- stdin, first line: `Start` (the channel's key and where things are). Later lines are commands:
  `{"backup_dir": …}`, and `{"connections": {"access": "computer" | "network", "port": …} | null}`
  for whether other programs can connect (`_Outside`). The end of stdin means the app is gone or
  wants it to stop, so a crashed app never leaves a server behind.
- stdout: what it is doing (`{"status": "starting" | "preparing" | "backing_up" |
  "upgrading"}`), then either `{"port": …}` once it answers, followed by `{"backup": "done" |
  "failed"}` after each backup and `{"connections": "on" | "off" | "port_in_use"}` after each such
  command, or `{"failed": "data_too_new" | "upgrade_failed" | "disk_full" |
  "in_use" | "start_failed"}`. Anything a library prints goes to stderr, which the app keeps as
  the log.

Settings are read from the environment when `semestra.core.config` is first imported, so this
module imports nothing of the application at its top."""

import asyncio
import contextlib
import errno
import gc
import json
import os
import socket
import sqlite3
import sys
import threading
import time
import traceback
from collections.abc import Generator
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, TextIO

if TYPE_CHECKING:
    import uvicorn
    from fastapi import FastAPI

    from semestra.core.app_channel import Access, AppChannel

ORIGIN = "app://semestra"
# After the end of stdin: how long requests may take to finish, and when to leave regardless.
GRACE_SECONDS = 3
GIVE_UP_SECONDS = 12
# How long the process before this one may still have the data: longer than that.
WAIT_SECONDS = 20


@dataclass(frozen=True)
class Start:
    key: str
    data_dir: str
    web_dir: str
    backup_dir: str = ""
    # The local OCR and embedding libraries are installed (a separate download).
    local_ai: bool = False


class _Pipe:
    """This process's side of the conversation, on descriptors of its own: what anyone prints
    goes to stderr, and stdin is empty. A thread waits on the pipe all the time, and on Windows
    every library that looks at stdin when it is loaded would wait with it."""

    def __init__(self) -> None:
        self._in: TextIO = os.fdopen(os.dup(0), encoding="utf-8")
        nothing = os.open(os.devnull, os.O_RDONLY)
        os.dup2(nothing, 0)
        os.close(nothing)
        self._out: TextIO = os.fdopen(os.dup(1), "w", encoding="utf-8")
        os.dup2(2, 1)

    def say(self, **message: Any) -> None:
        self._out.write(json.dumps(message) + "\n")
        self._out.flush()

    def hear(self) -> dict[str, Any] | None:
        line = self._in.readline()
        return json.loads(line) if line else None


def environment(start: Start) -> dict[str, str]:
    """What the app decides; the rest stays at the defaults."""
    data = Path(start.data_dir)
    return {
        "SEMESTRA_ENV": "prod",
        "SEMESTRA_DATA_DIR": str(data),
        "SEMESTRA_DATABASE_URL": f"sqlite:///{(data / 'semestra.db').as_posix()}",
        "SEMESTRA_STORAGE_LOCAL_ROOT": str(data / "storage"),
        "SEMESTRA_SERVE_WEB": "true",
        "SEMESTRA_WEB_DIST_DIR": start.web_dir,
        "SEMESTRA_PUBLIC_WEB_ORIGIN": ORIGIN,
        "SEMESTRA_PUBLIC_API_ORIGIN": ORIGIN,
        "SEMESTRA_CORS_ORIGINS": "[]",
        # The user's own disk and network: no quota, and a model server at home is fine.
        "SEMESTRA_USER_STORAGE_QUOTA_BYTES": "0",
        "SEMESTRA_ALLOW_PRIVATE_EGRESS": "true",
        "SEMESTRA_BACKUP_DIR": start.backup_dir,
        # The app's sign-in window takes the address back by itself (M19 §4).
        "SEMESTRA_LMS_CANVAS_SIGN_IN": "true",
        "SEMESTRA_LOCAL_OCR": str(start.local_ai).lower(),
        "SEMESTRA_LOCAL_EMBEDDING": str(start.local_ai).lower(),
        "PADDLE_PDX_CACHE_HOME": str(data / "ocr-models"),
    }


class _InUse(Exception):
    """Another process has the data open: the one before, still ending."""


@contextlib.contextmanager
def _only_one(data: Path) -> Generator[None]:
    """Holds the data directory for this process. The system lets go of it when the process
    ends, however it ends."""
    with (data / "in-use.lock").open("a") as file:
        deadline = time.monotonic() + WAIT_SECONDS
        while not _locked(file.fileno()):
            if time.monotonic() > deadline:
                raise _InUse
            time.sleep(0.1)
        yield


def _locked(descriptor: int) -> bool:
    try:
        if sys.platform == "win32":
            import msvcrt

            os.lseek(descriptor, 0, os.SEEK_SET)
            msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return False
    return True


def _disk_full(error: BaseException | None) -> bool:
    while error is not None:
        if isinstance(error, OSError) and error.errno == errno.ENOSPC:
            return True
        if isinstance(error, sqlite3.Error) and (
            getattr(error, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL
        ):
            return True
        error = error.__cause__ or error.__context__
    return False


class _App:
    """The app on the other side of the pipe, listened to from the first moment to the last."""

    def __init__(self, pipe: _Pipe) -> None:
        self._pipe = pipe
        self._lock = threading.Lock()
        self._serving: (
            tuple[FastAPI, uvicorn.Server, _Outside, asyncio.AbstractEventLoop] | None
        ) = None
        # What was wanted of `_Outside` before there was one.
        self._early: list[dict[str, Any] | None] = []

    def listen(self) -> None:
        threading.Thread(target=self._follow, daemon=True).start()

    def serve(
        self,
        api: FastAPI,
        server: uvicorn.Server,
        outside: _Outside,
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        with self._lock:
            self._serving = (api, server, outside, loop)
        for wanted in self._early:
            outside.want(wanted)

    def _follow(self) -> None:
        """Carries out the app's commands until it closes the pipe, then ends this process."""
        while (message := self._pipe.hear()) is not None:
            if "connections" in message:
                with self._lock:
                    if self._serving is None:
                        self._early.append(message["connections"])
                    else:
                        _, _, outside, loop = self._serving
                        loop.call_soon_threadsafe(outside.want, message["connections"])
            if self._serving is not None and "backup_dir" in message:
                api, _, _, loop = self._serving
                loop.call_soon_threadsafe(api.state.backups.move_to, message["backup_dir"])
        with self._lock:
            if self._serving is None:
                os._exit(0)  # nobody waits for it; the next start undoes half an upgrade
        give_up = threading.Timer(GIVE_UP_SECONDS, os._exit, args=(1,))
        give_up.daemon = True
        give_up.start()
        self._serving[1].should_exit = True


class _Outside:
    """The listener for other programs (`TokensOnly`), beside the app's own in the same server:
    opened, moved and closed as the user changes it, without a restart. Lives in the event loop."""

    def __init__(self, pipe: _Pipe, api: FastAPI, channel: AppChannel) -> None:
        self._pipe = pipe
        self._api = api
        self._channel = channel
        # A command, or that there are no more.
        self._commands: asyncio.Queue[dict[str, Any] | Literal["stop"] | None] = asyncio.Queue()
        self._server: uvicorn.Server | None = None
        self._running: asyncio.Task[None] | None = None
        self._task = asyncio.create_task(self._follow())

    def want(self, connections: dict[str, Any] | None) -> None:
        self._commands.put_nowait(connections)

    async def settled(self) -> None:
        """What was wanted so far applies."""
        await self._commands.join()

    async def _follow(self) -> None:
        """One command after another, each finished before the next and answered. None ends this,
        whatever goes wrong with it: the switch would do nothing from then on."""
        from semestra.modules.auth.capabilities import app_address_changed

        while (wanted := await self._commands.get()) != "stop":
            before = self._channel.open_to
            try:
                self._pipe.say(connections=await self._apply(wanted))
                if self._channel.open_to != before:
                    await app_address_changed(self._api.state)
            except Exception:
                traceback.print_exc()
            self._commands.task_done()
        await self._close()

    async def _apply(self, wanted: dict[str, Any] | None) -> str:
        try:
            await self._close()
            if wanted is None:
                return "off"
            await self._open(wanted["access"], wanted["port"])
            return "on"
        except Exception:
            # Nearly always that. Whatever it was, another port is what the user can try.
            traceback.print_exc()
            return "port_in_use"

    async def _open(self, access: Access, port: int) -> None:
        import uvicorn

        from semestra.core.app_channel import TokensOnly

        class Server(uvicorn.Server):
            def capture_signals(self) -> contextlib.AbstractContextManager[None]:
                return contextlib.nullcontext()  # those are for the app's own listener

        listener = _listen("0.0.0.0" if access == "network" else "127.0.0.1", port)  # noqa: S104
        self._server = Server(
            uvicorn.Config(
                TokensOnly(self._api),
                lifespan="off",
                proxy_headers=False,
                access_log=False,
                ws="none",
                # Turned off, it is off: what is still being answered gets a moment.
                timeout_graceful_shutdown=1,
            )
        )
        self._running = asyncio.create_task(self._server.serve(sockets=[listener]))
        self._channel.open_to = (access, port)

    async def _close(self) -> None:
        self._channel.open_to = None
        server, running = self._server, self._running
        self._server = self._running = None
        if server is not None and running is not None:
            server.should_exit = True
            await running

    async def stop(self) -> None:
        """Lets the command under way finish, forgets those after it, and closes."""
        while not self._commands.empty():
            self._commands.get_nowait()
            self._commands.task_done()
        self._commands.put_nowait("stop")
        await self._task


def _listen(host: str, port: int) -> socket.socket:
    """Raises `OSError` when another program has the port."""
    if sys.platform != "win32":
        # macOS lets two programs have a port when only one of them has it on every address:
        # each would then get some of the other's requests.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.settimeout(1)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                raise OSError(errno.EADDRINUSE, os.strerror(errno.EADDRINUSE))
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if sys.platform == "win32":
            # There, `SO_REUSEADDR` would let another program take the port over.
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            # Connections just closed keep the port for a minute otherwise.
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((host, port))
        # Now, not when the server gets to it: before that, nothing says whether it can.
        listener.listen(128)
        listener.setblocking(False)
    except OSError:
        listener.close()
        raise
    return listener


def run() -> int:
    pipe = _Pipe()
    first = pipe.hear()
    if first is None:
        return 0
    start = Start(**first)
    app = _App(pipe)
    app.listen()
    # Never the environment the app itself was started in: a developer's SEMESTRA_* variables
    # must not reach into the installed app.
    for name in [n for n in os.environ if n.startswith("SEMESTRA_")]:
        del os.environ[name]
    os.environ.update(environment(start))
    data = Path(start.data_dir)
    try:
        data.mkdir(parents=True, exist_ok=True)
        os.chdir(data)  # `.env` is looked for in the current directory
        pipe.say(status="starting")
        with _only_one(data):
            failed = _serve(pipe, app, start)
    except Exception as error:
        traceback.print_exc()
        failed = "in_use" if isinstance(error, _InUse) else _failure(error)
    if failed:
        pipe.say(failed=failed)
    return 1 if failed else 0


def _failure(error: Exception) -> str:
    return "disk_full" if _disk_full(error) else "start_failed"


def _serve(pipe: _Pipe, app: _App, start: Start) -> str | None:
    """Upgrades the data and serves until the app is gone. Returns why it could not."""
    from semestra.core import secrets_file
    from semestra.core.upgrade import DataTooNew, undo, upgrade

    data = Path(start.data_dir)
    db = data / "semestra.db"
    secrets_file.ensure(data / "secrets.env")
    try:
        upgrade(db, data / "before-upgrade", on_step=lambda step: pipe.say(status=step))
        pipe.say(status="starting")
        if _answer(pipe, app, start, db):
            return None
        failed = "start_failed"
    except DataTooNew:
        return "data_too_new"
    except Exception as error:
        traceback.print_exc()
        failed = _failure(error)
    # The app goes back to the version before this one, which cannot read upgraded data.
    if undo(db) and failed == "start_failed":
        failed = "upgrade_failed"
    return failed


def _answer(pipe: _Pipe, app: _App, start: Start, db: Path) -> bool:
    """Serves until the app is gone; false when it never came to answering."""
    # Until it answers: starting makes half a million objects that all stay, and looking through
    # them for garbage again and again took a quarter of the time.
    gc.disable()
    import uvicorn

    from semestra.core.app_channel import AppChannel
    from semestra.core.upgrade import confirm
    from semestra.main import create_app

    channel = AppChannel(key=start.key)
    api = create_app(channel=channel)
    api.state.backups.on_done = lambda ok: pipe.say(backup="done" if ok else "failed")
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))

    class Server(uvicorn.Server):
        outside: _Outside | None = None

        async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
            if self.outside is not None:
                await self.outside.stop()  # before the lifespan ends, which it needs
            await super().shutdown(sockets)

        async def startup(self, sockets: list[socket.socket] | None = None) -> None:
            await super().startup(sockets)
            if self.started:
                # What starting made stays until the end: later collections leave it out.
                gc.freeze()
                gc.enable()
                confirm(db)
                self.outside = _Outside(pipe, api, channel)
                app.serve(api, self, self.outside, asyncio.get_running_loop())
                # The page asks right away where other programs connect.
                await self.outside.settled()
                pipe.say(port=listener.getsockname()[1])

    server = Server(
        uvicorn.Config(
            api,
            proxy_headers=False,
            access_log=False,
            timeout_graceful_shutdown=GRACE_SECONDS,
            # Longer than the app keeps a connection it is not using, so that none is closed
            # just as a request is sent.
            timeout_keep_alive=60,
        )
    )
    server.run(sockets=[listener])
    return server.started
