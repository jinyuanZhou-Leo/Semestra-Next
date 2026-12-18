"""The call record (`calls.py`): a status changes only along the transition table, and reading a
conversation writes nothing: what time (an expired card) and a lost turn (an interrupted call)
make of a call is worked out when it is read, and recorded only when the conversation moves on."""

import json
from collections.abc import Generator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import delete, event, inspect, select, update
from sqlalchemy.engine import Engine

from semestra.modules.agent import calls, decisions, tools
from semestra.modules.agent.models import AgentCall, AgentMessage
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
    # The conversation's rows, read every turn, leave the uncut text in the database until
    # `read_tool_result` asks for it: a long chat of large reads held megabytes per turn
    # (perf review 2026-12-15, 5b).
    with direct_session(agent.app) as db:
        rows = db.scalars(select(AgentCall).where(AgentCall.session_id == session)).all()
        assert rows
        assert all("full" in inspect(r).unloaded for r in rows)


async def _auto_write(agent: Agent, model: FakeModel, score: int) -> tuple[str, str]:
    """An auto-approved write run as usual: the session and the course."""
    _, course, lab = await agent.course_with_lab()
    await agent.call(
        "PATCH", "/agent/preferences", json={"auto_approve": ["grading.assessment.update"]}
    )
    session = (await agent.session())["id"]
    args = {"assessment_id": lab["id"], "score_percentage": score}
    model.then(call("grading.assessment.update", args, call_id="c1"), say("Saved."))
    await agent.send(session, f"{score} on lab 3")
    return session, course["id"]


def _forget_after_the_call(app: FastAPI, session: str, **row: Any) -> None:
    """What the server stopping right after the write leaves: the call's response is stored but
    nothing after it (its result, the answer); `row` is what its call row says by then."""
    with direct_session(app) as db:
        stored = db.scalars(
            select(AgentMessage)
            .where(AgentMessage.session_id == session)
            .order_by(AgentMessage.created_at, AgentMessage.id)
        ).all()
        assert [m.role for m in stored] == ["user", "assistant", "tool", "assistant"]
        db.execute(delete(AgentMessage).where(AgentMessage.id.in_([m.id for m in stored[2:]])))
        if row:
            db.execute(update(AgentCall).where(AgentCall.session_id == session).values(**row))
        db.commit()


async def test_a_write_whose_result_never_reached_the_model_is_told_it_ran(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 review O3: the server stopped after an auto-approved write ran and its row said so,
    # but before the result went into the model's history; the next message told the model
    # its result was `null`.
    session, _ = await _auto_write(agent, model, 70)
    _forget_after_the_call(app, session)
    model.then(say("It is saved."))
    await agent.send(session, "did it work?")
    result = model.results(-1)[-1]
    assert result.tool_call_id == "c1"
    assert result.content != "null"
    assert str(result.content) == tools.serialize({"note": calls.LOST})


async def test_a_write_cut_off_while_it_ran_tells_the_model_it_may_have_run(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 batch review 711-1: a write with no outcome (the server stopped while it ran) was
    # told to the model as a bare `agent.interrupted` error, so an auto-approved write looked
    # failed and the model did it again; the user is told to check first, and so is the model.
    session, course = await _auto_write(agent, model, 70)
    _forget_after_the_call(app, session, status="called", changed=False, executed_at=None)
    items = (await agent.call("GET", f"/courses/{course}/assessments"))["items"]
    assert items[0]["score_percentage"] == 70  # it did run

    model.then(say("Let me check."))
    await agent.send(session, "did it work?")
    [result] = model.results(-1)
    error = json.loads(str(result.content))["error"]
    assert error["code"] == calls.INTERRUPTED
    assert "may have run" in error["hint"]


def test_what_may_have_changed_data():
    # 2.17.0 batch review 711-4: one rule for cards and calls that ran at once. A write changed
    # data when it went through, and may have when it has no outcome (still open, or recorded
    # as interrupted); a failed one was rolled back, so its answer can be regenerated.
    def touched(
        capability: str,
        status: str,
        *,
        changed: bool = False,
        error_code: str | None = None,
        card: bool = False,
    ) -> bool:
        row: Any = SimpleNamespace(
            capability=capability,
            status=status,
            changed=changed,
            error_code=error_code,
            card=card,
        )
        return calls.touched_data(row)

    write, read = "grading.assessment.update", "grading.assessment.find"
    for card in (False, True):
        for status in STATUSES:
            unknown = status in ("called", "executing")
            assert touched(write, status, card=card) is unknown, (status, card)
            assert touched(read, status, card=card) is False
            assert touched(tools.ASK_USER, status, card=card) is False
        assert touched(write, "executed", changed=True, card=card)
        assert touched(write, "failed", error_code=calls.INTERRUPTED, card=card)
        assert not touched(write, "failed", error_code="common.not_found", card=card)
        assert not touched(read, "failed", error_code=calls.INTERRUPTED, card=card)
    # A change stays one when its capability was renamed or removed since.
    assert touched("gone.capability", "executed", changed=True)
    assert not touched("gone.capability", "called")


async def test_editing_after_a_write_cut_off_while_it_ran_notes_it_may_have_run(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 batch review 711 (optional): the note on an edited message listed only the writes
    # that went through; one without an outcome may have run as well.
    session, _ = await _auto_write(agent, model, 70)
    _forget_after_the_call(app, session, status="called", changed=False, executed_at=None)
    first = (await agent.detail(session))["messages"][0]

    model.then(say("OK."))
    await agent.stream(f"/agent/sessions/{session}/messages/{first['id']}:edit", {"text": "80"})
    [user] = model.prompts(-1)
    note = next(t for t in user if isinstance(t, str) and "Done, or possibly done" in t)
    assert "grading.assessment.update" in note
    assert "may have run" in note


async def _moved_past(agent: Agent, model: FakeModel) -> tuple[str, dict[str, Any]]:
    """A card the user moved past: the model got the placeholder for it."""
    session, card = await _card(agent, model)
    model.then(say("Still waiting for you."))
    await agent.send(session, "something else")
    assert "Waiting for the user's decision" in str(model.results(-1)[0].content)
    return session, card


def _late_notes(model: FakeModel) -> list[str]:
    return [t for t in map(str, model.prompts(-1)) if "Update on the earlier" in t]


async def test_a_late_card_cut_off_while_it_ran_still_reaches_the_model(
    app: FastAPI, agent: Agent, model: FakeModel
):
    # 2.17.0 round 3 review 711-1: approved after the conversation moved on, then the server
    # stopped while it ran; the history had answered its call with the placeholder, so the next
    # message closed nothing and the model kept "waiting for the user's decision" for good.
    session, card = await _moved_past(agent, model)
    with direct_session(app) as db:
        db.execute(update(AgentCall).where(AgentCall.id == card["id"]).values(status="executing"))
        db.commit()

    model.then(say("Let me check."))
    await agent.send(session, "did it save?")
    [note] = _late_notes(model)
    assert calls.INTERRUPTED in note
    assert "may have run" in note
    assert _status(app, card["id"]) == ("failed", calls.INTERRUPTED)
    model.then(say("ok"))
    await agent.send(session, "and now?")
    assert len(_late_notes(model)) == 1  # told once


async def test_a_late_decision_reaches_the_model_even_if_the_turn_stops_after_it_ran(
    app: FastAPI, agent: Agent, model: FakeModel, monkeypatch: pytest.MonkeyPatch
):
    # 2.17.0 round 3 review 711-1: the outcome was stored, but the note telling the model was
    # written only by the step after it, which the server stopping skipped.
    session, card = await _moved_past(agent, model)

    def stopped(*_: Any) -> Any:
        raise RuntimeError("the server stopped")

    with monkeypatch.context() as patched:
        patched.setattr(decisions, "_results", stopped)
        await agent.decide(session, card["id"])  # the turn ends there
    assert _status(app, card["id"]) == ("executed", None)

    model.then(say("Saved."))
    await agent.send(session, "did it save?")
    [note] = _late_notes(model)
    assert "Result:" in note
