"""The server process caps glibc's malloc arenas (`core.memory`): threads that allocate after the
app is created share two arenas instead of getting one each, whose free space the process kept."""

import ctypes
import os
import subprocess
import sys
import textwrap

import pytest

from semestra.core.memory import limit_malloc_arenas

glibc = sys.platform.startswith("linux") and hasattr(ctypes.CDLL(None), "gnu_get_libc_version")
pytestmark = pytest.mark.skipif(not glibc, reason="malloc arenas are glibc's")

# Starts 12 threads that each allocate (malloc, not pymalloc) while the others still hold theirs,
# then prints how many arenas malloc has (`<heap nr=…>` in `malloc_info`).
SCRIPT = textwrap.dedent(
    """
    import ctypes, sys, tempfile, threading
    from pathlib import Path

    if sys.argv[1] == "app":
        from semestra.core.config import Settings
        from semestra.main import create_app

        data = Path(tempfile.mkdtemp())
        create_app(Settings(data_dir=data, database_url=f"sqlite:///{data}/x.db"))

    ready, done = threading.Barrier(12), threading.Event()

    def work():
        held = [bytearray(4096) for _ in range(200)]
        ready.wait()
        done.wait()
        del held

    threads = [threading.Thread(target=work) for _ in range(12)]
    for t in threads:
        t.start()
    libc = ctypes.CDLL(None)
    libc.fopen.restype = ctypes.c_void_p
    out = Path(tempfile.mkdtemp()) / "info.xml"
    fp = libc.fopen(str(out).encode(), b"w")
    libc.malloc_info(0, ctypes.c_void_p(fp))
    libc.fclose(ctypes.c_void_p(fp))
    done.set()
    for t in threads:
        t.join()
    print(out.read_text().count("<heap nr="))
    """
)


def arenas(mode: str) -> int:
    env = {k: v for k, v in os.environ.items() if k not in ("MALLOC_ARENA_MAX", "GLIBC_TUNABLES")}
    run = subprocess.run(  # noqa: S603
        [sys.executable, "-c", SCRIPT, mode], capture_output=True, text=True, env=env, check=True
    )
    return int(run.stdout.strip().splitlines()[-1])


def test_threads_share_two_arenas_once_the_app_is_created() -> None:
    assert arenas("plain") > 2  # without the cap each thread gets its own
    assert arenas("app") <= 2


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("MALLOC_ARENA_MAX", "4"),
        ("GLIBC_TUNABLES", "glibc.malloc.tcache_count=0:glibc.malloc.arena_max=4"),
    ],
)
def test_an_arena_limit_the_operator_set_wins(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    monkeypatch.setenv(name, value)
    assert limit_malloc_arenas() is False
