"""The call record (`calls.py`): a status changes only along the transition table, and reading a
conversation writes nothing: what time (an expired card) and a lost turn (an interrupted call)
make of a call is worked out when it is read, and recorded only when the conversation moves on."""

from collections.abc import Generator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from pydantic_ai.messages import ModelResponse, ToolCallPart
from sqlalchemy import event, update
from sqlalchemy.engine import Engine

from semestra.core.context import SyncCtx
from semestra.modules.agent import calls, history, service, tools
from semestra.modules.agent.models import AgentCall
from semestra.modules.agent.runtime import agent_ctx
from semestra.modules.agent.tests.conftest import Agent, FakeModel, call, cards, say
from semestra.testing import Clock, direct_session

STATUSES = ("called", "pending", "executing", "executed", "failed", "rejected")


def test_a_status_moves_only_along_the_table():
    # 2026-12-08 (8d049740): an approved card read as failed while it ran, because a separate
    # flag said "executing". Every move now goes through one table; any other move is a bug.
    allowed = {
        ("called", "pending"), ("called", "executed"), ("called", "failed"),
        ("pending", "executing"), ("pending", "rejected"),
        ("executing", "executed"), ("executing", "failed"),
    }  # fmt: skip
    for a in STATUSES:
        for b in STATUSES:
            if (a, b) in allowed:
                continue
            row: Any = SimpleNamespace(id="x", status=a)
            with pytest.raises(ValueError, match="not allowed"):
                calls.move(None, row, b)  # type: ignore[arg-type]
    assert {(a, b) for a, nexts in calls.NEXT.items() for b in nexts} == allowed


def test_what_a_reader_is_shown():
    now = datetime(2026, 1, 15, tzinfo=UTC)

    def shown(status: str, hours: int = 0, generating: bool = False) -> tuple[str, str | None]:
        row: Any = SimpleNamespace(
            status=status, error_code=None, created_at=now - timedelta(hours=hours)
        )
        return calls.shown_status(row, now, generating)

    assert shown("pending", 23) == ("pending", None)
    assert shown("pending", 24) == ("expired", None)
    # Running while a turn runs; with no turn it was interrupted.
    assert shown("executing", generating=True) == ("executing", None)
    assert shown("called", generating=True) == ("called", None)
    assert shown("executing") == ("failed", calls.INTERRUPTED)
    assert shown("called") == ("failed", calls.INTERRUPTED)
    assert shown("executed") == ("executed", None)


@pytest.fixture
def writes() -> Generator[list[str]]:
    """The statements that change an `agent_*` table, as they run."""
    seen: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        verb = statement.lstrip().split(" ", 1)[0].upper()
        if verb in ("INSERT", "UPDATE", "DELETE") and "agent_" in statement:
            seen.append(statement.split("\n", 1)[0])

    event.listen(Engine, "before_cursor_execute", record)
    yield seen
    event.remove(Engine, "before_cursor_execute", record)


async def _card(agent: Agent, model: FakeModel) -> tuple[str, dict[str, Any]]:
    _, _, lab = await agent.course_with_lab()
    session = (await agent.session())["id"]
    model.then(
        call("grading.assessment.update", {"assessment_id": lab["id"], "score_percentage": 9})
    )
    [card] = cards(await agent.send(session, "9 on lab 3"))
    return session, card


def _status(app: FastAPI, id: str) -> tuple[str, str | None]:
    with direct_session(app) as db:
        row = db.get(AgentCall, id)
        assert row is not None
        return row.status, row.error_code


async def test_reading_a_conversation_writes_nothing(
    app: FastAPI, agent: Agent, model: FakeModel, clock: Clock, writes: list[str]
):
    # The read used to mark a day-old card expired (and the routine run read) as it answered.
    session, card = await _card(agent, model)
    clock.advance(hours=25)
    writes.clear()
    detail = await agent.detail(session)
    assert cards(detail)[0]["status"] == "expired"
    assert writes == []
    assert _status(app, card["id"]) == ("pending", None)


async def test_a_card_cut_off_while_it_ran_shows_as_interrupted_until_the_chat_goes_on(
    app: FastAPI, agent: Agent, model: FakeModel, writes: list[str]
):
    # An approved card whose turn ended (the server stopped) before its outcome was stored.
    session, card = await _card(agent, model)
    with direct_session(app) as db:
        db.execute(update(AgentCall).where(AgentCall.id == card["id"]).values(status="executing"))
        db.commit()
    writes.clear()
    [shown] = cards(await agent.detail(session))
    assert (shown["status"], shown["error_code"]) == ("failed", calls.INTERRUPTED)
    assert writes == []
    assert _status(app, card["id"]) == ("executing", None)

    model.then(say("Let me check."))
    await agent.send(session, "did it save?")
    assert _status(app, card["id"]) == ("failed", calls.INTERRUPTED)
    assert "interrupted" in str(model.results(-1)[0].content)


async def test_a_card_cut_off_while_it_ran_may_have_changed_data(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 review S4: the approved card's write may have run before the server stopped, so
    # regenerating (which drops the answer and its card) is refused, as for any write without
    # an outcome.
    session, card = await _card(agent, model)
    with direct_session(app) as db:
        db.execute(update(AgentCall).where(AgentCall.id == card["id"]).values(status="executing"))
        db.commit()
    detail = await agent.detail(session)
    assert detail["regenerable"] is None
    answer = next(m["id"] for m in detail["messages"] if m["role"] == "assistant")
    out = await agent.stream(
        f"/agent/sessions/{session}/messages/{answer}:regenerate", {}, status=409
    )
    assert out[0][1]["error"]["code"] == "agent.cannot_regenerate"


async def test_a_cut_result_of_an_approved_card_can_be_read_on_later(
    agent: Agent, model: FakeModel, monkeypatch: pytest.MonkeyPatch
):
    # 2.17.0 review O2: the uncut text of a card's result, cut when the run resumed, was only
    # kept for that turn, so a later `read_tool_result` found nothing.
    monkeypatch.setattr(tools, "RESULT_LIMIT", 40)
    _, _, lab = await agent.course_with_lab()
    session = (await agent.session())["id"]
    model.then(
        call(
            "grading.assessment.update",
            {"assessment_id": lab["id"], "score_percentage": 9},
            call_id="c1",
        )
    )
    [card] = cards(await agent.send(session, "9 on lab 3"))
    model.then(say("Saved."))
    await agent.decide(session, card["id"])
    assert "offset 40" in str(model.results(-1)[0].content)

    model.then(call("read_tool_result", {"call_id": "c1", "offset": 40}), say("ok"))
    await agent.send(session, "show me the rest")
    rest = str(model.results(-1)[-1].content)
    assert "common.not_found" not in rest
    assert "[characters 40-" in rest


async def test_a_write_whose_result_never_reached_the_model_is_told_it_ran(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 review O3: the server stopped after an auto-approved write ran and its row said so,
    # but before the result went into the model's history; the next message told the model
    # its result was `null`.
    _, _, lab = await agent.course_with_lab()
    session_id = (await agent.session())["id"]
    me = (await agent.call("GET", "/account/me"))["id"]

    def write(ctx: SyncCtx) -> None:
        session = service.get_session_row(ctx, session_id)
        service.add_message(ctx, session, "user", [{"type": "text", "text": "make it 70"}])
        args = {"assessment_id": lab["id"], "score_percentage": 70}
        response = ModelResponse(parts=[ToolCallPart("grading__assessment__update", args, "c1")])
        answer = service.add_message(
            ctx, session, "assistant", [], model_parts=history.dump(response)
        )
        ctx.db.flush()
        [row] = calls.create(ctx, session.id, answer.id, response)
        ctx.db.flush()
        calls.move(ctx, row, "executed", changed=True, executed_at=ctx.now)

    async with agent_ctx(app.state, me, scope=None) as ctx:
        await ctx.run(write)
        await ctx.commit()
    model.then(say("It is saved."))
    await agent.send(session_id, "did it work?")
    result = model.results(-1)[-1]
    assert result.tool_call_id == "c1"
    assert result.content != "null"
    assert "ran" in str(result.content)
