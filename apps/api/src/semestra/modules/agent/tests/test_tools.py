"""Tools as the model gets them (M12 §3.2): schemas, search, arguments filled from the
conversation, checks before the card, and errors that say what was wrong."""

import dataclasses
import json
from typing import Any

import pytest
from pydantic import BaseModel, Field
from pydantic_ai import ModelRetry
from pydantic_ai.tools import ToolDefinition

from semestra.core.capability import Registry, capability, registry
from semestra.core.context import Ctx, system_ctx
from semestra.core.errors import AppError
from semestra.modules.agent import tools
from semestra.modules.agent.tests.conftest import (
    Agent,
    FakeModel,
    call,
    cards,
    finished,
    say,
)
from semestra.modules.lms.providers import BUILT_IN, get_provider


def _defs() -> list[ToolDefinition]:
    return [
        ToolDefinition(name=tools.tool_name(c.name), description=tools.description(c))
        for c in registry.list("agent")
    ]


def _search(*queries: str) -> list[str]:
    return tools.search(None, queries, _defs())  # pyright: ignore[reportArgumentType]


async def test_search_ranks_tools_by_what_the_words_mean(agent: Agent):
    del agent  # registers the modules
    assert "tasks__item__create" in _search("create task", "add todo")[:3]
    # What the announcements say, and the one tool named for them (what they change).
    assert set(_search("canvas announcements")[:2]) == {
        "lms__activity__list",
        "lms__announcement__find_changes",
    }
    assert set(_search("flagged announcements")[:2]) == {"lms__flag__set", "lms__flag__list"}
    assert _search("search canvas")[0] == "lms__content__search"
    # Stemming: "tasks" and "completed" find "task" and "complete".
    assert _search("completed tasks")[0] == "tasks__item__complete"
    assert _search("clash", "overlap")[0] == "schedule__conflict__list"
    # Words users say that once matched nothing useful.
    assert "tasks__item__create" in _search("remind me")[:3]
    assert "imports__session__create" in _search("import syllabus")[:3]
    assert "grading__gradebook__get" in _search("final grade needed")[:5]
    assert "lms__course__link__set" in _search("link canvas course")[:5]
    # Students name the platform, not "LMS": every built-in provider's name finds the LMS tools.
    for kind in BUILT_IN:
        name = get_provider(kind).display_name.lower()
        found = _search(name)
        assert found
        assert all(n.startswith("lms__") for n in found)
        assert _search(f"{name} grades")[0].startswith("lms__")
        assert _search(f"search {name}")[0] == "lms__content__search"
    assert len(_search("delete")) == tools.SEARCH_LIMIT
    with pytest.raises(ModelRetry):
        _search("成绩")


def _keywords(node: Any, *, properties: bool = False) -> list[tuple[str, Any]]:
    """Every schema keyword with its value (not field names under `properties`)."""
    if isinstance(node, list):
        return [kv for v in node for kv in _keywords(v)]  # pyright: ignore[reportUnknownVariableType]
    if not isinstance(node, dict):
        return []
    out: list[tuple[str, Any]] = []
    for key, value in node.items():  # pyright: ignore[reportUnknownVariableType]
        if not properties:
            out.append((key, value))
        out += _keywords(value, properties=not properties and key == "properties")
    return out


async def test_schemas_leave_out_noise_and_the_program_is_optional(agent: Agent):
    del agent
    for cap in registry.list("agent"):
        found = _keywords(tools.input_schema(cap))
        keys = {k for k, _ in found}
        assert not keys & {"title", "discriminator"}, cap.name
        assert ("default", None) not in found, cap.name
        assert ("minLength", 1) not in found, cap.name
        assert not any(k == "maxLength" and 64 <= v < 1000 for k, v in found), cap.name
    # Free text keeps its bound: one too-long note would fail a whole batch.
    notes = tools.input_schema(registry.get("tasks.item.create"))["properties"]["notes"]
    assert any(k == "maxLength" and v >= 1000 for k, v in _keywords(notes))
    schema = tools.input_schema(registry.get("calendar.occurrence.list"))
    assert "program_id" not in schema.get("required", [])
    assert schema["properties"]["program_id"]["description"].endswith(
        "Leave it out for the Program the user is in."
    )
    # A field named `title` is a field, not a schema title.
    assert "title" in tools.input_schema(registry.get("tasks.item.create"))["properties"]


def _open_objects(node: Any, path: str) -> list[str]:
    """Objects with named properties that do not say nothing else is allowed."""
    if isinstance(node, list):
        return [p for v in node for p in _open_objects(v, path)]  # pyright: ignore[reportUnknownVariableType]
    if not isinstance(node, dict):
        return []
    here = [path] if "properties" in node and node.get("additionalProperties") is not False else []  # pyright: ignore[reportUnknownMemberType]
    return here + [p for k, v in node.items() for p in _open_objects(v, f"{path}.{k}")]  # pyright: ignore[reportUnknownVariableType]


async def test_schemas_are_closed_and_offer_nothing_that_is_only_for_the_app(agent: Agent):
    """An unknown argument is refused (`core.capability`), so every schema says so."""
    del agent
    for surface in ("agent", "mcp"):
        for cap in registry.list(surface):
            schema = tools.input_schema(cap, surface)
            assert _open_objects(schema, cap.name) == []
            assert "x-only-on" not in json.dumps(schema), cap.name


async def test_what_the_app_only_sends_is_refused_from_an_agent(agent: Agent):
    program = await agent.program()
    me = await agent.call("GET", "/account/me")
    async with system_ctx(agent.app.state, me["id"]) as ctx:
        cap = registry.get("imports.session.create")
        args: dict[str, Any] = {
            "program_id": program["id"],
            "source_kind": "text",
            "text": "Midterm on Oct 9",
            "target": {"kind": "term"},
        }
        await registry.validate(ctx, cap, args, "mcp")
        for wrong, loc in (
            ({"upload_ids": ["x"]}, ["upload_ids"]),
            ({"target": {"kind": "term", "start_date": "2026-09-01"}}, ["target", "start_date"]),
            ({"source_kind": "paste"}, ["source_kind"]),
            ({"attachment_ids": ["x"]}, ["attachment_ids"]),
        ):
            with pytest.raises(AppError) as err:
                await registry.validate(ctx, cap, {**args, **wrong}, "mcp")
            assert [e["loc"] for e in err.value.params["errors"]] == [loc]
        # Sem has the conversation's attachments.
        await registry.validate(ctx, cap, {**args, "attachment_ids": ["x"]}, "agent")
        # The app sends all of it.
        await registry.validate(ctx, cap, {**args, "upload_ids": ["x"]}, "http")


async def test_schemas_are_built_once_and_handed_out_as_copies(
    agent: Agent, monkeypatch: pytest.MonkeyPatch
):
    del agent
    cap = registry.get("tasks.item.create")
    first = tools.input_schema(cap)
    first["properties"].clear()
    assert "title" in tools.input_schema(cap)["properties"]
    # A capability replaced in place gets its own schema.
    narrower = dataclasses.replace(cap, summary="Replaced.")
    monkeypatch.setitem(registry._items, cap.name, narrower)  # pyright: ignore[reportPrivateUsage]
    assert tools.description(narrower).startswith("Replaced.")
    assert not tools.description(cap).startswith("Replaced.")


async def test_schemas_are_rebuilt_when_the_registry_changes(
    agent: Agent, monkeypatch: pytest.MonkeyPatch
):
    del agent
    cap = registry.get("tasks.item.create")
    assert "From" not in tools.input_schema(cap)["properties"]["title"]["description"]
    assert tools.for_model("see demo.thing.get") == "see demo.thing.get"
    # What a registry setter does: change what schemas read, then bump the generation.
    monkeypatch.setitem(registry._id_sources, "title", "tasks.item.find")  # pyright: ignore[reportPrivateUsage]
    monkeypatch.setitem(registry._items, "demo.thing.get", cap)  # pyright: ignore[reportPrivateUsage]
    monkeypatch.setattr(registry, "_generation", registry.generation + 1)
    title = tools.input_schema(cap)["properties"]["title"]["description"]
    assert title.endswith("From tasks__item__find.")
    assert tools.for_model("see demo.thing.get") == "see demo__thing__get"


def _undescribed(node: Any, path: str) -> list[str]:
    if isinstance(node, list):
        return [m for v in node for m in _undescribed(v, path)]  # pyright: ignore[reportUnknownVariableType]
    if not isinstance(node, dict):
        return []
    out: list[str] = []
    for key, value in node.items():  # pyright: ignore[reportUnknownVariableType]
        if key == "properties":
            for name, prop in value.items():  # pyright: ignore[reportUnknownVariableType]
                if not prop.get("description"):
                    out.append(f"{path}.{name}")
                out += _undescribed(prop, f"{path}.{name}")
        elif isinstance(value, (dict, list)):
            out += _undescribed(value, path)
    return out


async def test_every_field_the_model_fills_has_a_description(agent: Agent):
    del agent
    missing = [
        m for c in registry.list("agent") for m in _undescribed(tools.input_schema(c), c.name)
    ]
    assert missing == []


async def test_no_core_tool_is_cut_off_by_the_limit(agent: Agent):
    del agent
    assert len([c for c in registry.list("agent") if c.agent_core]) <= tools.CORE_LIMIT


async def test_id_fields_say_which_tool_gives_the_id(agent: Agent):
    del agent
    props = tools.input_schema(registry.get("grading.assessment.update"))["properties"]
    assert props["assessment_id"]["description"].endswith("From grading__assessment__find.")
    assert props["category_id"]["description"].endswith("From grading__gradebook__get.")
    # Not on the tool the id comes from, and not when the text already names a tool.
    find = tools.input_schema(registry.get("academics.course.find"))["properties"]
    assert "From" not in find["query"]["description"]
    item = tools.input_schema(registry.get("files.document.read"))["properties"]["item_id"]
    assert item["description"].count("files__item__list") == 1


async def test_mcp_clients_are_not_told_about_a_program_they_are_not_in(agent: Agent):
    del agent
    cap = registry.get("calendar.occurrence.list")
    note = tools.input_schema(cap, "mcp")["properties"]["program_id"]["description"]
    assert note.endswith(
        "Leave it out when the user has only one Program; else from academics__program__list."
    )


async def test_untrusted_results_say_so_in_the_description(agent: Agent):
    del agent
    flagged = {c.name for c in registry.list("agent") if c.untrusted}
    assert {"lms.content.read", "files.document.search", "agent.attachment.read"} <= flagged
    assert tools.UNTRUSTED_NOTE in tools.description(registry.get("lms.content.read"))
    assert tools.UNTRUSTED_NOTE not in tools.description(registry.get("tasks.item.create"))


async def test_the_program_is_filled_in_from_where_the_user_is(agent: Agent, model: FakeModel):
    program, _, _ = await agent.course_with_lab()
    other = await agent.program()
    session = await agent.session({"program_id": other["id"]})
    model.then(call("academics.term.list", {}), say("No terms."))
    events = await agent.send(session["id"], "my terms?")
    [result] = finished(events)
    assert result["status"] == "executed"
    # The page's Program, not the other one.
    assert '"items":[]' in str(model.results(-1)[0].content)
    session = await agent.session({"program_id": program["id"]})
    model.then(call("academics.term.list", {}), say("Fall."))
    await agent.send(session["id"], "my terms?")
    assert "Fall 2026" in str(model.results(-1)[0].content)


async def test_errors_name_the_wrong_id_and_the_limit(agent: Agent, model: FakeModel):
    _, _, lab = await agent.course_with_lab()
    session = await agent.session()
    model.then(call("grading.gradebook.get", {"course_id": "nope"}), say("Not found."))
    await agent.send(session["id"], "grades?")
    error = json.loads(str(model.results(-1)[0].content))["error"]
    assert error["code"] == "common.not_found"
    assert error["params"] == {"kind": "course", "id": "nope"}
    assert "find or list tool" in error["hint"]  # the next step, for the model
    model.then(
        call("grading.assessment.update", {"assessment_id": lab["id"], "score_percentage": -5}),
        say("Invalid."),
    )
    await agent.send(session["id"], "-5")
    [err] = json.loads(str(model.results(-1)[-1].content))["error"]["params"]["errors"]
    assert err["loc"] == ["score_percentage"]
    assert err["ctx"] == {"ge": 0}
    assert "greater than or equal to 0" in err["msg"]


class _Echo(BaseModel):
    text: str = Field(description="Text")


async def test_a_check_refuses_the_input_before_anything_runs(agent: Agent):
    reg = Registry()
    ran: list[str] = []

    async def no_shouting(ctx: Ctx, inp: _Echo) -> None:
        del ctx
        if inp.text.isupper():
            raise AppError("test.shouting", 422)

    @capability(
        name="test.echo.say",
        summary="Echo.",
        description="Test.",
        effect="write",
        check=no_shouting,
        target=reg,
    )
    async def echo(ctx: Ctx, inp: _Echo) -> _Echo:
        del ctx
        ran.append(inp.text)
        return inp

    me = (await agent.call("GET", "/account/me"))["id"]
    async with system_ctx(agent.app.state, me) as ctx:
        with pytest.raises(AppError) as exc:
            await reg.invoke(ctx, "test.echo.say", {"text": "HI"}, "agent")
        assert exc.value.code == "test.shouting"
        assert ran == []
        await reg.invoke(ctx, "test.echo.say", {"text": "hi"}, "agent")
        assert ran == ["hi"]


async def _two_programs(agent: Agent) -> tuple[str, str]:
    first, _, _ = await agent.course_with_lab()
    return first["id"], (await agent.program())["id"]


async def _titles(agent: Agent, program_id: str) -> list[str]:
    items = (await agent.call("GET", f"/programs/{program_id}/tasks"))["items"]
    return [t["title"] for t in items]


async def test_the_card_keeps_the_program_it_was_proposed_in(agent: Agent, model: FakeModel):
    here, other = await _two_programs(agent)
    session = await agent.session({"program_id": here})
    model.then(call("tasks.item.create", {"title": "Read ch. 3"}))
    [proposal] = cards(await agent.send(session["id"], "remind me"))
    assert proposal["args"]["program_id"] == here
    model.then(say("Added."))
    await agent.decide(session["id"], proposal["id"])
    assert await _titles(agent, here) == ["Read ch. 3"]
    assert await _titles(agent, other) == []
    # Filling in the Program is not an edit of the model's call.
    assert "changed the arguments" not in str(model.results(-1)[0].content)


async def test_an_edited_card_keeps_its_program(agent: Agent, model: FakeModel):
    here, _ = await _two_programs(agent)
    session = await agent.session({"program_id": here})
    model.then(call("tasks.item.create", {"title": "Read ch. 3"}))
    [proposal] = cards(await agent.send(session["id"], "remind me"))
    model.then(say("Added."))
    edited = {**proposal["args"], "title": "Read ch. 4"}
    await agent.decide(session["id"], proposal["id"], "edit", args=edited)
    assert await _titles(agent, here) == ["Read ch. 4"]
    assert "changed the arguments" in str(model.results(-1)[0].content)


async def test_a_check_refuses_before_the_card(
    agent: Agent, model: FakeModel, monkeypatch: pytest.MonkeyPatch
):
    async def no_reading(ctx: Ctx, inp: Any) -> None:
        del ctx
        if "Read" in inp.title:
            raise AppError("test.no_reading", 422)

    cap = registry.get("tasks.item.create")
    monkeypatch.setitem(registry._items, cap.name, dataclasses.replace(cap, check=no_reading))  # pyright: ignore[reportPrivateUsage]
    here, _ = await _two_programs(agent)
    session = await agent.session({"program_id": here})
    model.then(call("tasks.item.create", {"title": "Read ch. 3"}), say("Not allowed."))
    events = await agent.send(session["id"], "remind me")
    assert cards(events) == []
    error = json.loads(str(model.results(-1)[0].content))["error"]
    assert error["code"] == "test.no_reading"
    assert await _titles(agent, here) == []
