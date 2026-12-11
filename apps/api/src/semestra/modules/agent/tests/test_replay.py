"""Recorded model turns replayed against the real loop (traces/*.json): the model's side is
what a real model sent, so these check the runtime (storage, approvals, resuming), not the
model. A replay stops where the run would have gone differently from the recording."""

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from semestra.core.config import Settings
from semestra.modules.agent import loop, session_check, store
from semestra.modules.agent.tests.conftest import (
    Agent,
    FakeModel,
    Reply,
    call,
    cards,
    events_named,
    finished,
    say,
)
from semestra.modules.imports.tests.test_imports_rules import ics, vevent

TRACES = Path(__file__).parent / "traces"

CALENDAR = ics(
    vevent(
        uid=":f1",
        summary=":MAT291H1 LEC0104",
        dtstart=";TZID=America/Toronto:20260908T090000",
        dtend=";TZID=America/Toronto:20260908T100000",
        rrule=":FREQ=WEEKLY;UNTIL=20261208T235959Z;BYDAY=TU",
        exdate=";TZID=America/Toronto:20261027T090000",
    ),
    vevent(
        uid=":w1",
        summary=":ECE212H1 LEC0104",
        dtstart=";TZID=America/Toronto:20270112T130000",
        dtend=";TZID=America/Toronto:20270112T140000",
        rrule=":FREQ=WEEKLY;UNTIL=20270413T235959Z;BYDAY=TU",
        exdate=";TZID=America/Toronto:20270216T130000",
    ),
)


def _fill(value: Any, ids: dict[str, str]) -> Any:
    if isinstance(value, str):
        for key, id_ in ids.items():
            value = value.replace(f"{{{key}}}", id_)
        return value
    if isinstance(value, list):
        return [_fill(v, ids) for v in value]  # pyright: ignore[reportUnknownVariableType]
    if isinstance(value, dict):
        return {k: _fill(v, ids) for k, v in value.items()}  # pyright: ignore[reportUnknownVariableType]
    return value


def _replies(trace: dict[str, Any], ids: dict[str, str]) -> list[Reply]:
    return [
        Reply(calls=[(c["name"], _fill(c["args"], ids), c["id"]) for c in step])
        for step in trace["steps"]
    ]


async def _run_ics_two_terms(agent: Agent, model: FakeModel) -> tuple[dict[str, Any], list[Any]]:
    """Sends the recorded message, approves both term cards; returns the program and results."""
    trace = json.loads((TRACES / "ics_two_terms.json").read_text())
    program = await agent.program()
    session = await agent.session({"program_id": program["id"]})
    att = await agent.call(
        "POST",
        "/agent/attachments",
        data={"session_id": session["id"]},
        files={"file": ("coursesCalendar.ics", CALENDAR, "text/calendar")},
    )
    model.then(*_replies(trace, {"program_id": program["id"], "attachment_id": att["id"]}))

    events = await agent.send(session["id"], trace["message"], attachment_ids=[att["id"]])
    made = cards(events)
    assert [c["capability"] for c in made] == ["academics.term.create"] * 2

    model.then(say("Both terms are there."))
    events = [e for card in made for e in await agent.decide(session["id"], card["id"])]
    assert events_named(events, "error") == []  # a broken history fails the run here
    results = {r["call_id"]: r for r in finished(events)}
    return program, [results[c["call_id"]] for c in made]


def _db(settings: Settings) -> Path:
    return Path(settings.database_url.split(":///", 1)[1])


@pytest.mark.parametrize("stored_reveals", [True, False])
async def test_ics_two_terms_approved_writes_reach_the_model(
    agent: Agent,
    model: FakeModel,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    stored_reveals: bool,
):
    """2026-10-20: both terms were created on approval, but the resumed run told the model
    the tool was "not available yet" (the skill's reveal was not stored), so it made them
    again. `stored_reveals=False` is a history stored before reveals were kept: the cards
    being resumed still reach the model."""
    if not stored_reveals:
        monkeypatch.setattr(store, "reveals", lambda message, results: [])
        model.may_lose_tools = {"*"}
    program, created = await _run_ics_two_terms(agent, model)

    assert all(r["status"] == "executed" for r in created), created
    assert "not available yet" not in model.last_text()
    sent = [str(p.content) for p in model.results(-1)]
    assert sum('"name":"2026Fall"' in s or '"name":"2027Winter"' in s for s in sent) == 2
    terms = await agent.call("GET", f"/programs/{program['id']}/terms")
    assert sorted(t["name"] for t in terms["items"]) == ["2026Fall", "2027Winter"]

    kinds = {f.kind for f in session_check.check(_db(settings)).findings}
    assert kinds == (set() if stored_reveals else {"reveal_not_stored"})


async def test_the_session_check_finds_the_recorded_failure(
    agent: Agent, model: FakeModel, settings: Settings, monkeypatch: pytest.MonkeyPatch
):
    """With neither fix the run fails as it did on 2026-10-20, and `semestra check-sessions`
    says so."""
    monkeypatch.setattr(store, "reveals", lambda message, results: [])
    monkeypatch.setattr(loop, "_keep_callable", lambda messages, calls: None)
    model.may_lose_tools = {"*"}
    await _run_ics_two_terms(agent, model)

    report = session_check.check(_db(settings))
    kinds = [f.kind for f in report.findings]
    assert kinds.count("executed_but_model_saw_error") == 2, kinds
    assert "tool_refused" in kinds
    assert "No problems" not in session_check.render(report)


async def test_the_session_check_pairs_a_reused_call_id_with_its_own_answer(
    agent: Agent, model: FakeModel, settings: Settings
):
    """Ids repeat across answers: a card that ran under `call_0` is not reported because a later
    answer's `call_0` (a read that failed) told the model an error."""
    _, _, lab = await agent.course_with_lab()
    session = (await agent.session())["id"]
    update = {"assessment_id": lab["id"], "score_percentage": 9}
    model.then(call("grading.assessment.update", update, call_id="call_0"))
    [card] = cards(await agent.send(session, "9 on lab 3"))
    model.then(say("Recorded."))
    await agent.decide(session, card["id"])
    missing = "01a265ff-0000-7000-8000-000000000000"
    model.then(call("tasks.item.get", {"task_id": missing}, call_id="call_0"), say("Not there."))
    [failed] = finished(await agent.send(session, "and my task?"))
    assert failed["status"] == "failed"

    kinds = [f.kind for f in session_check.check(_db(settings)).findings]
    assert "executed_but_model_saw_error" not in kinds, kinds


def test_the_session_check_says_when_a_database_is_too_old(tmp_path: Path):
    db = tmp_path / "old.db"
    with sqlite3.connect(db) as con:
        con.execute("CREATE TABLE agent_sessions (id TEXT)")
    with pytest.raises(session_check.TooOld, match="0116"):
        session_check.check(db)
