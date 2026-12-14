"""Routines (M12 自动任务): a prompt Sem runs on its own at set times."""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import update

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.jobs import run_periodic
from semestra.modules.agent.models import AgentRoutineRun
from semestra.modules.agent.routines import scheduling
from semestra.modules.agent.routines.rules import EventTrigger, Schedule, allows, next_run
from semestra.modules.agent.tests.conftest import Agent, FakeModel, call, cards, raw, say
from semestra.testing import Clock, direct_session

RunJobs = Callable[[], Awaitable[None]]
TORONTO = ZoneInfo("America/Toronto")
DAILY_8 = {"kind": "daily", "time": "08:00"}


def at(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


# --- when it runs ---------------------------------------------------------------------------


def test_a_monthly_day_past_the_months_end_is_its_last_day():
    schedule = Schedule(kind="monthly", time="09:00", day=31)
    runs, after = [], at("2027-01-31T15:00:00")
    for _ in range(3):
        after = next_run(schedule, TORONTO, after)
        assert after is not None
        runs.append(after.astimezone(TORONTO).date())
    assert runs == [date(2027, 2, 28), date(2027, 3, 31), date(2027, 4, 30)]


def test_times_the_clocks_skip_or_repeat_run_once():
    # 2027-03-14 02:30 does not exist in Toronto: it runs an hour later, at 03:30.
    skipped = next_run(Schedule(kind="daily", time="02:30"), TORONTO, at("2027-03-14T05:00:00"))
    assert skipped == at("2027-03-14T07:30:00")
    # 2027-11-07 01:30 happens twice: the first one.
    repeated = next_run(Schedule(kind="daily", time="01:30"), TORONTO, at("2027-11-07T04:00:00"))
    assert repeated == at("2027-11-07T05:30:00")


def test_weekly_runs_on_the_chosen_days_and_once_only_before_its_time():
    weekly = Schedule(kind="weekly", time="18:00", weekdays=["fr", "mo"])
    assert weekly.weekdays == ["mo", "fr"]
    # Thursday 2026-01-15 07:00 in Toronto: next is Friday.
    assert next_run(weekly, TORONTO, at("2026-01-15T12:00:00")) == at("2026-01-16T23:00:00")
    once = Schedule(kind="once", time="09:00", date=date(2026, 1, 15))
    assert next_run(once, TORONTO, at("2026-01-15T12:00:00")) == at("2026-01-15T14:00:00")
    assert next_run(once, TORONTO, at("2026-01-15T15:00:00")) is None


def test_due_soon_can_watch_only_the_to_dos_of_no_course():
    inbox = EventTrigger(kind="due_soon", lead="1d", course_ids=[], inbox=True)
    assert inbox.wants(None)
    assert not inbox.wants("c1")
    with pytest.raises(ValidationError):
        EventTrigger(kind="announcement", course_ids=[], inbox=True)


# --- running --------------------------------------------------------------------------------


async def _routine(agent: Agent, **body: Any) -> dict[str, Any]:
    program = await agent.program()
    return await agent.call(
        "POST",
        "/agent/routines",
        json={"program_id": program["id"], "title": "Morning plan", "prompt": "Plan my day",
              "schedule": DAILY_8, **body},
    )  # fmt: skip


async def _tick(agent: Agent, run_jobs: RunJobs) -> None:
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    await agent.app.state.agent.drain()


async def test_a_routine_runs_at_its_time_in_a_new_conversation_and_remembers_the_last(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    # 07:00 in Toronto now: today at 08:00.
    assert routine["next_run_at"] == "2026-01-15T13:00:00Z"

    await _tick(agent, run_jobs)  # not yet
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"] == []

    model.then(say("Three classes today; the lab report is due at 5."))
    clock.advance(hours=1)
    await _tick(agent, run_jobs)
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["status"] == "done", run["reason"]
    assert run["unread"] is True
    assert run["summary"] == "Three classes today; the lab report is due at 5."
    prompt = " ".join(str(p) for p in model.prompts()[0])
    assert "routine" in prompt
    assert "Plan my day" in prompt
    assert "previous run" not in prompt

    # Its conversation is the routine's, not among the user's own chats.
    chat = await agent.session()
    listed = (await agent.call("GET", "/agent/sessions"))["items"]
    assert [s["id"] for s in listed] == [chat["id"]]
    session = (await agent.detail(run["session_id"]))["session"]
    assert session["title"] == "Morning plan"
    assert session["routine"]["unread"] is True
    after = await agent.call("GET", f"/agent/routines/{routine['id']}")
    assert after["next_run_at"] == "2026-01-16T13:00:00Z"
    assert after["unread"] == 1

    await agent.detail(run["session_id"])  # reading it does not mark it: the chat says so
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}"))["unread"] == 1
    seen = await agent.call("POST", f"/agent/sessions/{run['session_id']}:seen")
    assert seen == {"seen": True}
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}"))["unread"] == 0
    again = await agent.call("POST", f"/agent/sessions/{run['session_id']}:seen")
    assert again == {"seen": False}

    model.then(say("Nothing new since yesterday."))
    clock.advance(days=1)
    await _tick(agent, run_jobs)
    prompt = " ".join(str(p) for p in model.prompts()[0])
    assert "previous run" in prompt
    assert "the lab report is due at 5" in prompt


async def test_run_now_is_the_users_own_and_keeps_the_schedule(
    agent: Agent, model: FakeModel, run_jobs: RunJobs
):
    routine = await _routine(agent)
    model.then(say("Done."))
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["manual"] is True
    assert run["status"] == "done"
    again = await agent.call("GET", f"/agent/routines/{routine['id']}")
    assert again["next_run_at"] == routine["next_run_at"]


async def _run_now(
    agent: Agent, model: FakeModel, run_jobs: RunJobs, routine: dict[str, Any], *answer: Any
) -> None:
    model.then(*answer)
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()


async def test_a_quiet_run_is_not_archived(agent: Agent, model: FakeModel, run_jobs: RunJobs):
    # Archived means the user archived it: a run with nothing new is only quiet in its record.
    routine = await _routine(agent)
    await _run_now(
        agent, model, run_jobs, routine, call("agent.routine.quiet"), say("Nothing new.")
    )
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["status"] == "quiet"
    session = (await agent.detail(run["session_id"]))["session"]
    assert session["archived_at"] is None
    assert (await agent.call("GET", "/agent/sessions?archived=true"))["items"] == []


async def test_deleting_a_routine_archives_all_its_runs_conversations_with_their_day(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    await _run_now(agent, model, run_jobs, routine, say("First."))
    clock.advance(days=1)
    await _run_now(
        agent, model, run_jobs, routine, call("agent.routine.quiet"), say("Nothing new.")
    )
    runs = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    ran = {r["session_id"] for r in runs}
    assert len(ran) == 2
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}"))["conversations"] == 2

    # Deleted through Sem: its card says how many conversations move to Archived.
    session = await agent.session()
    model.then(
        call("search_tools", {"queries": ["agent routine delete"]}),
        call("agent.routine.delete", {"id": routine["id"]}),
        say("Deleted."),
    )
    await agent.send(session["id"], "delete my morning plan")
    [proposal] = cards(await agent.detail(session["id"]))
    assert {"field": "archived_conversations", "after": 2} in raw(proposal["preview"]["changes"])
    assert (await agent.call("GET", "/agent/sessions?archived=true"))["items"] == []
    await agent.decide(session["id"], proposal["id"])
    assert (await agent.call("GET", "/agent/routines"))["items"] == []

    # Kept, but archived, the quiet one too: as many as the card said, each named with its day.
    listed = (await agent.call("GET", "/agent/sessions"))["items"]
    assert [s["id"] for s in listed] == [session["id"]]
    archived = (await agent.call("GET", "/agent/sessions?archived=true"))["items"]
    assert {s["id"] for s in archived} == ran
    assert sorted(s["title"] for s in archived) == [
        "Morning plan · Jan 15, 2026",
        "Morning plan · Jan 16, 2026",
    ]


async def test_deleting_a_routine_unpins_its_conversations_and_renames_only_those_it_moves(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    await _run_now(agent, model, run_jobs, routine, say("First."))
    clock.advance(days=1)
    await _run_now(agent, model, run_jobs, routine, say("Second."))
    runs = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    pinned_id, archived_id = (r["session_id"] for r in runs)
    # One pinned run conversation; one the user archived already (they named it themselves).
    await agent.call("PATCH", f"/agent/sessions/{pinned_id}", json={"pinned": True})
    await agent.call(
        "PATCH", f"/agent/sessions/{archived_id}", json={"title": "Mine", "archived": True}
    )

    await agent.call("DELETE", f"/agent/routines/{routine['id']}")

    archived = {
        s["id"]: s for s in (await agent.call("GET", "/agent/sessions?archived=true"))["items"]
    }
    assert set(archived) == {pinned_id, archived_id}
    assert archived[pinned_id]["pinned"] is False
    assert archived[archived_id]["title"] == "Mine"
    assert archived[pinned_id]["title"].startswith("Morning plan · ")


async def test_runs_past_their_90_days_archive_their_conversations_with_their_day(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    await agent.call("PATCH", "/me/preferences", json={"locale": "zh-CN"})
    routine = await _routine(agent)
    await _run_now(agent, model, run_jobs, routine, say("Done."))
    clock.advance(minutes=1)
    await _run_now(
        agent, model, run_jobs, routine, call("agent.routine.quiet"), say("Nothing new.")
    )
    runs = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]

    with direct_session(
        agent.app
    ) as db:  # 91 days old; the sign-in would expire if the clock moved
        db.execute(
            update(AgentRoutineRun)
            .where(AgentRoutineRun.routine_id == routine["id"])
            .values(created_at=clock.now - timedelta(days=91))
        )
        db.commit()
    await run_periodic(agent.app.state, "agent.routines.cleanup")

    # The run records are gone; their conversations do not join the list but are kept, archived,
    # named with the day they ran in the user's language.
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"] == []
    assert (await agent.call("GET", "/agent/sessions"))["items"] == []
    archived = (await agent.call("GET", "/agent/sessions?archived=true"))["items"]
    assert {s["id"] for s in archived} == {r["session_id"] for r in runs}
    assert [s["title"] for s in archived] == ["Morning plan · 2026年1月15日"] * 2
    assert all(s["routine"] is None for s in archived)


async def test_a_run_has_the_skills_and_courses_its_prompt_picked(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    _, course, _ = await agent.course_with_lab()
    skill = {"kind": "skill", "id": "record-grades", "label": "Record grades"}
    ref = {"kind": "course", "id": course["id"], "label": "APS105H1"}
    text = "/Record grades from the new feedback in @APS105H1"
    routine = await _routine(agent, prompt=text, references=[skill, ref])
    model.then(say("Recorded."))
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["status"] == "done", run["reason"]
    prompt = " ".join(str(p) for p in model.prompts(0)[0])
    assert '`record-grades` ("/Record grades" in the message)' in prompt
    assert f'["@APS105H1" in the message is the course with id {course["id"]}]' in prompt
    assert "grading__assessment__create_many" in model.tools_of(0)

    # A skill no longer there: the run does not go without it, and its record says why.
    gone = {"kind": "skill", "id": "gone", "label": "Gone"}
    await agent.call(
        "PATCH",
        f"/agent/routines/{routine['id']}",
        json={"prompt": f"{text}, then /Gone", "references": [skill, ref, gone]},
    )
    clock.advance(minutes=5)
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()
    latest = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"][0]
    assert (latest["status"], latest["reason"]) == ("failed", "agent.skill_unavailable")
    assert latest["session_id"] is None


async def test_at_the_monthly_ai_limit_runs_are_skipped_and_run_now_refused(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs,
    monkeypatch: pytest.MonkeyPatch,
):  # fmt: skip
    from semestra.modules.ai import usage_limit

    def stops(ctx: SyncCtx, purpose: str) -> bool:
        return True

    monkeypatch.setattr(usage_limit, "stops", stops)
    routine = await _routine(agent)
    error = await agent.call("POST", f"/agent/routines/{routine['id']}:run", 429)
    assert error["error"]["code"] == "ai.usage_limit_reached"
    clock.advance(hours=1)
    await _tick(agent, run_jobs)
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert (run["status"], run["reason"]) == ("skipped", "ai.usage_limit_reached")
    assert model.requests == []


async def test_after_time_away_only_the_latest_run_is_made_up(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    model.then(say("Here is today's plan."))
    # Down for three days, back at 07:00 on the 18th: yesterday's 08:00 is made up, the
    # ones before it are recorded once as missed.
    clock.advance(days=3)
    await _tick(agent, run_jobs)
    runs = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert [(r["scheduled_for"], r["status"]) for r in runs] == [
        ("2026-01-17T13:00:00Z", "done"),
        ("2026-01-15T13:00:00Z", "missed"),
    ]
    after = await agent.call("GET", f"/agent/routines/{routine['id']}")
    assert after["next_run_at"] == "2026-01-18T13:00:00Z"


async def test_a_run_more_than_a_day_late_is_only_recorded_as_missed(
    agent: Agent, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(
        agent, schedule={"kind": "weekly", "time": "08:00", "weekdays": ["th"]}
    )
    clock.advance(days=3)  # Thursday's 08:00 was two days ago
    await _tick(agent, run_jobs)
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert (run["status"], run["session_id"]) == ("missed", None)


async def test_while_the_user_is_chatting_a_run_waits_without_opening_a_conversation(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    me = await agent.call("GET", "/account/me")
    rt = agent.app.state.agent
    chats = [rt.claim(me["id"], "chat-1"), rt.claim(me["id"], "chat-2")]  # both slots taken
    clock.advance(hours=1)
    await _tick(agent, run_jobs)
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert (run["status"], run["session_id"]) == ("running", None)
    assert (await agent.call("GET", "/agent/sessions"))["items"] == []

    for chat in chats:
        chat.release()
    model.then(say("Here is today's plan."))
    clock.advance(minutes=1)
    await run_jobs()
    await rt.drain()
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["status"] == "done"


def _stalled(model: FakeModel) -> None:
    """The model starts answering, then waits until the turn is stopped."""

    async def stalled(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[str]:
        yield "Looking"
        await asyncio.Event().wait()
        yield "never"

    model.model = FunctionModel(stream_function=stalled, model_name=model.name)


async def _runs(agent: Agent, routine: dict[str, Any]) -> list[dict[str, Any]]:
    return (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]


async def test_a_run_ends_with_its_turn_however_long_it_started_late(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs,
    monkeypatch: pytest.MonkeyPatch,
):  # fmt: skip
    monkeypatch.setattr(scheduling, "RUN_TIME_LIMIT", timedelta(days=1))
    routine = await _routine(agent)
    _stalled(model)
    clock.advance(hours=1)
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    # Hours later the turn still goes: still running, not "interrupted".
    clock.advance(hours=5)
    await run_periodic(agent.app.state, "agent.routines.tick")
    [run] = await _runs(agent, routine)
    assert (run["status"], run["reason"]) == ("running", None)

    agent.app.state.agent.stop(run["session_id"])
    await agent.app.state.agent.drain()
    [run] = await _runs(agent, routine)
    assert run["status"] == "done"


async def test_a_time_due_while_its_last_run_still_goes_is_skipped(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs,
    monkeypatch: pytest.MonkeyPatch,
):  # fmt: skip
    monkeypatch.setattr(scheduling, "RUN_TIME_LIMIT", timedelta(days=2))
    routine = await _routine(agent)
    _stalled(model)
    clock.advance(hours=1)
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    clock.advance(days=1)
    await run_periodic(agent.app.state, "agent.routines.tick")
    later, first = await _runs(agent, routine)
    assert (later["status"], later["reason"]) == ("skipped", "agent.routine_running")
    assert first["status"] == "running"

    agent.app.state.agent.stop(first["session_id"])
    await agent.app.state.agent.drain()


async def test_a_run_whose_turn_is_gone_was_interrupted(
    agent: Agent, clock: Clock, run_jobs: RunJobs
):
    from semestra.modules.agent.models import AgentRoutineRun

    routine = await _routine(agent)
    session = await agent.session()  # a conversation no turn runs in (the server restarted)
    me = await agent.call("GET", "/account/me")

    async def add(ctx: Ctx) -> None:
        for session_id in (session["id"], None):
            ctx.db.add(AgentRoutineRun(
                user_id=me["id"], routine_id=routine["id"], scheduled_for=ctx.now,
                manual=session_id is None, status="running", session_id=session_id,
                created_at=ctx.now,
            ))  # fmt: skip

    await run_as_system(agent.app.state, me["id"], add)
    await run_periodic(agent.app.state, "agent.routines.tick")
    runs = await _runs(agent, routine)
    # One had its conversation, one was not started and has no job left to start it.
    assert [(r["status"], r["reason"]) for r in runs] == [("failed", "agent.interrupted")] * 2


async def test_a_run_past_its_time_limit_is_stopped_and_not_finished(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    routine = await _routine(agent)
    _stalled(model)
    clock.advance(hours=1)
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    clock.advance(minutes=59)
    await run_periodic(agent.app.state, "agent.routines.tick")
    [run] = await _runs(agent, routine)
    assert run["status"] == "running"

    clock.advance(minutes=1)
    await run_periodic(agent.app.state, "agent.routines.tick")
    await agent.app.state.agent.drain()
    [run] = await _runs(agent, routine)
    assert (run["status"], run["reason"]) == ("failed", "agent.routine_time_limit")


async def test_a_run_without_a_model_is_skipped(agent: Agent, clock: Clock, run_jobs: RunJobs):
    routine = await _routine(agent)

    async def unavailable(ctx: Ctx) -> bool:
        return False

    agent.app.state.agent.chat_available = unavailable
    clock.advance(hours=1)
    await _tick(agent, run_jobs)
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    # Nothing to fix in the routine: skipped, not failed, so no failure is pushed for it.
    assert (run["status"], run["reason"]) == ("skipped", "ai.not_configured")


async def test_a_once_routine_turns_off_after_it_ran_and_cannot_be_set_in_the_past(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    once = {"kind": "once", "time": "06:00", "date": "2026-01-15"}
    program = await agent.program()
    body = {"program_id": program["id"], "title": "Check", "prompt": "Check", "schedule": once}
    error = await agent.call("POST", "/agent/routines", 422, json=body)
    assert error["error"]["params"]["errors"][0]["code"] == "routine_time_passed"

    body["schedule"] = {**once, "time": "09:00"}
    routine = await agent.call("POST", "/agent/routines", json=body)
    model.then(say("Checked."))
    clock.advance(hours=3)
    await _tick(agent, run_jobs)
    after = await agent.call("GET", f"/agent/routines/{routine['id']}")
    assert after["enabled"] is False
    assert after["next_run_at"] is None
    assert after["last_run"]["status"] == "done"


async def test_a_routine_without_a_name_takes_the_start_of_its_prompt(agent: Agent):
    program = await agent.program()
    body = {"program_id": program["id"], "schedule": DAILY_8}
    named = await agent.call(
        "POST", "/agent/routines", json={**body, "prompt": "\n  Plan my day\nThen list tasks"}
    )
    assert named["title"] == "Plan my day"
    long = await agent.call("POST", "/agent/routines", json={**body, "prompt": "word " * 40})
    assert len(long["title"]) == 80
    assert long["title"].endswith("…")
    # A name that is given is kept.
    kept = await agent.call(
        "POST", "/agent/routines", json={**body, "title": "Mine", "prompt": "Plan my day"}
    )
    assert kept["title"] == "Mine"
    # Skills picked at the start are left out; things picked with @ keep their name.
    skill = {"kind": "skill", "id": "lms-updates", "label": "Read LMS updates"}
    course = {"kind": "course", "id": "c1", "label": "MAT 137"}
    picked = await agent.call(
        "POST",
        "/agent/routines",
        json={
            **body,
            "prompt": "/Read LMS updates Summarise new announcements in @MAT 137",
            "references": [skill, course],
        },
    )
    assert picked["title"] == "Summarise new announcements in MAT 137"
    only_skill = await agent.call(
        "POST",
        "/agent/routines",
        json={**body, "prompt": "/Read LMS updates", "references": [skill]},
    )
    assert only_skill["title"] == "Read LMS updates"


async def test_an_update_with_an_empty_name_names_it_from_the_prompt(agent: Agent):
    program = await agent.program()
    body = {"program_id": program["id"], "schedule": DAILY_8, "prompt": "Plan my day\nThen more"}
    routine = await agent.call("POST", "/agent/routines", json={**body, "title": "Mine"})
    url = f"/agent/routines/{routine['id']}"
    # Left out, the name stays; empty, it is made from the prompt as when created without one.
    assert (await agent.call("PATCH", url, json={"permission": "read"}))["title"] == "Mine"
    assert (await agent.call("PATCH", url, json={"title": "  "}))["title"] == "Plan my day"
    # With a new prompt in the same update, from the new one.
    renamed = await agent.call("PATCH", url, json={"title": "", "prompt": "Check grades"})
    assert renamed["title"] == "Check grades"


async def test_a_new_program_time_zone_moves_the_next_run(agent: Agent):
    routine = await _routine(agent)
    await agent.call(
        "PATCH", f"/programs/{routine['program_id']}", json={"timezone": "Asia/Shanghai"}
    )
    after = await agent.call("GET", f"/agent/routines/{routine['id']}")
    # 20:00 in Shanghai now: tomorrow at 08:00 there.
    assert after["next_run_at"] == "2026-01-16T00:00:00Z"


async def test_at_most_ten_routines_can_be_on_across_the_account(agent: Agent):
    first = await _routine(agent)
    for i in range(9):
        await agent.call(
            "POST",
            "/agent/routines",
            json={"program_id": first["program_id"], "title": f"R{i}", "prompt": "x",
                  "schedule": DAILY_8},
        )  # fmt: skip
    body = {"program_id": first["program_id"], "title": "One more", "prompt": "x"}
    error = await agent.call(
        "POST", "/agent/routines", 409, json={**body, "schedule": DAILY_8, "enabled": True}
    )
    # All ten are in this Program: nothing to say about other ones.
    assert error["error"]["code"] == "agent.routine_limit_here"
    # Without `enabled` it is made off; off ones do not count.
    off = await agent.call("POST", "/agent/routines", json={**body, "schedule": DAILY_8})
    assert (off["enabled"], off["next_run_at"]) == (False, None)
    await agent.call("PATCH", f"/agent/routines/{off['id']}", 409, json={"enabled": True})
    await agent.call("PATCH", f"/agent/routines/{first['id']}", json={"enabled": False})
    await agent.call("PATCH", f"/agent/routines/{off['id']}", json={"enabled": True})
    # The ten are across the account; the error says how many are in other Programs.
    other = await agent.call(
        "POST", "/programs", json={"name": "Other", "timezone": "America/Toronto"}
    )
    error = await agent.call(
        "POST",
        "/agent/routines",
        409,
        json={**body, "program_id": other["id"], "schedule": DAILY_8, "enabled": True},
    )
    assert error["error"]["code"] == "agent.routine_limit"
    assert error["error"]["params"] == {"limit": 10, "elsewhere": 10}


async def test_the_list_says_how_many_are_on_across_the_account(agent: Agent):
    first = await _routine(agent)
    other = await agent.call(
        "POST", "/programs", json={"name": "Other", "timezone": "America/Toronto"}
    )
    body = {"title": "R", "prompt": "x", "schedule": DAILY_8}
    await agent.call("POST", "/agent/routines", json={**body, "program_id": other["id"]})
    await agent.call(
        "POST", "/agent/routines", json={**body, "program_id": other["id"], "enabled": False}
    )
    # The count is the account's, not the filtered Program's; off ones are not in it. It says
    # how many are in other Programs.
    listed = await agent.call("GET", f"/agent/routines?program_id={first['program_id']}")
    assert len(listed["items"]) == 1
    assert (listed["enabled_count"], listed["enabled_limit"]) == (2, 10)
    assert listed["enabled_elsewhere"] == 1
    here = await agent.call("GET", f"/agent/routines?program_id={other['id']}")
    assert here["enabled_elsewhere"] == 1
    full = await agent.call("GET", "/agent/routines")
    assert (full["enabled_count"], full["enabled_elsewhere"]) == (2, 0)


# --- Sem ------------------------------------------------------------------------------------


async def test_sem_always_asks_before_setting_up_a_routine(agent: Agent, model: FakeModel):
    program = await agent.program()
    error = await agent.call(
        "PATCH", "/agent/preferences", 422, json={"auto_approve": ["agent.routine.create"]}
    )
    assert error["error"]["params"]["errors"][0]["code"] == "not_auto_approvable"

    session = await agent.session({"program_id": program["id"]})
    model.then(
        call("search_tools", {"queries": ["agent routine create"]}),
        call(
            "agent.routine.create",
            {"title": "Weekly review", "prompt": "Review this week's grades and feedback",
             "schedule": {"kind": "weekly", "time": "18:00", "weekdays": ["fr"]}},
        ),
        say("I'll set it up once you confirm."),
    )  # fmt: skip
    await agent.send(session["id"], "Every Friday evening review my week")
    [proposal] = cards(await agent.detail(session["id"]))
    assert proposal["status"] == "pending"
    preview = proposal["preview"]
    assert preview["target"] == "Weekly review"
    assert raw(preview["changes"]) == [
        {"field": "schedule",
         "after": {"kind": "weekly", "time": "18:00", "date": None, "weekdays": ["fr"],
                   "day": None}},
        {"field": "next_run_at", "after": "2026-01-16T23:00:00+00:00"},
        {"field": "prompt", "after": "Review this week's grades and feedback"},
        {"field": "permission", "after": "draft"},
    ]  # fmt: skip
    assert preview["link"]["to"].endswith("/assistant/routines")
    assert (await agent.call("GET", "/agent/routines"))["items"] == []


async def test_sem_s_card_says_a_routine_is_made_off_at_the_limit(agent: Agent, model: FakeModel):
    first = await _routine(agent)
    for i in range(9):
        await agent.call(
            "POST",
            "/agent/routines",
            json={"program_id": first["program_id"], "title": f"R{i}", "prompt": "x",
                  "schedule": DAILY_8},
        )  # fmt: skip
    session = await agent.session({"program_id": first["program_id"]})
    model.then(
        call("search_tools", {"queries": ["agent routine create"]}),
        call(
            "agent.routine.create",
            {"title": "Weekly review", "prompt": "Review my week", "schedule": DAILY_8},
        ),
        say("Confirm to add it."),
    )
    await agent.send(session["id"], "Every morning review my week")
    [proposal] = cards(await agent.detail(session["id"]))
    changes = proposal["preview"]["changes"]
    # No next run, and why it is off.
    assert [c["field"] for c in changes] == ["schedule", "prompt", "permission", "enabled"]
    assert changes[-1]["after"] is False
    assert changes[-1]["shown"]["after"] == {"k": "word", "key": "assistant_value_off_at_limit"}


# --- what a run may do ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("permission", "created", "deleted"),
    [("read", False, False), ("draft", False, False), ("write", True, False), ("all", True, True)],
)
async def test_a_run_does_what_its_permission_allows_and_lists_the_rest(
    agent: Agent,
    model: FakeModel,
    run_jobs: RunJobs,
    permission: str,
    created: bool,
    deleted: bool,
):
    routine = await _routine(agent, permission=permission)
    assert routine["permission"] == permission
    program_id = routine["program_id"]
    old = await agent.call("POST", f"/programs/{program_id}/tasks", json={"title": "Old reading"})
    model.then(
        call("search_tools", {"queries": ["tasks item delete"]}),
        call("search_tools", {"queries": ["agent routine create"]}),
        call("tasks.item.create", {"title": "Lab report"}),
        call("tasks.item.delete", {"task_id": old["id"]}),
        call("ask_user", {"question": "Which lab?", "options": ["Lab 3", "Lab 4"]}),
        call("agent.routine.create", {"title": "Again", "prompt": "x", "schedule": DAILY_8}),
        say("Done."),
    )
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()

    # Nothing waits for the user: no card in the run's conversation.
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert run["status"] == "done", run["reason"]
    assert cards(await agent.detail(run["session_id"])) == []
    titles = {
        t["title"] for t in (await agent.call("GET", f"/programs/{program_id}/tasks"))["items"]
    }
    assert ("Lab report" in titles) is created
    assert ("Old reading" not in titles) is deleted
    assert run["skipped"] == [
        *([] if created else ["tasks.item.create"]),
        *([] if deleted else ["tasks.item.delete"]),
        "agent.routine.create",  # setting up routines always needs the user
    ]
    assert len((await agent.call("GET", "/agent/routines"))["items"]) == 1
    # The model was told what it may do, and why a call did not run.
    assert "let it" in " ".join(str(p) for p in model.prompts()[0])
    errors = {str(r.content) for r in model.results(-1) if "agent.routine" in str(r.content)}
    assert any("agent.routine_not_allowed" in e for e in errors)
    assert any("agent.routine_cannot_ask" in e for e in errors)


def test_drafts_need_the_draft_level_and_deletes_full_access():
    levels = ("read", "draft", "write", "all")
    assert [allows(p, "read", draft=False) for p in levels] == [True] * 4
    assert [allows(p, "write", draft=True) for p in levels] == [False, True, True, True]
    assert [allows(p, "write", draft=False) for p in levels] == [False, False, True, True]
    assert [allows(p, "destructive", draft=False) for p in levels] == [False, False, False, True]


async def test_a_routine_keeps_its_permission_and_sem_shows_a_change(
    agent: Agent, model: FakeModel
):
    routine = await _routine(agent)
    assert routine["permission"] == "draft"
    changed = await agent.call(
        "PATCH", f"/agent/routines/{routine['id']}", json={"permission": "read"}
    )
    assert changed["permission"] == "read"
    session = await agent.session()
    model.then(
        call("search_tools", {"queries": ["agent routine update"]}),
        call("agent.routine.update", {"id": routine["id"], "permission": "all"}),
        say("Confirm to let it delete."),
    )
    await agent.send(session["id"], "let my morning plan do anything")
    [proposal] = cards(await agent.detail(session["id"]))
    assert raw(proposal["preview"]["changes"]) == [
        {"field": "permission", "before": "read", "after": "all"}
    ]


async def test_a_run_with_something_not_allowed_is_not_hidden_as_nothing_new(
    agent: Agent, model: FakeModel, run_jobs: RunJobs
):
    routine = await _routine(agent, permission="read")
    model.then(
        call("tasks.item.create", {"title": "Lab report"}),
        call("agent.routine.quiet"),
        say("Nothing new."),
    )
    await agent.call("POST", f"/agent/routines/{routine['id']}:run")
    await run_jobs()
    await agent.app.state.agent.drain()
    [run] = (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]
    assert (run["status"], run["skipped"]) == ("done", ["tasks.item.create"])
    assert run["unread"] is True
