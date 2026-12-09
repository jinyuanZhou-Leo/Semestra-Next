"""What the assistant sends a real provider (Anthropic, through respx): finding a tool must not
change the tool list, or the provider's prompt cache misses (M12 §4.2); and what it records of
the provider's answer."""

import json
from typing import Any

import respx
from fastapi import FastAPI
from httpx import Response
from sqlalchemy import select

from semestra.modules.agent import runtime
from semestra.modules.agent.tests.conftest import Agent
from semestra.modules.ai import catalog
from semestra.modules.ai.adapters import base
from semestra.modules.ai.models import AiUsageEvent
from semestra.modules.ai.tests.conftest import (
    ANTHROPIC,
    ANTHROPIC_KEY,
    OPENAI,
    OPENAI_KEY,
    models_ok,
)
from semestra.testing import direct_session

FRESH = {"input_tokens": 100, "output_tokens": 0}


def _sse(*blocks: dict[str, Any], stop: str, usage: dict[str, int] = FRESH) -> Response:
    events: list[dict[str, Any]] = [
        {
            "type": "message_start",
            "message": {
                "id": "msg_1",
                "type": "message",
                "role": "assistant",
                "content": [],
                "model": "claude-sonnet-5-5",
                "usage": usage,
            },
        }
    ]
    for i, block in enumerate(blocks):
        if block["type"] == "text":
            events += [
                {
                    "type": "content_block_start",
                    "index": i,
                    "content_block": {"type": "text", "text": ""},
                },
                {
                    "type": "content_block_delta",
                    "index": i,
                    "delta": {"type": "text_delta", "text": block["text"]},
                },
            ]
        else:
            events += [
                {
                    "type": "content_block_start",
                    "index": i,
                    "content_block": {
                        "type": "tool_use",
                        "id": block["id"],
                        "name": block["name"],
                        "input": {},
                    },
                },
                {
                    "type": "content_block_delta",
                    "index": i,
                    "delta": {
                        "type": "input_json_delta",
                        "partial_json": json.dumps(block["input"]),
                    },
                },
            ]
        events.append({"type": "content_block_stop", "index": i})
    events += [
        {"type": "message_delta", "delta": {"stop_reason": stop}, "usage": {"output_tokens": 5}},
        {"type": "message_stop"},
    ]
    body = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)
    return Response(200, text=body, headers={"content-type": "text/event-stream"})


async def test_finding_a_tool_keeps_the_anthropic_tool_list(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        models_ok(mock)  # pyright: ignore[reportArgumentType]
        await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "anthropic", "display_name": "Anthropic", "api_key": ANTHROPIC_KEY},
        )
        search = {
            "type": "tool_use",
            "id": "toolu_1",
            "name": "search_tools",
            "input": {"queries": ["schedule section list"]},
        }
        route = mock.post(f"{ANTHROPIC}/v1/messages").mock(
            side_effect=[
                _sse(search, stop="tool_use"),
                _sse({"type": "text", "text": "Found it."}, stop="end_turn"),
            ]
        )
        session = await agent.session()
        events = await agent.send(session["id"], "show my meetings")

    assert [n for n, _ in events if n == "error"] == []
    first, second = (json.loads(c.request.content) for c in route.calls)
    sections = next(t for t in first["tools"] if t["name"] == "schedule__section__list")
    assert sections.get("defer_loading") is True
    assert second["tools"] == first["tools"]
    assert second["system"] == first["system"]


async def test_usage_rows_name_the_conversation_and_the_cache_writes(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    """Hit rate and cost per conversation, and what caching cost: the provider's cache writes are
    billed above the input price, one-hour writes higher again."""
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    usage = {
        "input_tokens": 100,
        "cache_read_input_tokens": 3000,
        "cache_creation_input_tokens": 900,
        "cache_creation": {"ephemeral_5m_input_tokens": 0, "ephemeral_1h_input_tokens": 900},
        "output_tokens": 0,
    }
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        models_ok(mock)  # pyright: ignore[reportArgumentType]
        await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "anthropic", "display_name": "Anthropic", "api_key": ANTHROPIC_KEY},
        )
        mock.post(f"{ANTHROPIC}/v1/messages").mock(
            return_value=_sse({"type": "text", "text": "Hi."}, stop="end_turn", usage=usage)
        )
        session = await agent.session()
        await agent.send(session["id"], "hello")
    await app.state.ai.drain()

    with direct_session(app) as db:
        row = db.scalars(select(AiUsageEvent).where(AiUsageEvent.purpose == "chat")).one()
    assert row.source_ref == session["id"]
    assert (row.input_tokens, row.cached_tokens, row.cache_write_tokens) == (4000, 3000, 900)
    model = row.model
    assert row.cost_usd_estimate == catalog.estimate_cost(
        "anthropic",
        None,
        model,
        4000,
        row.output_tokens,
        3000,
        900,
        cache_write_1h_tokens=900,
        at=row.created_at,
    )
    assert row.cost_usd_estimate != catalog.estimate_cost(
        "anthropic", None, model, 4000, row.output_tokens, 3000, 900, at=row.created_at
    )


def _openai_sse(text: str) -> Response:
    head = {"id": "c1", "object": "chat.completion.chunk", "created": 0, "model": "gpt-5"}
    chunks = [
        {**head, "choices": [{"index": 0, "delta": {"role": "assistant", "content": text}}]},
        {
            **head,
            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
        },
    ]
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    return Response(200, text=body, headers={"content-type": "text/event-stream"})


async def test_the_chat_cache_lasts_as_long_as_the_provider_is_set_to(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    """The provider's default (5 minutes) unless the user set the Anthropic provider to an hour:
    an hour costs more to write and saves only when they come back 5 to 60 minutes later."""
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    ttls: list[set[str]] = []
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        models_ok(mock)  # pyright: ignore[reportArgumentType]
        provider = await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "anthropic", "display_name": "Anthropic", "api_key": ANTHROPIC_KEY},
        )
        route = mock.post(f"{ANTHROPIC}/v1/messages").mock(
            return_value=_sse({"type": "text", "text": "Hi."}, stop="end_turn")
        )
        for choice in (None, "1h"):
            if choice:
                await agent.call(
                    "PATCH", f"/ai/providers/{provider['id']}", json={"prompt_cache": choice}
                )
            session = await agent.session()
            await agent.send(session["id"], "hello")
            sent = json.loads(route.calls[-1].request.content)
            blocks = [sent, *sent["tools"], *sent["system"]]
            ttls.append(
                {b["cache_control"].get("ttl", "5m") for b in blocks if "cache_control" in b}
            )

    assert ttls == [{"5m"}, {"1h"}]


async def test_a_users_conversations_share_one_openai_cache_key(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    """OpenAI routes by the key: a new conversation finds what the user's last one cached."""
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        models_ok(mock)  # pyright: ignore[reportArgumentType]
        await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "openai", "display_name": "OpenAI", "api_key": OPENAI_KEY},
        )
        route = mock.post(f"{OPENAI}/chat/completions").mock(
            side_effect=lambda _: _openai_sse("Hi.")
        )
        for _ in range(2):
            session = await agent.session()
            await agent.send(session["id"], "hello")

    keys = {json.loads(c.request.content)["prompt_cache_key"] for c in route.calls}
    assert len(route.calls) == 2
    assert len(keys) == 1


async def test_a_conversation_answers_with_the_model_picked_for_it(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    """The model picked in the input box is used for that conversation only; going back to the
    default follows the AI settings again."""
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        provider = await _anthropic_listing(agent, mock, "claude-sonnet-5-5", "claude-haiku-5-5")
        route = mock.post(f"{ANTHROPIC}/v1/messages").mock(
            side_effect=lambda _: _sse({"type": "text", "text": "Hi."}, stop="end_turn")
        )
        picked = {"provider_id": provider["id"], "model": "claude-haiku-5-5"}
        session = await agent.call("POST", "/agent/sessions", json={"model": picked})
        assert session["model"] == picked
        other = await agent.session()
        await agent.send(session["id"], "hello")
        await agent.send(other["id"], "hello")
        await agent.call("PATCH", f"/agent/sessions/{session['id']}", json={"model": None})
        await agent.send(session["id"], "again")

    sent = [json.loads(c.request.content)["model"] for c in route.calls]
    default = catalog.default_model("anthropic", "chat")
    assert sent == ["claude-haiku-5-5", default, default]


async def _anthropic_listing(agent: Agent, mock: respx.MockRouter, *models: str) -> dict[str, Any]:
    """An Anthropic provider whose model list is `models`."""
    models_ok(mock)  # pyright: ignore[reportArgumentType]
    mock.get(f"{ANTHROPIC}/v1/models").mock(
        return_value=Response(200, json={"data": [{"id": m} for m in models]})
    )
    return await agent.call(
        "POST",
        "/ai/providers",
        json={"kind": "anthropic", "display_name": "Anthropic", "api_key": ANTHROPIC_KEY},
    )


async def test_a_picked_model_does_not_take_the_settings_parameters(
    agent: Agent, app: FastAPI, monkeypatch: Any
):
    """The AI settings' parameters were set for their own model: another model answers with its
    provider's defaults, and the settings' model picked by name keeps them."""
    monkeypatch.setattr(base, "RETRY_BASE_SECONDS", 0)
    app.state.agent.chat_model = runtime._chat_model  # pyright: ignore[reportPrivateUsage]
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        provider = await _anthropic_listing(agent, mock, "claude-sonnet-5-5", "claude-haiku-5-5")
        await agent.call(
            "PUT",
            "/ai/assignments",
            json={
                "purpose": "chat",
                "provider_id": provider["id"],
                "model": "claude-sonnet-5-5",
                "params": {"max_tokens": 1000},
            },
        )
        route = mock.post(f"{ANTHROPIC}/v1/messages").mock(
            side_effect=lambda _: _sse({"type": "text", "text": "Hi."}, stop="end_turn")
        )
        for model in ("claude-sonnet-5-5", "claude-haiku-5-5"):
            session = await agent.call(
                "POST",
                "/agent/sessions",
                json={"model": {"provider_id": provider["id"], "model": model}},
            )
            await agent.send(session["id"], "hello")

    bodies = [json.loads(c.request.content) for c in route.calls]
    assert [(b["model"], b["max_tokens"] == 1000) for b in bodies] == [
        ("claude-sonnet-5-5", True),
        ("claude-haiku-5-5", False),
    ]


async def test_a_model_the_provider_does_not_list_cannot_be_picked(agent: Agent):
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        provider = await _anthropic_listing(agent, mock, "claude-sonnet-5-5")
        picked = {"provider_id": provider["id"], "model": "claude-imaginary"}
        await agent.call("POST", "/agent/sessions", 422, json={"model": picked})
        session = await agent.session()
        await agent.call("PATCH", f"/agent/sessions/{session['id']}", 422, json={"model": picked})


async def test_a_model_that_cannot_chat_cannot_be_picked(agent: Agent):
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as mock:
        models_ok(mock)  # pyright: ignore[reportArgumentType]
        mock.get(f"{OPENAI}/models").mock(
            return_value=Response(
                200, json={"data": [{"id": "gpt-5"}, {"id": "text-embedding-3-small"}]}
            )
        )
        provider = await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "openai", "display_name": "OpenAI", "api_key": OPENAI_KEY},
        )
        embedder = {"provider_id": provider["id"], "model": "text-embedding-3-small"}
        await agent.call("POST", "/agent/sessions", 422, json={"model": embedder})
        chat = {"provider_id": provider["id"], "model": "gpt-5"}
        assert (await agent.call("POST", "/agent/sessions", json={"model": chat}))["model"] == chat


async def test_only_the_users_own_providers_can_be_picked(agent: Agent):
    picked = {"provider_id": "not-a-provider", "model": "x"}
    await agent.call("POST", "/agent/sessions", 404, json={"model": picked})
    session = await agent.session()
    await agent.call("PATCH", f"/agent/sessions/{session['id']}", 404, json={"model": picked})
