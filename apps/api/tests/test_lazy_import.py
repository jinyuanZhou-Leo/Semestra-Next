"""Imports made while the server runs (`core/lazy_import.py`), with modules made for the test."""

import asyncio
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import pytest

from semestra.core.lazy_import import load_modules


@pytest.fixture
def probe(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SimpleNamespace]:
    """Modules `lazy_probe_*` written by the test; they reach its events through `lazy_probe`."""
    made = SimpleNamespace(
        started=threading.Event(), release=threading.Event(), second=threading.Event()
    )
    monkeypatch.setitem(sys.modules, "lazy_probe", made)  # pyright: ignore[reportArgumentType]
    monkeypatch.syspath_prepend(tmp_path)
    monkeypatch.setattr("semestra.core.lazy_import._loaded", set[str]())
    made.module = lambda name, code: (tmp_path / f"{name}.py").write_text(code)
    yield made
    made.release.set()
    for name in [n for n in sys.modules if n.startswith("lazy_probe_")]:
        del sys.modules[name]


async def test_a_second_call_waits_until_the_import_has_finished(probe: SimpleNamespace) -> None:
    probe.module(
        "lazy_probe_slow",
        "import lazy_probe\nlazy_probe.started.set()\nlazy_probe.release.wait(10)\nready = True\n",
    )
    first = asyncio.create_task(load_modules("lazy_probe_slow"))
    assert await asyncio.to_thread(probe.started.wait, 10)
    assert "lazy_probe_slow" in sys.modules  # Python lists it already, half imported

    second = asyncio.create_task(load_modules("lazy_probe_slow"))
    await asyncio.sleep(0)
    assert not second.done()

    probe.release.set()
    await asyncio.gather(first, second)
    assert sys.modules["lazy_probe_slow"].ready


async def test_a_circle_entered_at_two_places_is_imported_by_one_after_the_other(
    probe: SimpleNamespace,
) -> None:
    # As Pydantic AI's modules do. Imported at the same time, each would wait for the other and
    # Python would fail one of them: `a` holds on until `b` has begun, which must not happen.
    probe.module(
        "lazy_probe_a",
        "import lazy_probe\nlazy_probe.started.set()\n"
        "lazy_probe.together = lazy_probe.second.wait(0.2)\nimport lazy_probe_b\n",
    )
    probe.module(
        "lazy_probe_b", "import lazy_probe\nlazy_probe.second.set()\nimport lazy_probe_a\n"
    )
    first = asyncio.create_task(load_modules("lazy_probe_a"))
    assert await asyncio.to_thread(probe.started.wait, 10)
    await asyncio.gather(first, load_modules("lazy_probe_b"))
    assert probe.together is False


async def test_a_failed_import_is_tried_again(probe: SimpleNamespace) -> None:
    probe.fails = True
    probe.module(
        "lazy_probe_failing",
        "import lazy_probe\nif lazy_probe.fails:\n    raise RuntimeError('no')\n",
    )
    with pytest.raises(RuntimeError):
        await load_modules("lazy_probe_failing")
    probe.fails = False
    await load_modules("lazy_probe_failing")
    assert "lazy_probe_failing" in sys.modules
