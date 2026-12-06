"""Editing a sent message (M12 实现说明): the later conversation is dropped and answered again."""

from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi import FastAPI

from semestra.core.context import SyncCtx
from semestra.modules.agent import attachment_context
from semestra.modules.agent.models import AgentMessage
from semestra.modules.agent.tests.conftest import Agent, FakeModel, call, events_named, say
from semestra.modules.files.tests.conftest import make_pdf


def edit_url(session_id: str, message_id: str) -> str:
    return f"/agent/sessions/{session_id}/messages/{message_id}:edit"


async def test_editing_drops_what_came_after_and_answers_again(agent: Agent, model: FakeModel):
    _, _, lab = await agent.course_with_lab()
    session = await agent.session()
    model.then(say("Hello!"))
    await agent.send(session["id"], "hi")
    model.then(
        call("grading.assessment.update", {"assessment_id": lab["id"], "score_percentage": 50})
    )
    [proposal] = events_named(await agent.send(session["id"], "50 on lab 3"), "proposal")
    first = (await agent.detail(session["id"]))["messages"][0]

    model.then(say("Hello again."))
    events = await agent.stream(edit_url(session["id"], first["id"]), {"text": "hello there"})

    assert "".join(d["text"] for d in events_named(events, "text_delta")) == "Hello again."
    # The model saw only the edited message.
    [prompt] = model.prompts(-1)
    assert prompt[-1] == "hello there"

    detail = await agent.detail(session["id"])
    assert [m["role"] for m in detail["messages"]] == ["user", "assistant"]
    assert detail["messages"][0]["id"] == first["id"]
    assert detail["messages"][0]["content"] == [{"type": "text", "text": "hello there"}]
    assert proposal["id"] not in {p["id"] for p in detail["proposals"]}
    assert detail["proposals"] == []


async def test_only_the_users_own_messages_can_be_edited(agent: Agent, model: FakeModel):
    session = await agent.session()
    model.then(say("Hello!"))
    await agent.send(session["id"], "hi")
    user, answer = (await agent.detail(session["id"]))["messages"]

    out = await agent.stream(edit_url(session["id"], answer["id"]), {"text": "x"}, status=404)
    assert out[0][1]["error"]["code"] == "common.not_found"
    out = await agent.stream(edit_url(session["id"], user["id"]), {"text": "  "}, status=422)
    assert out[0][1]["error"]["code"] == "common.validation"

    other = await agent.session()
    out = await agent.stream(edit_url(other["id"], user["id"]), {"text": "x"}, status=404)
    assert out[0][1]["error"]["code"] == "common.not_found"
    assert len((await agent.detail(session["id"]))["messages"]) == 2


async def test_editing_keeps_the_skill_and_forgets_a_stale_summary(
    app: FastAPI, agent: Agent, model: FakeModel
):
    session = await agent.session()
    user_id = (await agent.call("GET", "/account/me"))["id"]
    from semestra.modules.agent import service
    from semestra.modules.agent.runtime import agent_ctx

    def write(ctx: SyncCtx) -> AgentMessage:
        row = service.get_session_row(ctx, session["id"])
        first = service.add_message(
            ctx,
            row,
            "user",
            [{"type": "skill", "name": "s", "title": {"en": "S"}, "body": "do it"}],
        )
        answer = service.add_message(ctx, row, "assistant", [{"type": "text", "text": "ok"}])
        ctx.db.flush()
        row.state = {"summary": "old", "summarized_until": answer.id}
        return first

    async with agent_ctx(app.state, user_id, scope=None) as ctx:
        first = await ctx.run(write)
        await ctx.db.commit()
        first_id = first.id

    model.then(say("Done."))
    await agent.stream(edit_url(session["id"], first_id), {"text": "for APS105"})

    detail = await agent.detail(session["id"])
    assert [b["type"] for b in detail["messages"][0]["content"]] == ["skill", "text"]
    async with agent_ctx(app.state, user_id, scope=None) as ctx:
        state = (await ctx.run(service.get_session_row, session["id"])).state
    assert "summary" not in state
    assert "summarized_until" not in state


async def test_writes_already_done_in_dropped_turns_are_told_to_the_model(
    agent: Agent, model: FakeModel
):
    _, course, lab = await agent.course_with_lab()
    session = await agent.session()
    args = {"assessment_id": lab["id"], "score_percentage": 50}
    model.then(call("grading.assessment.update", args))
    [proposal] = events_named(await agent.send(session["id"], "50 on lab 3"), "proposal")
    model.then(say("Saved."))
    await agent.decide(session["id"], proposal["id"])
    first = (await agent.detail(session["id"]))["messages"][0]

    model.then(say("Done before."))
    await agent.stream(edit_url(session["id"], first["id"]), {"text": "55 on lab 3"})

    [user] = model.prompts(-1)
    texts = [p for p in user if isinstance(p, str)]
    note = next(t for t in texts if "Already done" in t)
    assert "grading.assessment.update" in note
    assert lab["id"] in note
    # The data stays as it was changed; the visible text is only what the user typed.
    after = await agent.call("GET", f"/courses/{course['id']}/assessments")
    assert after["items"][0]["score_percentage"] == 50
    detail = await agent.detail(session["id"])
    assert [b["type"] for b in detail["messages"][0]["content"]] == ["text", "note"]


async def test_attachments_of_dropped_messages_are_deleted(agent: Agent, model: FakeModel):
    session = await agent.session()

    async def upload(name: str) -> dict[str, Any]:
        return await agent.call(
            "POST",
            "/agent/attachments",
            data={"session_id": session["id"]},
            files={"file": (name, b"some notes", "text/plain")},
        )

    kept, dropped, unsent = await upload("a.txt"), await upload("b.txt"), await upload("c.txt")
    model.then(say("One."), say("Two."), say("Again."))
    await agent.send(session["id"], "first", attachment_ids=[kept["id"]])
    await agent.send(session["id"], "second", attachment_ids=[dropped["id"]])
    first = (await agent.detail(session["id"]))["messages"][0]

    await agent.stream(edit_url(session["id"], first["id"]), {"text": "first again"})

    ids = {a["id"] for a in (await agent.detail(session["id"]))["attachments"]}
    assert ids == {kept["id"], unsent["id"]}
    usage = await agent.call("GET", "/storage/usage")
    assert usage["by_module"]["agent"] == 2 * len(b"some notes")


async def test_references_reach_the_model_and_editing_replaces_them(agent: Agent, model: FakeModel):
    program, course, _ = await agent.course_with_lab()
    [term] = (await agent.call("GET", f"/programs/{program['id']}/terms"))["items"]
    session = await agent.session()

    model.then(say("Sure."))
    ref = {"kind": "course", "id": course["id"], "label": "APS105H1"}
    # A course that is gone (or never was the user's) is left out; the message still goes.
    gone = {"kind": "course", "id": "nope", "label": "Gone"}
    await agent.send(session["id"], "how is @APS105H1 going", references=[ref, ref, gone])
    assert model.prompts(-1)[-1][1:] == [
        "how is @APS105H1 going",
        f'["@APS105H1" in the message is the course with id {course["id"]}]',
    ]
    first = (await agent.detail(session["id"]))["messages"][0]
    assert first["content"][1:] == [{"type": "reference", **ref}]

    model.then(say("Sure."))
    term_ref = {"kind": "term", "id": term["id"], "label": "Fall 2026"}
    await agent.stream(
        edit_url(session["id"], first["id"]), {"text": "and @Fall 2026?", "references": [term_ref]}
    )
    edited = (await agent.detail(session["id"]))["messages"][0]
    assert edited["content"] == [
        {"type": "text", "text": "and @Fall 2026?"},
        {"type": "reference", **term_ref},
    ]


async def test_files_picked_with_at_reach_the_model(
    agent: Agent,
    model: FakeModel,
    run_jobs: Callable[[], Awaitable[None]],
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(attachment_context, "FULL_TEXT_CHARS", 1000)
    _, course, _ = await agent.course_with_lab()

    async def upload(name: str, pages: list[str]) -> dict[str, Any]:
        r = await agent.client.post(
            f"/courses/{course['id']}/files",
            files=[("files", (name, make_pdf(pages), "application/pdf"))],
        )
        assert r.status_code == 200, r.text
        return r.json()["items"][0]

    small = await upload("syllabus.pdf", ["Late work loses 10% a day."])
    big = await upload("notes.pdf", [f"# Week {n}\n" + "lorem ipsum " * 60 for n in range(1, 20)])
    third = await upload("extra.pdf", ["Extra reading list for the whole term."])
    await run_jobs()
    session = await agent.session()
    model.then(say("Sure."))
    refs = [
        {"kind": "file", "id": small["id"], "label": "syllabus.pdf"},
        {"kind": "file", "id": big["id"], "label": "notes.pdf"},
        {"kind": "file", "id": third["id"], "label": "extra.pdf"},
    ]
    # The first two take the message's text budget: the third gives only how to read it.
    monkeypatch.setattr(attachment_context, "MESSAGE_TEXT_CHARS", 200)
    await agent.send(session["id"], "@syllabus.pdf @notes.pdf @extra.pdf", references=refs)

    first = "\n".join(p for p in model.prompts(0)[0] if isinstance(p, str))
    assert f"course file with id {small['id']}" in first
    assert "Late work loses 10% a day." in first
    assert "--- page 2 ---" in first
    assert "--- page 3 ---" not in first
    assert "agent__attachment__read" in first
    assert "Week 7" in first  # its outline
    assert "None of its 1 pages are shown" in first
    assert "Extra reading list" not in first

    # Kept as it was when sent: deleting the course file changes nothing in the conversation.
    await agent.call("DELETE", f"/files/{small['id']}")
    model.then(say("Ok."))
    await agent.send(session["id"], "thanks")
    again = "\n".join(p for p in model.prompts(1)[0] if isinstance(p, str))
    assert again.startswith(first.split("[Sent")[0])
    assert "Late work loses 10% a day." in again


async def test_a_file_picked_again_is_stored_once_and_counted(
    agent: Agent, model: FakeModel, run_jobs: Callable[[], Awaitable[None]]
):
    _, course, _ = await agent.course_with_lab()
    r = await agent.client.post(
        f"/courses/{course['id']}/files",
        files=[
            ("files", ("notes.pdf", make_pdf(["Late work loses 10% a day."]), "application/pdf"))
        ],
    )
    item = r.json()["items"][0]
    await run_jobs()
    session = await agent.session()
    ref = {"kind": "file", "id": item["id"], "label": "notes.pdf"}
    before = (await agent.call("GET", "/files-usage"))["used_bytes"]
    for text in ("read @notes.pdf", "and again @notes.pdf"):
        model.then(say("Sure."))
        await agent.send(session["id"], text, references=[ref])
        # Its text counts towards the quota, once per conversation.
        used = (await agent.call("GET", "/files-usage"))["used_bytes"]
        assert used - before == len("Late work loses 10% a day.")
    detail = await agent.detail(session["id"])
    [kept] = detail["attachments"]
    blocks = [b for m in detail["messages"] for b in m["content"] if b["type"] == "reference"]
    assert [b["attachment_id"] for b in blocks] == [kept["id"], kept["id"]]


async def test_a_deleted_file_takes_its_conversation_in_the_preview_along(agent: Agent):
    _, course, _ = await agent.course_with_lab()
    r = await agent.client.post(
        f"/courses/{course['id']}/files",
        files=[("files", ("notes.pdf", make_pdf(["x"]), "application/pdf"))],
    )
    item = r.json()["items"][0]
    key = f"assistant.file_session.{item['id']}"
    await agent.call("PUT", f"/me/ui-state/{key}", json={"value": "s1"})
    await agent.call(
        "POST", f"/courses/{course['id']}/files:delete", json={"item_ids": [item["id"]]}
    )
    left = await agent.call("POST", "/me/ui-state:get", json={"keys": [key]})
    assert left["items"] == {}


async def test_a_file_without_text_says_why(agent: Agent, model: FakeModel):
    _, course, _ = await agent.course_with_lab()
    r = await agent.client.post(
        f"/courses/{course['id']}/files",
        files=[("files", ("notes.pdf", make_pdf(["x"]), "application/pdf"))],
    )
    item = r.json()["items"][0]
    session = await agent.session()
    model.then(say("Sure."))
    ref = {"kind": "file", "id": item["id"], "label": "notes.pdf"}
    await agent.send(session["id"], "read @notes.pdf", references=[ref])
    assert "was not ready when the message was sent" in str(model.prompts(0)[0])


async def test_an_edit_keeps_a_skill_that_is_no_longer_available(
    app: FastAPI, agent: Agent, model: FakeModel
):
    session = await agent.session()
    user_id = (await agent.call("GET", "/account/me"))["id"]
    from semestra.modules.agent import service
    from semestra.modules.agent.runtime import agent_ctx

    old = {"type": "skill", "name": "gone", "title": {"en": "Gone"}, "label": "Gone", "body": "x"}

    def write(ctx: SyncCtx) -> AgentMessage:
        row = service.get_session_row(ctx, session["id"])
        return service.add_message(ctx, row, "user", [old, {"type": "text", "text": "/Gone a"}])

    async with agent_ctx(app.state, user_id, scope=None) as ctx:
        first = await ctx.run(write)
        await ctx.db.commit()
        first_id = first.id

    model.then(say("Done."))
    skill = {"kind": "skill", "id": "gone", "label": "Gone"}
    await agent.stream(
        edit_url(session["id"], first_id), {"text": "/Gone b", "references": [skill]}
    )
    content = (await agent.detail(session["id"]))["messages"][0]["content"]
    assert content[0]["name"] == "gone"
    assert content[1] == {"type": "text", "text": "/Gone b"}
