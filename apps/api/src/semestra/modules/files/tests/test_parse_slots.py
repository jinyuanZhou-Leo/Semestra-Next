"""Child slots shared by parsing, page rendering and local OCR (M07 §3.1)."""

import asyncio
from contextlib import aclosing
from multiprocessing.process import BaseProcess
from threading import Event

import anyio
import pytest

from semestra.core import jobs
from semestra.modules.files.parse import detect, isolated
from semestra.modules.files.tests.conftest import make_png


def _parse(data: bytes):
    return isolated.parse_isolated(
        data, detect(data), max_pages=1, thumbnail_pages=1, time_limit=60, memory_limit=2**31
    )


async def _render(data: bytes) -> None:
    result = await isolated.render_isolated(
        data, pdf=False, pages=1, time_limit=60, memory_limit=2**31
    )
    assert result.images[0]


async def _no_wait() -> None:
    pytest.fail("a free slot should not report a wait")


@pytest.mark.parametrize("operation", ["parse", "render", "ocr"])
async def test_background_children_share_one_slot_and_leave_room_for_uploads(
    operation: str, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(isolated, "MAX_CHILDREN", 2)
    data = make_png()
    notified = asyncio.Event()
    waits: list[str | None] = []

    async def notify() -> None:
        wait = jobs.waiting_now("second")
        waits.append(wait.reason if wait else None)
        notified.set()

    async def second() -> None:
        with jobs._running.set(jobs._Running("second", notify, "background")):
            try:
                if operation == "ocr":
                    async with isolated.ocr_session("unused", data, pdf=False, load_limit=60):
                        pass
                elif operation == "render":
                    await _render(data)
                else:
                    async with aclosing(_parse(data)) as messages:
                        await anext(messages)
            finally:
                notified.set()  # Also wake the test if the child ran instead of queuing.

    async with asyncio.timeout(30), asyncio.TaskGroup() as group:
        async with aclosing(_parse(data)) as first:
            with jobs._running.set(jobs._Running("first", _no_wait, "background")):
                await anext(first)
            queued = group.create_task(second())
            await notified.wait()
            assert waits == ["files.parse_slot"]
            with jobs._running.set(jobs._Running("upload", _no_wait)):
                async with aclosing(_parse(data)) as upload:
                    await anext(upload)
                if operation == "ocr":
                    async with isolated.ocr_session("unused", data, pdf=False, load_limit=60):
                        pass  # The queued task must not reserve the only OCR slot either.
            assert not queued.done()
        await queued
    assert waits == ["files.parse_slot", None]


async def test_local_ocr_refuses_a_nested_background_child_instead_of_waiting_for_itself():
    data = make_png()
    with jobs._running.set(jobs._Running("sync", _no_wait, "background")):
        async with isolated.ocr_session("unused", data, pdf=False, load_limit=60):
            with pytest.raises(RuntimeError):
                await _render(data)
        await _render(data)


@pytest.mark.parametrize("cancel_at", ["waiting", "leaving"])
async def test_cancel_and_cross_task_close_return_all_slots(
    monkeypatch: pytest.MonkeyPatch, cancel_at: str
):
    monkeypatch.setattr(isolated, "MAX_CHILDREN", 1)
    data = make_png()
    notified = asyncio.Event()

    async def notify() -> None:
        if jobs.waiting_now("waiting") is None:
            raise asyncio.CancelledError  # Cancel as the last slot is granted.
        notified.set()

    async def waiting() -> None:
        with jobs._running.set(jobs._Running("waiting", notify, "background")):
            await _render(data)

    async with asyncio.timeout(30), asyncio.TaskGroup() as group:
        async with aclosing(_parse(data)) as upload:
            await anext(upload)
            queued = group.create_task(waiting())
            await notified.wait()
            assert jobs.waiting_now("waiting") == jobs.JobWaiting(reason="files.parse_slot")
            if cancel_at == "waiting":
                queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await queued
        assert jobs.waiting_now("waiting") is None
        with jobs._running.set(jobs._Running("sync", _no_wait, "background")):
            async with aclosing(_parse(data)) as first:
                await anext(first)
                await group.create_task(first.aclose())
            await _render(data)


async def test_cancelled_scope_does_not_enter_a_free_ocr_session():
    with anyio.CancelScope() as scope:
        scope.cancel()
        async with isolated.ocr_session("unused", make_png(), pdf=False, load_limit=60):
            pytest.fail("a cancelled request should not start OCR")


def _stuck_renderer(*args: object) -> None:
    # Must be stopped by the parent, not finish on its own before the assertion.
    Event().wait(60)


async def test_cancel_during_start_reaps_the_child(monkeypatch: pytest.MonkeyPatch):
    loop = asyncio.get_running_loop()
    start = BaseProcess.start
    children: list[BaseProcess] = []

    def cancel_after_spawn(process: BaseProcess) -> None:
        start(process)
        children.append(process)
        # Cancel before the thread reports the successful start to the event loop.
        loop.call_soon_threadsafe(task.cancel)

    monkeypatch.setattr(isolated, "_render_child", _stuck_renderer)
    monkeypatch.setattr(BaseProcess, "start", cancel_after_spawn)
    task = asyncio.create_task(_render(make_png()))
    try:
        with pytest.raises(asyncio.CancelledError):
            await task
        assert children[0].exitcode is not None
    finally:
        for child in children:
            if child.is_alive():
                child.kill()
                child.join(5)
