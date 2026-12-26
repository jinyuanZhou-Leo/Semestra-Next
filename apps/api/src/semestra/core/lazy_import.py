"""Importing what the start leaves for later (AI libraries, the MCP SDK) while the server answers
requests (M00 §3.6).

Pydantic AI and the SDKs import themselves in circles. Python lets two threads import at the same
time, and when they enter such a circle at different places one of them fails with a deadlock
error. So every import made after the start goes through `load_modules`: one at a time.
"""

import asyncio
import importlib
import threading

_importing = threading.Lock()
# Imported to the end. `sys.modules` cannot tell: a module is in it as soon as its import begins.
_loaded: set[str] = set()


def _import(names: tuple[str, ...]) -> None:
    with _importing:
        for name in names:
            if name not in _loaded:
                importlib.import_module(name)
                _loaded.add(name)


async def load_modules(*names: str) -> None:
    """Makes sure these modules are imported, in a thread so that the event loop keeps answering
    (an import can take seconds). Afterwards an `import` of them inside a function costs nothing.
    A failed import is tried again by the next call."""
    if not _loaded.issuperset(names):
        await asyncio.to_thread(_import, names)
