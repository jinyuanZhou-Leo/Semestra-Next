"""Runs the command it is given until its standard input ends, then ends it.

The API holds the other side of that pipe. However the API ends, killed and crashed included,
the system closes the pipe; a server started by the API directly would live on. Run as a file
with nothing but the standard library, so it starts at once and takes little memory."""

import os
import signal
import subprocess
import sys
import threading


def main() -> None:
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # Ctrl+C in a terminal: the API ends us
    hidden = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    server = subprocess.Popen(  # noqa: S603
        sys.argv[1:], stdin=subprocess.DEVNULL, creationflags=hidden
    )

    def follow() -> None:
        os._exit(server.wait() & 0xFF)

    threading.Thread(target=follow, daemon=True).start()
    while os.read(0, 1024):
        pass
    server.kill()
    server.wait()


if __name__ == "__main__":
    main()
