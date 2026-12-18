"""Native memory of the server process.

glibc gives each thread that allocates its own malloc arena (up to 8 per core). The server runs
database code in up to `DB_THREADS` threads, whose connections allocate and free SQLite page
caches (`core.db`), so memory freed in one arena is not reused by the others and is rarely given
back: under steady load the process kept growing by the arenas' free space while what it used
stayed flat (2026-12-18, 40 minutes of simulated use: 400 → 465 MB with malloc using ~80 MB the
whole time; with two arenas it stayed at 385 MB). Two arenas are enough for one event loop and
threads that mostly wait for SQLite.
"""

import ctypes
import os
import sys

ARENA_MAX = 2
_M_ARENA_MAX = -8  # mallopt parameter, glibc's malloc.h


def limit_malloc_arenas(arenas: int = ARENA_MAX) -> bool:
    """Caps glibc's malloc arenas, for the threads that allocate after this call. Does nothing
    elsewhere (macOS, musl) or when the operator set it (`MALLOC_ARENA_MAX`, or
    `glibc.malloc.arena_max` in `GLIBC_TUNABLES`): their choice wins. Returns whether the cap
    was set."""
    if not sys.platform.startswith("linux") or _set_by_operator():
        return False
    libc = ctypes.CDLL(None)
    if not hasattr(libc, "gnu_get_libc_version") or not hasattr(libc, "mallopt"):
        return False
    return libc.mallopt(_M_ARENA_MAX, arenas) == 1


def _set_by_operator() -> bool:
    tunables = os.environ.get("GLIBC_TUNABLES", "")
    return "MALLOC_ARENA_MAX" in os.environ or "glibc.malloc.arena_max=" in tunables
