"""`semestra desktop`: the API as the desktop app runs it (M19 §3-§5).

The app starts this process and talks to it over the pipes it gave it, one JSON object per line:

- stdin, first line: `Start` (the channel's key and where things are). Later lines are commands
  (`{"backup_dir": …}`). The end of stdin means the app is gone or wants it to stop, so a crashed
  app never leaves a server behind.
- stdout: what it is doing (`{"status": "starting" | "preparing" | "backing_up" |
  "upgrading"}`), then either `{"port": …}` once it answers or `{"failed": "data_too_new" |
  "upgrade_failed"}`. Anything a library prints goes to stderr, which the app keeps as the log.

Settings are read from the environment when `semestra.core.config` is first imported, so this
module imports nothing of the application at its top."""

import asyncio
import getpass
import json
import os
import socket
import threading
import traceback
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, TextIO

if TYPE_CHECKING:
    import uvicorn
    from fastapi import FastAPI

ORIGIN = "app://semestra"
# After the end of stdin: how long requests may take to finish, and when to leave regardless.
GRACE_SECONDS = 3
GIVE_UP_SECONDS = 12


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
        "SEMESTRA_LOCAL_OCR": str(start.local_ai).lower(),
        "SEMESTRA_LOCAL_EMBEDDING": str(start.local_ai).lower(),
        "PADDLE_PDX_CACHE_HOME": str(data / "ocr-models"),
    }


def _user_name() -> str:
    try:
        import pwd

        full = pwd.getpwuid(os.getuid()).pw_gecos.split(",")[0].strip()
    except ImportError, KeyError:  # Windows, or a user the system does not list
        full = ""
    try:
        return (full or getpass.getuser())[:60]
    except OSError:
        return "Semestra"


def run() -> int:
    pipe = _Pipe()
    first = pipe.hear()
    if first is None:
        return 0
    start = Start(**first)
    # Never the environment the app itself was started in: a developer's SEMESTRA_* variables
    # must not reach into the installed app.
    for name in [n for n in os.environ if n.startswith("SEMESTRA_")]:
        del os.environ[name]
    os.environ.update(environment(start))
    # `.env` is looked for in the current directory.
    Path(start.data_dir).mkdir(parents=True, exist_ok=True)
    os.chdir(start.data_dir)
    return _serve(pipe, start)


def _serve(pipe: _Pipe, start: Start) -> int:
    from semestra.core import secrets_file
    from semestra.core.upgrade import DataTooNew, restore, upgrade

    data = Path(start.data_dir)
    pipe.say(status="starting")
    secrets_file.ensure(data / "secrets.env")
    db = data / "semestra.db"
    try:
        copy = upgrade(
            db,
            data / "before-upgrade",
            on_step=lambda step: pipe.say(status=step),
        )
    except DataTooNew:
        pipe.say(failed="data_too_new")
        return 1
    except Exception:
        traceback.print_exc()
        pipe.say(failed="upgrade_failed")
        return 1
    pipe.say(status="starting")
    try:
        started = _answer(pipe, start)
    except Exception:
        traceback.print_exc()
        started = False
    if not started and copy is not None:
        # The app goes back to the version before this one, which cannot read upgraded data.
        restore(copy, db)
        pipe.say(failed="upgrade_failed")
    return 0 if started else 1


def _answer(pipe: _Pipe, start: Start) -> bool:
    """Serves until the app is gone; false when it never came to answering."""
    import uvicorn

    from semestra.core.app_channel import AppChannel
    from semestra.main import create_app

    app = create_app(channel=AppChannel(key=start.key, user_name=_user_name()))
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))

    class Server(uvicorn.Server):
        async def startup(self, sockets: list[socket.socket] | None = None) -> None:
            await super().startup(sockets)
            if self.started:
                loop = asyncio.get_running_loop()
                reader = threading.Thread(target=_follow, args=(pipe, app, self, loop), daemon=True)
                reader.start()
                pipe.say(port=listener.getsockname()[1])

    server = Server(
        uvicorn.Config(
            app,
            proxy_headers=False,
            access_log=False,
            timeout_graceful_shutdown=GRACE_SECONDS,
        )
    )
    server.run(sockets=[listener])
    return server.started


def _follow(
    pipe: _Pipe, app: FastAPI, server: uvicorn.Server, loop: asyncio.AbstractEventLoop
) -> None:
    """Carries out the app's commands until it closes the pipe, then stops the server."""
    while (message := pipe.hear()) is not None:
        if "backup_dir" in message:
            loop.call_soon_threadsafe(app.state.backups.move_to, message["backup_dir"])
    give_up = threading.Timer(GIVE_UP_SECONDS, os._exit, args=(1,))
    give_up.daemon = True
    give_up.start()
    server.should_exit = True
