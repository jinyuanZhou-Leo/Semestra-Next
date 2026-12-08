"""Sem sends the user a notification (`agent.notification.send`)."""

from collections.abc import Awaitable, Callable, Iterator
from typing import Any

import pytest
import respx
from httpx import Response

from semestra.core.events import drain
from semestra.core.jobs import run_periodic
from semestra.modules.agent.tests.conftest import Agent, FakeModel, call, say
from semestra.modules.notifications.tests.test_notifications import Browser, received
from semestra.testing import Clock

RunJobs = Callable[[], Awaitable[None]]
SEND = "agent.notification.send"
NOTE = {"text": "**Lab 3** is now due Friday at 5 pm."}


@pytest.fixture
def push() -> Iterator[respx.MockRouter]:
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as router:
        router.post(url__startswith="https://fcm.googleapis.com/").mock(Response(201))
        yield router


async def _tick(agent: Agent, run_jobs: RunJobs) -> None:
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    await agent.app.state.agent.drain()
    await drain(agent.app.state)


def _sent(model: FakeModel) -> dict[str, Any]:
    *_, result = [r for r in model.results() if r.tool_name == SEND.replace(".", "__")]
    return result.content  # pyright: ignore[reportReturnType]


async def test_a_routine_run_tells_the_user_what_it_found_at_any_permission(
    agent: Agent, model: FakeModel, run_jobs: RunJobs, push: respx.MockRouter, clock: Clock
):
    browser = Browser()
    await agent.call("POST", "/me/notifications/devices", json=browser.subscription())
    program = await agent.program()
    routine = await agent.call(
        "POST",
        "/agent/routines",
        json={"program_id": program["id"], "title": "Due check", "prompt": "Check what's due",
              "schedule": {"kind": "daily", "time": "08:00"}, "permission": "read"},
    )  # fmt: skip
    model.then(call(SEND, NOTE), say("Lab 3 moved to Friday."))
    clock.advance(hours=1)  # its time comes (08:00 in Toronto)
    await _tick(agent, run_jobs)

    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert (run["status"], run["skipped"]) == ("done", [])  # read only, and still told
    assert "agent.notification.send" in " ".join(str(p) for p in model.prompts(0))
    [message] = received(push, browser)
    assert message["title"] == "Due check"  # the routine's name, not what the run wrote
    assert message["body"] == "Lab 3 is now due Friday at 5 pm."
    assert message["url"] == f"/p/{program['id']}/assistant/{run['session_id']}"

    # Its notifications follow the routines setting, not Sem's.
    await agent.call("PATCH", "/me/settings/notifications", json={"values": {"routines": False}})
    model.then(call(SEND, NOTE), say("Lab 3 moved to Friday."))
    clock.advance(days=1)
    await _tick(agent, run_jobs)
    assert len(received(push, browser)) == 1
    assert "off" in str(_sent(model))


async def test_in_a_conversation_it_sends_without_a_card_and_says_when_it_could_not(
    agent: Agent, model: FakeModel, push: respx.MockRouter
):
    await agent.program()
    session = await agent.session()
    model.then(call(SEND, NOTE), say("I couldn't notify you: no device has notifications on."))
    await agent.send(session["id"], "notify me")
    assert (await agent.detail(session["id"]))["proposals"] == []
    assert "no_device" in str(_sent(model))

    browser = Browser()
    await agent.call("POST", "/me/notifications/devices", json=browser.subscription())
    model.then(call(SEND, NOTE), say("Sent."))
    await agent.send(session["id"], "again")
    await drain(agent.app.state)
    [message] = received(push, browser)
    assert message["title"] == "Sem"
    assert "sending" in str(_sent(model))

    # Its own switch: Sem's approvals keep theirs.
    body = {"values": {"sem_messages": False}}
    await agent.call("PATCH", "/me/settings/notifications", json=body)
    model.then(call(SEND, NOTE), say("They're turned off."))
    await agent.send(session["id"], "and again")
    assert "off" in str(_sent(model))
