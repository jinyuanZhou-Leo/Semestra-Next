"""Confirmation cards (M12 §3.5): what a write changes, before → after, by name, never by id."""

from typing import Any

import pytest

from semestra.core.capability import registry
from semestra.core.context import system_ctx
from semestra.modules.agent.display import make_preview
from semestra.modules.agent.tests.conftest import Agent


async def _card(agent: Agent, name: str, args: dict[str, Any]) -> dict[str, Any]:
    me = await agent.call("GET", "/account/me")
    async with system_ctx(agent.app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        return await make_preview(ctx, registry.get(name), args)


async def test_an_update_shows_before_and_after_and_what_it_clears(agent: Agent):
    program = await agent.program()
    pid = program["id"]
    errands = await agent.call("POST", f"/programs/{pid}/task-lists", json={"name": "Errands"})
    task = await agent.call(
        "POST",
        f"/programs/{pid}/tasks",
        json={"title": "Buy a calculator", "list_id": errands["id"], "due_date": "2026-10-22"},
    )
    card = await _card(
        agent,
        "tasks.item.update",
        {"task_id": task["id"], "title": "Buy a graphing calculator", "list_id": None,
         "due_date": None},
    )  # fmt: skip
    assert card == {
        "target": "Buy a calculator",
        "changes": [
            {"field": "title", "before": "Buy a calculator", "after": "Buy a graphing calculator"},
            # Moved to the inbox: the list's name before, nothing after.
            {"field": "list", "before": "Errands", "after": None},
            {"field": "due_date", "before": "2026-10-22", "after": None},
        ],
    }
    assert errands["id"] not in str(card)


async def test_a_repeat_change_shows_the_rule_it_had(agent: Agent):
    program = await agent.program()
    task = await agent.call(
        "POST",
        f"/programs/{program['id']}/tasks",
        json={"title": "Reading", "due_date": "2026-10-23", "repeat": {"frequency": "weekly"}},
    )
    weekly = {"frequency": "weekly", "interval": 1, "weekdays": [], "until": None}
    stop = await _card(agent, "tasks.item.update", {"task_id": task["id"], "repeat": None})
    assert stop["changes"] == [{"field": "repeat", "before": weekly, "after": None}]
    monthly = await _card(
        agent, "tasks.item.update", {"task_id": task["id"], "repeat": {"frequency": "monthly"}}
    )
    assert monthly["changes"] == [
        {"field": "repeat", "before": weekly, "after": {"frequency": "monthly"}}
    ]


async def test_clearing_the_official_grade_says_so(agent: Agent):
    _, course, _ = await agent.course_with_lab()
    await agent.call(
        "PATCH", f"/courses/{course['id']}/grade", json={"final_override_percentage": 85}
    )
    card = await _card(
        agent,
        "grading.course_result.update",
        {"course_id": course["id"], "final_override_percentage": None},
    )
    assert card["target"] == "APS105H1"
    assert card["changes"] == [{"field": "final_override_percentage", "before": 85, "after": None}]


async def test_a_reorder_shows_the_new_order_by_name(agent: Agent):
    program = await agent.program()
    pid = program["id"]
    lists = [
        await agent.call("POST", f"/programs/{pid}/task-lists", json={"name": name})
        for name in ("Errands", "Reading")
    ]
    card = await _card(
        agent,
        "tasks.list.reorder",
        {"program_id": pid, "list_ids": [lists[1]["id"], lists[0]["id"]]},
    )
    # The Program they are in goes without saying.
    assert card == {"changes": [{"field": "order", "after": ["Reading", "Errands"]}]}


async def test_deleting_a_term_lists_the_courses_that_go(agent: Agent):
    program, course, _ = await agent.course_with_lab()
    fall = course["term_ids"][0]
    winter = (
        await agent.call(
            "POST",
            f"/programs/{program['id']}/terms",
            json={"name": "Winter 2027", "start_date": "2027-01-05", "end_date": "2027-04-20"},
        )
    )["term"]["id"]
    await agent.call(
        "POST",
        f"/programs/{program['id']}/courses",
        json={"title": "Calculus", "code": "MAT157Y1", "term_ids": [fall, winter]},
    )
    card = await _card(agent, "academics.term.delete", {"term_id": fall})
    assert card["changes"] == [
        {"field": "courses", "before": ["APS105H1"], "after": None, "count": 1},
        {"field": "kept_courses", "after": ["MAT157Y1"], "count": 1},
        # What the course that goes takes with it.
        {"field": "term_usage", "after": [{"kind": "grading.assessments", "count": 1}]},
    ]
    moved = await _card(agent, "academics.course.set_terms", {"course_id": course["id"],
                                                               "term_ids": [winter]})  # fmt: skip
    assert moved["changes"] == [
        {"field": "terms", "before": ["Fall 2026"], "after": ["Winter 2027"]}
    ]


async def test_clearing_completed_tasks_counts_them(agent: Agent):
    program = await agent.program()
    pid = program["id"]
    for title in ("Lab report", "Read chapter 3", "Still open"):
        task = await agent.call("POST", f"/programs/{pid}/tasks", json={"title": title})
        if title != "Still open":
            await agent.call("POST", f"/tasks/{task['id']}:complete", json={"completed": True})
    card = await _card(agent, "tasks.item.clear_completed", {"program_id": pid})
    assert "target" not in card  # the Program goes without saying
    [change] = card["changes"]
    assert change["field"] == "tasks"
    assert change["count"] == 2
    assert sorted(change["before"]) == ["Lab report", "Read chapter 3"]


async def test_a_class_cancelled_on_one_date_names_the_section(agent: Agent):
    _, course, _ = await agent.course_with_lab()
    created = await agent.call(
        "POST",
        f"/courses/{course['id']}/sections:batch",
        json={"sections": [{"term_id": course["term_ids"][0], "type_code": "LEC",
              "section_code": "0101",
              "meetings": [{"weekday": 2, "start_time": "10:00", "end_time": "11:00"}]}]},
    )  # fmt: skip
    meeting = created["items"][0]["meetings"][0]
    card = await _card(
        agent,
        "schedule.exception.upsert",
        {"meeting_id": meeting["id"], "original_date": "2026-10-20", "kind": "cancelled"},
    )
    assert card == {
        "target": "LEC 0101 · APS105H1 Programming",
        "changes": [
            {"field": "original_date", "after": "2026-10-20"},
            {"field": "exception", "after": "cancelled"},
        ],
    }
    moved = await _card(
        agent,
        "schedule.meeting.update",
        {"meeting_id": meeting["id"], "location": "BA1130", "start_time": "13:00"},
    )
    assert moved["target"] == "LEC 0101 · APS105H1 Programming"
    assert {"field": "start_time", "before": "10:00", "after": "13:00"} in moved["changes"]


async def test_adding_a_card_names_its_kind_and_board(agent: Agent):
    program = await agent.program()
    card = await _card(
        agent,
        "layouts.card.add",
        {"scope_type": "program", "scope_id": program["id"], "card_id": "sticky.note"},
    )
    assert card == {
        "target": program["name"],
        "changes": [{"field": "card", "after": "sticky.note"}],
    }


async def test_refs_to_courses_are_named(agent: Agent):
    from semestra.modules.agent import display

    _, course, _ = await agent.course_with_lab()
    me = await agent.call("GET", "/account/me")
    async with system_ctx(agent.app.state, me["id"]) as ctx:
        names = await display.labels(
            ctx,
            "imports.item.add_many",
            {"items": [{"data": {"course_ref": f"course:{course['id']}"}}]},
        )
        shown = await display.preview(
            ctx,
            "grading.assessment.create",
            {"course_id": course["id"], "title": "Quiz", "source_ref": "lms:fake:1:a1"},
        )
    assert names == ["APS105H1"]
    # Bookkeeping refs are left out.
    assert shown["changes"] == [{"field": "title", "after": "Quiz"}]


async def test_a_name_or_pin_cannot_be_cleared(agent: Agent):
    # The write refuses null instead of ignoring it, so a card never shows "cleared" for a
    # change that would not happen.
    _, course, _ = await agent.course_with_lab()
    item = await agent.call(
        "POST", f"/courses/{course['id']}/file-links", json={"url": "https://example.com/a"}
    )
    folder = await agent.call("POST", f"/courses/{course['id']}/folders", json={"name": "Slides"})
    for body in ({"display_name": None}, {"pinned": None}):
        await agent.call("PATCH", f"/files/{item['id']}", 422, json=body)
    await agent.call("PATCH", f"/folders/{folder['id']}", 422, json={"name": None})


async def test_a_folder_with_files_is_refused_without_its_contents(agent: Agent):
    from semestra.core.errors import AppError

    _, course, _ = await agent.course_with_lab()
    folder = await agent.call("POST", f"/courses/{course['id']}/folders", json={"name": "Slides"})
    await agent.call(
        "POST",
        f"/courses/{course['id']}/file-links",
        json={"url": "https://example.com/a", "display_name": "Week 1", "folder_id": folder["id"]},
    )
    with pytest.raises(AppError) as exc:
        await _card(agent, "files.folder.delete", {"folder_id": folder["id"]})
    assert exc.value.code == "files.folder_not_empty"
    card = await _card(agent, "files.folder.delete", {"folder_id": folder["id"], "recursive": True})
    assert card["changes"] == [{"field": "files", "before": ["Week 1"], "after": None, "count": 1}]


async def test_an_update_is_about_its_own_record_not_a_parent(agent: Agent):
    program = await agent.program()
    card = await _card(
        agent, "grading.scale.update", {"program_id": program["id"], "hide_grades": True}
    )
    assert "target" not in card  # the Program goes without saying
    # The Program's own fields are not read as the scale's "before".
    assert all("before" not in c for c in card["changes"])


async def test_the_same_moment_in_another_offset_is_no_change(agent: Agent):
    program, course, _ = await agent.course_with_lab()
    event = await agent.call(
        "POST",
        f"/programs/{program['id']}/events",
        json={"title": "Midterm", "start_at": "2026-10-20T18:00:00Z",
              "end_at": "2026-10-20T20:00:00Z", "course_id": course["id"]},
    )  # fmt: skip
    card = await _card(
        agent,
        "schedule.event.update",
        {"event_id": event["id"], "start_at": "2026-10-20T14:00:00-04:00",
         "end_at": "2026-10-20T17:00:00-04:00"},
    )  # fmt: skip
    by_field = {c["field"]: c for c in card["changes"]}
    assert "before" not in by_field["start_at"]
    assert by_field["end_at"]["before"].startswith("2026-10-20T20:00")


# Updates whose card names its changes without a before: a scale's input names its Program, not
# the scale; a setting's value is shown by the settings page itself.
_NO_RECORD = {"grading.scale.update", "settings.value.update"}


def test_every_update_card_can_show_before_and_after():
    """A new `*.update` capability declares its record (`@capability(record=...)`) or its own
    preview, or its card would show only the new values."""
    missing = [
        name
        for name in sorted(registry.names())
        if name.rsplit(".", 1)[-1] in ("update", "move")
        and (cap := registry.get(name)).effect != "read"
        and "agent" in cap.expose
        and cap.record is None
        and cap.preview is None
        and name not in _NO_RECORD
    ]
    assert missing == []


async def test_adding_a_term_keeps_the_others_and_shows_them_on_its_card(agent: Agent):
    program = await agent.program()
    terms = []
    for name, start, end in (
        ("Fall 2026", "2026-09-08", "2026-12-18"),
        ("Winter 2027", "2027-01-06", "2027-04-09"),
    ):
        made = await agent.call(
            "POST",
            f"/programs/{program['id']}/terms",
            json={"name": name, "start_date": start, "end_date": end},
        )
        terms.append(made["term"]["id"])
    fall, winter = terms
    course = await agent.call(
        "POST",
        f"/programs/{program['id']}/courses",
        json={"title": "Calculus", "code": "MAT157Y1", "term_ids": [fall]},
    )
    card = await _card(
        agent, "academics.course.add_terms", {"course_id": course["id"], "term_ids": [winter]}
    )
    assert card["changes"] == [
        {"field": "terms", "before": ["Fall 2026"], "after": ["Fall 2026", "Winter 2027"]}
    ]
    me = await agent.call("GET", "/account/me")
    async with system_ctx(agent.app.state, me["id"]) as ctx:
        ctx.actor = "agent"
        args = {"course_id": course["id"], "term_ids": [winter]}
        await registry.invoke(ctx, "academics.course.add_terms", args, surface="agent")
        await ctx.commit()
    assert (await agent.call("GET", f"/courses/{course['id']}"))["term_ids"] == [fall, winter]


async def test_new_records_name_what_differs_on_each_and_the_rest_once(agent: Agent):
    program, course, _ = await agent.course_with_lab()
    other = await agent.call(
        "POST",
        f"/programs/{program['id']}/courses",
        json={"title": "Calculus", "code": "MAT188H1", "term_ids": course["term_ids"]},
    )
    tasks = await _card(
        agent,
        "tasks.item.create_many",
        {"program_id": program["id"], "items": [
            {"title": "Lab report", "course_id": course["id"], "source_kind": "syllabus"},
            {"title": "Problem set", "course_id": other["id"]},
        ]},
    )  # fmt: skip
    # Each task's course is on its row, not repeated above them; no importer's name.
    assert tasks["changes"] == [
        {"field": "items", "after": [
            {"title": "Lab report", "course": "APS105H1"},
            {"title": "Problem set", "course": "MAT188H1"},
        ]},
    ]  # fmt: skip
    # The Program they go into goes without saying.
    assert "target" not in tasks
    term = course["term_ids"][0]
    sections = await _card(
        agent,
        "schedule.section.create_many",
        {"course_id": course["id"], "sections": [
            {"term_id": term, "type_code": "LEC", "section_code": "LEC0101",
             "meetings": [{"weekday": 2, "start_time": "17:00", "end_time": "18:00",
                           "enabled": True}]},
            {"term_id": term, "type_code": "LEC", "section_code": "LEC0102",
             "meetings": [{"weekday": 3, "start_time": "11:00", "end_time": "12:00"}]},
        ]},
    )  # fmt: skip
    # The term all of them are in is said once, with the course.
    assert sections["target"] == "APS105H1 · Fall 2026"
    assert [s["section_code"] for s in sections["changes"][0]["after"]] == ["LEC0101", "LEC0102"]
    assert "term" not in sections["changes"][0]["after"][0]
    # A new class time is shown in the calendar anyway: the card leaves that out.
    assert sections["changes"][0]["after"][0]["meetings"] == [
        {"weekday": 2, "start_time": "17:00", "end_time": "18:00"}
    ]


async def test_the_program_is_named_only_by_calls_about_the_program(agent: Agent):
    program, course, _ = await agent.course_with_lab()
    task = await _card(
        agent,
        "tasks.item.create",
        {"program_id": program["id"], "title": "Lab report", "course_id": course["id"]},
    )
    assert task["target"] == "APS105H1"
    inbox = await _card(agent, "tasks.item.create", {"program_id": program["id"], "title": "Read"})
    assert "target" not in inbox
    renamed = await _card(
        agent, "academics.program.update", {"program_id": program["id"], "name": "BASc 2"}
    )
    assert renamed["target"] == "BASc"


async def test_a_task_to_delete_shows_what_it_is(agent: Agent):
    program, course, _ = await agent.course_with_lab()
    task = await agent.call(
        "POST",
        f"/programs/{program['id']}/tasks",
        json={
            "title": "Lab report",
            "course_id": course["id"],
            "due_date": "2026-12-12",
            "due_time": "18:00",
            "priority": "high",
        },
    )
    card = await _card(agent, "tasks.item.delete", {"task_id": task["id"]})
    assert card["target"] == "Lab report"
    assert card["changes"] == [
        {"field": "due_date", "after": "2026-12-12"},
        {"field": "due_time", "after": "18:00"},
        {"field": "priority", "after": "high"},
        {"field": "course", "after": "APS105H1"},
    ]


def test_every_delete_card_has_its_own_preview():
    """A delete's card says what it removes and what goes with it, which only the capability
    knows: every destructive capability Sem can call has its own preview."""
    missing = [
        name
        for name in sorted(registry.names())
        if (cap := registry.get(name)).effect == "destructive"
        and "agent" in cap.expose
        and cap.preview is None
    ]
    assert missing == []


async def test_a_course_to_delete_lists_its_terms_and_what_goes_with_it(agent: Agent):
    _, course, _ = await agent.course_with_lab()
    term = course["term_ids"][0]
    await agent.call(
        "POST",
        f"/courses/{course['id']}/sections:batch",
        json={"sections": [{"term_id": term, "type_code": "LEC", "section_code": "LEC0101",
                            "meetings": [{"weekday": 2, "start_time": "17:00",
                                          "end_time": "18:00", "location": "SF 1101"}]}]},
    )  # fmt: skip
    card = await _card(agent, "academics.course.delete", {"course_id": course["id"]})
    assert card["changes"] == [
        {"field": "terms", "before": ["Fall 2026"], "after": None},
        {"field": "term_usage", "after": [
            {"kind": "grading.assessments", "count": 1},
            {"kind": "schedule.sections", "count": 1},
            {"kind": "schedule.meetings", "count": 1},
        ]},
    ]  # fmt: skip
    [section] = (await agent.call("GET", f"/courses/{course['id']}/sections"))["items"]
    card = await _card(agent, "schedule.section.delete", {"section_id": section["id"]})
    assert card["changes"] == [
        {"field": "meetings", "after": [
            {"weekday": 2, "start_time": "17:00", "end_time": "18:00", "location": "SF 1101"}
        ]},
    ]  # fmt: skip


async def test_deleting_a_list_lists_the_to_dos_that_go_with_it(agent: Agent):
    program = await agent.program()
    pid = program["id"]
    errands = await agent.call("POST", f"/programs/{pid}/task-lists", json={"name": "Errands"})
    for title in ("Buy a calculator", "Print notes"):
        await agent.call(
            "POST", f"/programs/{pid}/tasks", json={"title": title, "list_id": errands["id"]}
        )
    args = {"list_id": errands["id"], "delete_tasks": True}
    card = await _card(agent, "tasks.list.delete", args)
    assert card["changes"] == [
        {"field": "delete_tasks", "after": True},
        {
            "field": "tasks",
            "before": ["Buy a calculator", "Print notes"],
            "after": None,
            "count": 2,
        },
    ]
    card = await _card(agent, "tasks.list.delete", {**args, "delete_tasks": False})
    assert card["changes"] == [{"field": "delete_tasks", "after": False}]


async def test_deleting_a_program_counts_what_goes_with_it(agent: Agent):
    program, _, _ = await agent.course_with_lab()
    pid = program["id"]
    errands = await agent.call("POST", f"/programs/{pid}/task-lists", json={"name": "Errands"})
    await agent.call("POST", f"/programs/{pid}/tasks", json={"title": "Buy a calculator",
                                                             "list_id": errands["id"]})  # fmt: skip
    await agent.call(
        "POST",
        f"/programs/{pid}/events",
        json={"title": "Career fair", "start_at": "2026-10-20T18:00:00Z",
              "end_at": "2026-10-20T20:00:00Z"},
    )  # fmt: skip
    await agent.call(
        "POST",
        "/agent/routines",
        json={"program_id": pid, "title": "Morning plan", "prompt": "Plan my day",
              "schedule": {"kind": "daily", "time": "08:00"}},
    )  # fmt: skip
    card = await _card(agent, "academics.program.delete", {"program_id": pid})
    [usage] = [c["after"] for c in card["changes"] if c["field"] == "term_usage"]
    assert usage == [
        {"kind": "grading.assessments", "count": 1},
        {"kind": "agent.routines", "count": 1},
        {"kind": "schedule.events", "count": 1},
        {"kind": "tasks.items", "count": 1},
        {"kind": "tasks.lists", "count": 1},
    ]
