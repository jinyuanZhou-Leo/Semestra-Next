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
from semestra.modules.ai.tests.conftest import ANTHROPIC, ANTHROPIC_KEY, models_ok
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
