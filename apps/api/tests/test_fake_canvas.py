"""The fake Canvas in `devtools/` (used by `pnpm dev:demo`) stays something the real Canvas provider
can read: the provider contract passes against it, files download through its redirect, and its
injected faults map to the errors a real Canvas causes. Breaks here mean the fake drifted from the
provider, so local debugging would no longer match production."""

import asyncio
import json
from collections.abc import AsyncIterator, Coroutine, Sequence
from pathlib import Path
from typing import Any

import httpx
import pytest

from devtools.control import Bucket, Control, ControlMiddleware
from devtools.fake_canvas.app import FakeCanvas, error_body
from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.modules.lms.providers import Io
from semestra.modules.lms.providers.canvas import CanvasProvider
from semestra.modules.lms.providers.gate import LOW, START, Gate
from semestra.modules.lms.tests.provider_contract import check_provider

BASE = "http://127.0.0.1:8090"
TOKEN = "7~fake-canvas-token-0000"


@pytest.fixture
def private(settings: Settings) -> Settings:
    return settings.model_copy(update={"allow_private_egress": True})


async def _io(fake: FakeCanvas, settings: Settings) -> AsyncIterator[Io]:
    transport = httpx.ASGITransport(app=fake.app())
    async with httpx.AsyncClient(transport=transport) as client:
        yield Io(client=client, settings=settings)


def _setup(fake: FakeCanvas, settings: Settings):
    p = CanvasProvider()
    return (
        p,
        p.normalize_config({"base_url": BASE}, settings),
        p.normalize_credentials({"access_token": TOKEN}),
    )


@pytest.mark.parametrize(("scenario", "code"), [("default", "ECE201H1"), ("large", "APS360H1")])
async def test_contract(private: Settings, scenario: str, code: str):
    fake = FakeCanvas(BASE, scenario)
    course = str(fake.world.course(code).id)
    async for io in _io(fake, private):
        await check_provider(
            CanvasProvider(), io, private, {"base_url": BASE}, {"access_token": TOKEN}, course
        )
        if scenario == "large":
            p, cfg, creds = _setup(fake, private)
            assert len(await p.course_files(io, cfg, creds, course)) == 12 * (6 * 3 + 7) + 1
            assert len(await p.assignments(io, cfg, creds, course)) == 120


async def test_files_download(private: Settings):
    fake = FakeCanvas(BASE)
    course = str(fake.world.course("ECE201H1").id)
    async for io in _io(fake, private):
        p, cfg, creds = _setup(fake, private)
        files = await p.course_files(io, cfg, creds, course)
        lecture = next(f for f in files if f.folder_path == "Lectures")
        data = b"".join([chunk async for chunk in p.open_file(io, cfg, creds, course, lecture)])
        assert data.startswith(b"%PDF")
        # The folder hidden from students and its file are left out.
        assert not any(f.folder_path == "Instructor only" for f in files)


@pytest.mark.parametrize(
    ("fault", "code"),
    [
        ({"kind": "rate_limit"}, "lms.rate_limited"),
        ({"kind": "rate_limit", "style": "403"}, "lms.rate_limited"),
        ({"kind": "unauthorized"}, "lms.invalid_credentials"),
        ({"kind": "drop"}, "lms.unreachable"),
    ],
)
async def test_faults(private: Settings, fault: dict[str, object], code: str):
    fake = FakeCanvas(BASE)
    fake.control.add(fault)
    async for io in _io(fake, private):
        p, cfg, creds = _setup(fake, private)
        with pytest.raises(AppError) as exc:
            await p.validate(io, cfg, creds)
        assert exc.value.code == code


def test_the_bucket_refuses_a_request_that_would_fill_it_and_gives_its_part_back():
    # As request_throttle.rb: reserve `up_front` first, then refuse if the bucket is full.
    bucket = Bucket(hwm=100, up_front=50, outflow=0)
    assert bucket.enter(TOKEN)
    assert not bucket.enter(TOKEN)  # 50 + 50 fills it
    assert bucket.used[TOKEN] == 50
    assert bucket.refused == 1
    assert bucket.in_flight == 1


@pytest.mark.parametrize(("hwm", "most"), [(700, 8), (600, 6)])
async def test_reads_side_by_side_never_empty_the_bucket(private: Settings, hwm: int, most: int):
    """Canvas's rate limit (`Bucket`, as request_throttle.rb) with a hosted (700) and a
    self-hosted (600) bucket, draining nothing and costing nothing beyond what requests hold while
    in flight: many reads at once through one gate get as many in flight as the bucket allows
    while keeping `LOW` left, and none is refused."""
    held: asyncio.Queue[asyncio.Event] = asyncio.Queue()

    async def canvas(scope, receive, send) -> None:  # every read answers once it is let go
        go = asyncio.Event()
        held.put_nowait(go)
        await go.wait()
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"[]"})

    bucket = Bucket(hwm=hwm, outflow=0, cost=0)
    app = ControlMiddleware(canvas, Control(bucket=bucket), error_body, canvas=True)
    p = CanvasProvider()
    cfg = p.normalize_config({"base_url": BASE}, private)
    creds = p.normalize_credentials({"access_token": TOKEN})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
        io = Io(client=client, settings=private, gate=Gate())

        async def let_go(reads: Sequence[Coroutine[Any, Any, object]]) -> None:
            tasks = [asyncio.create_task(r) for r in reads]
            while not all(t.done() for t in tasks):
                for _ in range(100):  # every read that may start has started
                    await asyncio.sleep(0)
                for _ in range(2):  # two answers on their way at once
                    if not held.empty():
                        held.get_nowait().set()

        # As a sync starts: many reads at once, so every answer leaves out others the platform
        # holds. The gate keeps the width it started with.
        await let_go([p.course_files(io, cfg, creds, str(c)) for c in range(40)])
        assert bucket.most_in_flight == START
        # The last answers, with few others left, told how big the bucket is.
        await let_go([p.course_files(io, cfg, creds, str(c)) for c in range(40)])

    assert bucket.refused == 0
    assert bucket.most_in_flight == most
    assert bucket.lowest is not None
    assert bucket.lowest >= LOW


RECORDED = Path(__file__).parents[1] / "src/semestra/modules/lms/tests/fixtures/canvas"
# Areas a recording shows closed by leaving them out of the menu.
GATED = ("files", "pages", "assignments", "quizzes")
# Recorded requests the provider makes another way: the fake serves the provider's.
READS = {"area-assignments": "/api/v1/courses/{course}/assignment_groups"}
# Recorded requests the provider never makes, so the fake does not serve them.
UNREAD = {"missing-module", "missing-quiz"}


@pytest.mark.parametrize("recording", ["course-a", "course-b"])
async def test_answers_like_the_recorded_canvas(recording: str):
    """For a course with the same areas closed, the fake answers each recorded request with the
    status the real Canvas did (M09 table 2), so the fake cannot drift from the recordings."""
    cases = {
        p.stem: json.loads(p.read_text()) for p in sorted((RECORDED / recording).glob("*.json"))
    }
    fake = FakeCanvas(BASE)
    course = fake.world.course("ECE201H1")
    tabs = {t["id"] for t in cases["area-navigation"]["body"]}
    for area in GATED:
        op = "show_area" if area in tabs else "hide_area"
        fake.change({"op": op, "course": course.code, "area": area})
    file = next(f for f in course.files if not f["locked_for_user"])
    items = {
        "file": str(file["id"]),
        "page": course.pages[0]["url"],
        "assignment": str(course.assignments[0]["id"]),
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=fake.app()), base_url=BASE
    ) as client:
        for name, case in cases.items():
            if name in UNREAD:
                continue
            request = case["request"]
            if request["path"] == "[the file's url]":
                path = file["url"]
            else:
                kind = name.removeprefix("missing-").split("-")[0]
                path = (READS.get(name) or request["path"]).replace("{course}", str(course.id))
                path = path.replace("{item}", items.get(kind, ""))
            params = {
                k: [x.replace("{course}", str(course.id)) for x in v] if isinstance(v, list) else v
                for k, v in request["params"].items()
            }
            token = "" if name == "bad-token" else TOKEN
            answer = await client.get(
                path, params=params, headers={"Authorization": f"Bearer {token}"}
            )
            assert answer.status_code == case["status"], name
            assert ("www-authenticate" in answer.headers) == (
                "www-authenticate" in case["headers"]
            ), name
