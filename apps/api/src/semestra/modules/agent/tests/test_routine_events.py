"""Routines that run when something happens (M12 自动任务 · 事件触发): what happened is gathered
into one run, only the routine's courses count, each runs at most a few times a day, and a run
with nothing to tell stays quiet."""

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import pytest

from semestra.core.context import Ctx, run_as_system
from semestra.core.events import drain, events
from semestra.core.jobs import run_periodic
from semestra.modules.agent.routines.rules import DAILY_RUNS
from semestra.modules.agent.tests.conftest import Agent, FakeModel, call, say
from semestra.testing import Clock

RunJobs = Callable[[], Awaitable[None]]


async def _setup(agent: Agent) -> tuple[str, str, str]:
    """A Program with two courses; returns its id and theirs."""
    program, course, _ = await agent.course_with_lab()
    other = await agent.call(
        "POST",
        f"/programs/{program['id']}/courses",
        json={"title": "Calculus", "code": "MAT186H1", "term_ids": course["term_ids"]},
    )
    return program["id"], course["id"], other["id"]


async def _on_event(agent: Agent, program_id: str, **event: Any) -> dict[str, Any]:
    body = {
        "program_id": program_id,
        "title": "Date changes",
        "prompt": "Find what changed",
        "event": event,
    }
    return await agent.call("POST", "/agent/routines", json=body)


async def _synced(agent: Agent, program_id: str, course_id: str, *posts: str) -> None:
    """The background sync found new announcements in a course."""
    me = await agent.call("GET", "/account/me")
    notices = [{"kind": "announcement", "external_id": p, "title": f"Post {p}"} for p in posts]
    data = {"program_id": program_id, "course_id": course_id, "notices": notices}

    async def publish(ctx: Ctx) -> None:
        events.publish(ctx, "lms.course.synced", data)

    await run_as_system(agent.app.state, me["id"], publish)
    await drain(agent.app.state)


async def _tick(agent: Agent, run_jobs: RunJobs) -> None:
    await run_periodic(agent.app.state, "agent.routines.tick")
    await run_jobs()
    await agent.app.state.agent.drain()


async def _runs(agent: Agent, routine: dict[str, Any]) -> list[dict[str, Any]]:
    return (await agent.call("GET", f"/agent/routines/{routine['id']}/runs"))["items"]


async def test_what_happens_in_its_courses_is_gathered_into_one_run(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    program_id, course, other = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="announcement", course_ids=[course])
    assert routine["next_run_at"] is None

    await _synced(agent, program_id, course, "n1")
    await _synced(agent, program_id, other, "n9")  # not one of its courses
    clock.advance(minutes=2)
    await _synced(agent, program_id, course, "n2", "n1")
    [queued] = await _runs(agent, routine)
    assert queued["status"] == "queued"
    await _tick(agent, run_jobs)  # still gathering
    assert (await _runs(agent, routine))[0]["status"] == "queued"

    model.then(say("Lab 3 moved to Monday."))
    clock.advance(minutes=4)
    await _tick(agent, run_jobs)
    [run] = await _runs(agent, routine)
    assert run["status"] == "done", run["reason"]
    assert [(t["event"], t["ref"]) for t in run["trigger"]] == [
        ("announcement", "announcement:n1"),
        ("announcement", "announcement:n2"),
    ]
    prompt = " ".join(str(p) for p in model.prompts()[0])
    assert "Post n1" in prompt
    assert "Post n2" in prompt
    assert "Post n9" not in prompt
    assert "previous run" not in prompt

    # Turned off: nothing is gathered.
    await agent.call("PATCH", f"/agent/routines/{routine['id']}", json={"enabled": False})
    await _synced(agent, program_id, course, "n3")
    assert len(await _runs(agent, routine)) == 1


async def test_a_run_still_gathering_when_its_routine_is_turned_off_is_skipped(
    agent: Agent, clock: Clock, run_jobs: RunJobs
):
    program_id, course, _ = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="announcement")
    await _synced(agent, program_id, course, "n1")
    await agent.call("PATCH", f"/agent/routines/{routine['id']}", json={"enabled": False})
    clock.advance(minutes=6)
    await _tick(agent, run_jobs)
    [run] = await _runs(agent, routine)
    assert (run["status"], run["reason"]) == ("skipped", "agent.routine_off")


async def test_a_routine_runs_on_events_at_most_so_many_times_a_day(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    program_id, course, _ = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="announcement")
    for n in range(DAILY_RUNS + 1):
        model.then(say("Noted."))
        await _synced(agent, program_id, course, f"n{n}")
        clock.advance(minutes=6)
        await _tick(agent, run_jobs)
    runs = await _runs(agent, routine)
    assert [r["status"] for r in runs].count("done") == DAILY_RUNS
    assert (runs[0]["status"], runs[0]["reason"]) == ("skipped", "agent.routine_daily_limit")

    # The user runs it again: their own run, past the day's limit, on the same events.
    model.then(say("Read it."))
    await agent.call("POST", f"/agent/routine-runs/{runs[0]['id']}:again")
    await run_jobs()
    await agent.app.state.agent.drain()
    again = (await _runs(agent, routine))[0]
    assert (again["status"], again["manual"]) == ("done", True)
    assert again["trigger"] == runs[0]["trigger"]


async def test_a_run_with_nothing_to_tell_is_quiet(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    program_id, course, _ = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="announcement")
    await _synced(agent, program_id, course, "n1")
    model.then(call("agent.routine.quiet"), say("Nothing changed."))
    clock.advance(minutes=6)
    await _tick(agent, run_jobs)
    [run] = await _runs(agent, routine)
    assert (run["status"], run["unread"]) == ("quiet", False)
    # Not among the conversations, nor counted unread.
    listed = (await agent.call("GET", "/agent/sessions"))["items"]
    assert run["session_id"] not in {s["id"] for s in listed}
    assert (await agent.call("GET", f"/agent/routines/{routine['id']}"))["unread"] == 0


async def test_quiet_is_only_offered_in_a_routines_run(agent: Agent, model: FakeModel):
    session = await agent.session()
    model.then(call("agent.routine.quiet"), say("Done."))
    await agent.send(session["id"], "Mark this quiet")
    assert "agent__routine__quiet" not in model.tools_of(0)


async def test_to_dos_coming_due_start_it_once_from_when_it_was_turned_on(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    program_id, course, _ = await _setup(agent)
    # 07:00 on Thursday Jan 15 in Toronto.
    soon = {"title": "Essay", "course_id": course, "due_date": "2026-01-15", "due_time": "18:00"}
    later = {"title": "Problem set", "course_id": course, "due_date": "2026-01-16"}
    for task in (soon, later):
        await agent.call("POST", f"/programs/{program_id}/tasks", json=task)
    routine = await _on_event(agent, program_id, kind="due_soon", lead="1d")

    async def look() -> None:
        await run_periodic(agent.app.state, "agent.routines.due_soon")

    await look()
    # The essay was within a day already when it was turned on: not news.
    assert await _runs(agent, routine) == []
    # The problem set (due at the end of Friday) comes within a day at 23:59 tonight.
    clock.advance(hours=17)
    await look()
    [queued] = await _runs(agent, routine)
    assert [t["title"] for t in queued["trigger"]] == ["Problem set"]
    clock.advance(minutes=10)
    await look()
    model.then(say("Start the problem set tonight."))
    await _tick(agent, run_jobs)
    [run] = await _runs(agent, routine)
    assert run["status"] == "done"
    assert [t["title"] for t in run["trigger"]] == ["Problem set"]

    # One added now, already due within a day, comes due for it too.
    quiz = {"title": "Quiz", "course_id": course, "due_date": "2026-01-16", "due_time": "12:00"}
    await agent.call("POST", f"/programs/{program_id}/tasks", json=quiz)
    await look()
    queued = (await _runs(agent, routine))[0]
    assert [t["title"] for t in queued["trigger"]] == ["Quiz"]


async def test_presets_are_added_as_the_users_own_routines(agent: Agent):
    program = await agent.program()
    presets = (await agent.call("GET", "/agent/routine-presets"))["items"]
    by_id = {p["id"]: p for p in presets}
    announcements = by_id["announcement_changes"]
    assert announcements["event"]["kind"] == "announcement"
    # It reads them with the LMS skill, named at the start of its prompt like a "/" pick.
    [skill] = announcements["references"]
    assert (skill["kind"], skill["id"]) == ("skill", "use-lms")
    assert announcements["prompt"].startswith(f"/{skill['label']} ")
    assert announcements["description"]
    zh = (await agent.call("GET", "/agent/routine-presets?locale=zh-CN"))["items"]
    assert next(p for p in zh if p["id"] == "announcement_changes")["title"] == "公告中的日期变化"
    weekly = by_id["weekly_review"]
    body = {k: weekly[k] for k in ("title", "prompt", "schedule")} | {
        "program_id": program["id"],
        "preset": "weekly_review",
    }
    routine = await agent.call("POST", "/agent/routines", json=body)
    assert (routine["preset"], routine["event"]) == ("weekly_review", None)
    renamed = await agent.call(
        "POST", "/agent/routines", json=body | {"title": "Sunday look back"}
    )
    # A preset's name follows the interface language; a name the user chose stays theirs.
    await agent.call("PATCH", "/me/preferences", json={"locale": "zh-CN"})
    names = {r["id"]: r["title"] for r in await _routines(agent, program["id"])}
    zh_weekly = next(p for p in zh if p["id"] == "weekly_review")["title"]
    assert (names[routine["id"]], names[renamed["id"]]) == (zh_weekly, "Sunday look back")
    await agent.call("PATCH", "/me/preferences", json={"locale": None})
    # Exactly one of a schedule or an event.
    body["event"] = {"kind": "grade"}
    await agent.call("POST", "/agent/routines", status=422, json=body)
    # An event routine is not run now: there is nothing it happened on.
    event = await _on_event(agent, program["id"], kind="grade")
    error = await agent.call("POST", f"/agent/routines/{event['id']}:run", status=409)
    assert error["error"]["code"] == "agent.routine_on_event"


async def test_files_the_user_uploads_start_it_and_files_saved_for_them_do_not(
    agent: Agent, model: FakeModel, clock: Clock, run_jobs: RunJobs
):
    from semestra.modules.files import save_bytes_as_file

    program_id, course, _ = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="file")
    me = await agent.call("GET", "/account/me")

    async def chunks() -> AsyncIterator[bytes]:
        yield b"# Notes"

    async def saved(ctx: Ctx) -> None:  # as Sem or an import saves one
        await save_bytes_as_file(ctx, course, "summary.md", chunks())

    await run_as_system(agent.app.state, me["id"], saved)
    await drain(agent.app.state)
    assert await _runs(agent, routine) == []

    r = await agent.client.post(
        f"/courses/{course}/files",
        files=[("files", ("week1.pdf", b"%PDF-1.4", "application/pdf"))],
    )
    assert r.status_code == 200, r.text
    [queued] = await _runs(agent, routine)
    assert [(t["event"], t["title"]) for t in queued["trigger"]] == [("file", "week1.pdf")]
    assert queued["trigger"][0]["url"].startswith(f"/p/{program_id}/c/{course}/files?file=")

    # It starts once the file is read, so Sem reads its text.
    clock.advance(minutes=6)
    await run_periodic(agent.app.state, "agent.routines.tick")
    assert (await _runs(agent, routine))[0]["status"] == "queued"
    await run_jobs()  # reads the file
    model.then(say("Week 1 covers limits."))
    await _tick(agent, run_jobs)
    assert (await _runs(agent, routine))[0]["status"] == "done"


async def test_two_syncs_at_once_gather_into_one_run(agent: Agent):
    import asyncio

    program_id, course, other = await _setup(agent)
    routine = await _on_event(agent, program_id, kind="announcement")
    await asyncio.gather(
        _synced(agent, program_id, course, "n1"), _synced(agent, program_id, other, "n2")
    )
    [queued] = await _runs(agent, routine)
    assert {t["ref"] for t in queued["trigger"]} == {"announcement:n1", "announcement:n2"}


async def _bound(agent: Agent, program_id: str, *, added: bool = True) -> None:
    """The Program was bound to a learning platform (M09)."""
    me = await agent.call("GET", "/account/me")

    async def publish(ctx: Ctx) -> None:
        events.publish(ctx, "lms.program.bound", {"program_id": program_id, "added": added})

    await run_as_system(agent.app.state, me["id"], publish)
    await drain(agent.app.state)


async def _routines(agent: Agent, program_id: str) -> list[dict[str, Any]]:
    return (await agent.call("GET", f"/agent/routines?program_id={program_id}"))["items"]


async def _with_model(monkeypatch: pytest.MonkeyPatch, available: bool = True) -> None:
    from semestra.modules import ai

    def answer(*_: object) -> bool:
        return available

    monkeypatch.setattr(ai, "available", answer)


async def test_a_program_bound_to_a_platform_gets_the_announcement_routine_once(
    agent: Agent, monkeypatch: pytest.MonkeyPatch
):
    await _with_model(monkeypatch)
    program = await agent.program()
    await _bound(agent, program["id"])
    [routine] = await _routines(agent, program["id"])
    assert (routine["preset"], routine["enabled"]) == ("announcement_changes", True)
    assert routine["references"][0]["id"] == "use-lms"
    # Turned off, then bound to another platform or again: left as the user set it.
    await agent.call("PATCH", f"/agent/routines/{routine['id']}", json={"enabled": False})
    await _bound(agent, program["id"], added=False)
    await _bound(agent, program["id"])
    [routine] = await _routines(agent, program["id"])
    assert routine["enabled"] is False
    # Deleted: not added back when the Program is bound again.
    await agent.call("DELETE", f"/agent/routines/{routine['id']}")
    await _bound(agent, program["id"])
    assert await _routines(agent, program["id"]) == []


async def test_without_a_model_it_is_added_off(agent: Agent, monkeypatch: pytest.MonkeyPatch):
    await _with_model(monkeypatch, available=False)
    program = await agent.program()
    await _bound(agent, program["id"])
    [routine] = await _routines(agent, program["id"])
    assert (routine["preset"], routine["enabled"]) == ("announcement_changes", False)


async def test_past_the_limit_of_routines_on_it_is_added_off(
    agent: Agent, monkeypatch: pytest.MonkeyPatch
):
    await _with_model(monkeypatch)
    from semestra.modules.agent.routines.editing import MAX_ENABLED

    program = await agent.program()
    for _ in range(MAX_ENABLED):
        await _on_event(agent, program["id"], kind="grade")
    await _bound(agent, program["id"])
    added = [r for r in await _routines(agent, program["id"]) if r["preset"]]
    assert [(r["preset"], r["enabled"]) for r in added] == [("announcement_changes", False)]


async def test_for_a_user_who_had_turned_reading_announcements_off_it_is_added_off(
    agent: Agent, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.agent.models import AgentPresetOff

    await _with_model(monkeypatch)
    me = await agent.call("GET", "/account/me")

    async def turned_off(ctx: Ctx) -> None:  # as migration 0093 records it
        ctx.db.add(
            AgentPresetOff(user_id=me["id"], preset="announcement_changes", created_at=ctx.now)
        )

    await run_as_system(agent.app.state, me["id"], turned_off)
    program = await agent.program()
    await _bound(agent, program["id"])
    [routine] = await _routines(agent, program["id"])
    assert (routine["preset"], routine["enabled"]) == ("announcement_changes", False)
