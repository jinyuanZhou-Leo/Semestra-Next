"""A course sync against a Canvas (respx) through the real provider: what a round asks of the
platform (M09 §4.1, "一轮的读取"), and the connection's limit on requests in flight (`gate.py`)."""

import asyncio
from collections import Counter
from collections.abc import Awaitable, Callable

import pytest
import respx
from fastapi import FastAPI
from httpx import Request, Response
from sqlalchemy import select

from semestra.modules.lms.models import LmsMaterial
from semestra.modules.lms.providers.gate import START, Gate, allowed
from semestra.modules.lms.tests.conftest import CANVAS, TOKEN, Api, canvas_api
from semestra.testing import direct_session

API = f"{CANVAS}/api/v1"


async def _linked(api: Api) -> tuple[str, str]:
    program = await api.program()
    term = await api.term(program)
    course = await api.course(program, term)
    connection = await api.connection(
        provider="canvas", config={"base_url": CANVAS}, credentials={"access_token": TOKEN}
    )
    await api.bind(program, connection["id"])
    await api.link(course, "101")
    await api.run_jobs()
    return program, course


def _asked(mock: respx.MockRouter) -> Counter[str]:
    return Counter(call.request.url.path for call in mock.calls)


async def test_a_round_asks_for_each_list_and_the_course_once(api: Api, mock: respx.MockRouter):
    canvas_api(mock)
    # Without a syllabus there is nothing for the file processing to read from the course
    # afterwards, so each read of it is the round's.
    mock.get(f"{API}/courses/101").mock(
        return_value=Response(200, json={"id": 101, "name": "Computer Fundamentals",
                                         "course_code": "APS105H1 S",
                                         "apply_assignment_group_weights": True})
    )  # fmt: skip
    program, course = await _linked(api)
    mock.reset()

    await api.sync(program, course)

    asked = _asked(mock)
    for path in (
        "/api/v1/courses/101",
        "/api/v1/courses/101/assignment_groups",
        "/api/v1/courses/101/students/submissions",
        "/api/v1/courses/101/enrollments",
        "/api/v1/announcements",
        "/api/v1/calendar_events",
        "/api/v1/courses/101/modules",
        "/api/v1/courses/101/pages",
        "/api/v1/courses/101/files",
    ):
        assert asked[path] == 1, path


async def test_a_synced_file_is_downloaded_without_reading_it_again(
    api: Api, mock: respx.MockRouter
):
    canvas_api(mock)
    program, course = await _linked(api)
    body = {"scope_type": "course", "scope_id": course, "values": {"store": "local"}}
    await api.call("PATCH", "/me/settings/lms.materials", json=body)
    mock.reset()

    await api.sync(program, course)  # the copy to keep is downloaded

    asked = _asked(mock)
    assert asked["/files/77/download"] >= 1
    assert asked["/api/v1/courses/101/files/77"] == 0


async def test_requests_go_one_at_a_time_while_little_of_the_limit_is_left(
    api: Api, mock: respx.MockRouter
):
    canvas_api(mock)
    program, course = await _linked(api)
    in_flight = most = 0

    def low(answer: Response) -> Callable[[Request], Awaitable[Response]]:
        async def side_effect(request: Request) -> Response:
            nonlocal in_flight, most
            in_flight += 1
            most = max(most, in_flight)
            await asyncio.sleep(0.01)
            in_flight -= 1
            headers = {**answer.headers, "x-rate-limit-remaining": "120.0"}
            return Response(answer.status_code, headers=headers, content=answer.content)

        return side_effect

    # Every answer says little of the limit is left.
    for route in mock.routes:
        if isinstance(route.return_value, Response):
            route.side_effect = low(route.return_value)

    await api.sync(program, course)
    assert most == 1


def test_as_many_in_flight_as_keep_part_of_the_bucket_left():
    # Canvas's buckets (request_throttle.rb): 700 on hosted Canvas, 600 by default.
    assert allowed(700) == 8
    assert allowed(600) == 6
    # Used by other clients of the token: fewer, down to one.
    assert allowed(500) == 4
    assert allowed(370) == 1
    assert allowed(0) == 1
    # A bigger bucket still lets no more than MOST through.
    assert allowed(3000) == 10


async def answer(gate: Gate, remaining: float | None) -> None:
    """A request through `gate` whose answer says `remaining` is left."""
    async with gate.slot() as place:
        await place.left(remaining)


async def test_the_bucket_is_judged_from_what_the_platform_said_never_above_it():
    gate = Gate(start=2)
    await answer(gate, 600)
    assert (gate.bucket, gate.limit) == (600, 6)
    # With others in flight the platform may have held them, or not: an answer that has
    # left it, or one just let in, still counts here. So a lower answer is no news, while
    # it could still be the whole bucket.
    slots = [gate.slot() for _ in range(6)]
    places = [await s.__aenter__() for s in slots]
    await places[0].left(450)
    assert (gate.bucket, gate.limit) == (600, 6)
    # A higher one is: the bucket is at least that.
    await places[0].left(700)
    assert (gate.bucket, gate.limit) == (700, 8)
    # One lower than the others can explain: someone else is using the token.
    await places[0].left(300)
    assert (gate.bucket, gate.limit) == (300 + 5 * 50, 5)
    for s in slots:
        await s.__aexit__(None, None, None)
    await answer(gate, 650)
    assert (gate.bucket, gate.limit) == (650, 7)


@pytest.mark.parametrize("hwm", [700, 600])
async def test_the_first_answers_with_start_in_flight_keep_start(hwm: int):
    # A sync begins with `START` reads at once: the first answer leaves out the others the
    # platform holds, so it says nothing about how wide the gate may be beyond what `START`
    # already assumed.
    gate = Gate()
    slots = [gate.slot() for _ in range(START)]
    places = [await s.__aenter__() for s in slots]
    await places[0].left(hwm - (START - 1) * 50)
    assert gate.limit == START
    for s in slots:
        await s.__aexit__(None, None, None)


@pytest.mark.parametrize("said", [float("nan"), float("inf"), float("-inf"), None])
async def test_an_answer_that_says_no_number_changes_nothing(said: float | None):
    gate = Gate()
    await answer(gate, 650)
    await answer(gate, said)
    assert (gate.bucket, gate.limit) == (650, 7)
    # Nor does it stop the next one from telling.
    await answer(gate, 600)
    assert (gate.bucket, gate.limit) == (600, 6)


async def test_only_a_request_the_platform_holds_tells_what_is_left_and_only_in_its_place():
    gate = Gate()
    async with gate.slot(held=False) as download:  # a file from another host
        await download.left(0)
    assert gate.limit == START
    async with gate.slot() as place:
        pass
    with pytest.raises(RuntimeError):
        await place.left(650)


async def test_the_gate_lets_wide_through_and_narrows_on_a_low_limit():
    gate = Gate(start=3, most=3)
    running = most = 0

    async def one() -> None:
        nonlocal running, most
        async with gate.slot():
            running += 1
            most = max(most, running)
            await asyncio.sleep(0.01)
            running -= 1

    await asyncio.gather(*(one() for _ in range(8)))
    assert most == 3
    await answer(gate, 100)
    most = 0
    await asyncio.gather(*(one() for _ in range(4)))
    assert most == 1
    await answer(gate, 650)
    most = 0
    await asyncio.gather(*(one() for _ in range(8)))
    assert most == 3


async def test_reads_someone_waits_for_go_before_background_ones():
    gate = Gate(start=3, most=3)
    order: list[str] = []
    release = asyncio.Event()

    async def one(name: str, background: bool, left: float | None = None) -> None:
        async with gate.slot(background=background) as place:
            order.append(name)
            await place.left(left)
            await release.wait()

    # While wide, background reads leave one place free.
    background = [asyncio.create_task(one(f"b{i}", True)) for i in range(4)]
    await asyncio.sleep(0)
    assert order == ["b0", "b1"]
    # Its answer says little is left: one at a time from now on.
    user = asyncio.create_task(one("user", False, left=100))
    await asyncio.sleep(0)
    assert order == ["b0", "b1", "user"]

    # A waiting user read goes next, ahead of background ones queued before it.
    second = asyncio.create_task(one("user2", False))
    release.set()
    await asyncio.gather(*background, user, second)
    assert order.index("user2") == 3


async def test_a_locked_file_keeps_no_download_address(
    api: Api, mock: respx.MockRouter, app: FastAPI
):
    canvas_api(mock)
    program, course = await _linked(api)
    await api.sync(program, course)

    async def address() -> str | None:
        with direct_session(app) as db:
            return db.scalar(
                select(LmsMaterial.download_url).where(LmsMaterial.external_id == "77")
            )

    assert await address() == f"{CANVAS}/files/77/download?verifier=v"
    # Locked by the teacher: Canvas lists it without an address.
    mock.get(f"{API}/courses/101/files").mock(
        return_value=Response(200, json=[
            {"id": 77, "display_name": "slides.pdf", "folder_id": 51, "size": 4,
             "locked_for_user": True},
        ])
    )  # fmt: skip
    await api.sync(program, course)
    assert await address() is None
