"""Sem's prompt-cache hit rate, offline: scripted conversations run through the real agent turn
(`POST /agent/sessions/{id}/messages`) against the fake model, whose prefix cache behaves like
OpenAI's automatic caching (`fake_ai.PrefixCache`). Both clocks move between turns, the app's
(`world.clock`: dates and "[Sent …]" notes) and the fake's (`/_fake/clock`: entry expiry).

    pnpm bench:api --only cache

Per scenario: model requests, input tokens, cached tokens and the hit rate, read from the usage
the app records for purpose `chat` (what the AI usage page shows). Local only: pytest does not
collect it and CI does not run it. Token counts are the fake's estimate (four characters a token),
so compare runs of this script before and after a change, not against a real provider.
"""

import json
from dataclasses import dataclass
from typing import Any

import httpx
from sqlalchemy import select

from devtools.bench.harness import Driver, Failed, Req, check
from devtools.bench.world import World, build
from semestra.core.context import own_session
from semestra.core.events import drain
from semestra.modules.ai.models import AiUsageEvent

FIND_TOOL = "Find me a tool that can create a task"


@dataclass(frozen=True)
class Scenario:
    name: str
    messages: tuple[str, ...]
    gap_minutes: float  # between turns


SCENARIOS = (
    Scenario("one turn", ("What is due this week?",), 0),
    Scenario(
        "5 turns, 2 min apart",
        (
            "What is due this week?",
            "And next week?",
            "Which course weighs most?",
            "Grades?",
            "Thanks",
        ),
        2,
    ),
    Scenario("3 turns, 10 min apart", ("What is due this week?", "And next week?", "Thanks"), 10),
    Scenario("3 turns, 30 min apart", ("What is due this week?", "And next week?", "Thanks"), 30),
    Scenario("3 turns, 90 min apart", ("What is due this week?", "And next week?", "Thanks"), 90),
    Scenario("tool found by search_tools", ("What is due this week?", FIND_TOOL, "Thanks"), 2),
)


@dataclass
class Row:
    name: str
    requests: int
    input_tokens: int
    cached_tokens: int

    @property
    def rate(self) -> float:
        return self.cached_tokens / self.input_tokens if self.input_tokens else 0.0


async def _usage(world: World) -> dict[str, tuple[int, int]]:
    """Chat usage rows by id: (input tokens, cached tokens)."""
    rows = await own_session(
        world.app.state,
        lambda db: db.execute(
            select(AiUsageEvent.id, AiUsageEvent.input_tokens, AiUsageEvent.cached_tokens).where(
                AiUsageEvent.purpose == "chat"
            )
        ).all(),
    )
    return {i: (n, c or 0) for i, n, c in rows}


def _json(response: Any) -> Any:
    return json.loads(response.body)


async def _fake(world: World, path: str, body: dict[str, Any] | None = None) -> None:
    async with httpx.AsyncClient(base_url=world.ai) as c:
        (await c.post(path, json=body or {})).raise_for_status()


async def _run(d: Driver, world: World, scenario: Scenario, n: int) -> tuple[Row, list[str]]:
    await _fake(world, "/_fake/reset")
    world.clock.offset = world.clock.offset.__class__()
    before = await _usage(world)
    created = Req.build(
        "POST",
        "/agent/sessions",
        json={
            "scope": {"type": "program", "program_id": world.ids["program"]},
            "client_key": f"bench-cache-{n:04d}-{scenario.name[:8]}".replace(" ", "-"),
        },
    )
    response = await d.send(created)
    check(response, created)
    session = _json(response)["id"]
    seen = set(before)
    turns: list[str] = []
    for i, text in enumerate(scenario.messages):
        if i and scenario.gap_minutes:
            world.clock.advance(minutes=scenario.gap_minutes)
            await _fake(world, "/_fake/clock", {"advance": scenario.gap_minutes * 60})
        req = Req.build("POST", f"/agent/sessions/{session}/messages", json={"text": text})
        check(await d.send(req), req)
        await drain(world.app.state)
        await world.app.state.ai.drain()
        now = await _usage(world)
        new = [v for k, v in now.items() if k not in seen]
        seen |= set(now)
        tokens, cached = sum(v[0] for v in new), sum(v[1] for v in new)
        turns.append(
            f"  turn {i + 1}: {len(new)} requests, {tokens} in, {cached} cached"
            f" ({cached / tokens:.0%})"
            if tokens
            else f"  turn {i + 1}: no model request"
        )
    final = await _usage(world)
    rows = [v for k, v in final.items() if k not in before]
    return Row(scenario.name, len(rows), sum(v[0] for v in rows), sum(v[1] for v in rows)), turns


def print_rows(rows: list[Row]) -> None:
    width = max(len(r.name) for r in rows)
    print(f"\n{'scenario':<{width}}  {'requests':>8}  {'input':>9}  {'cached':>9}  {'hit rate':>8}")
    for r in rows:
        print(
            f"{r.name:<{width}}  {r.requests:>8}  {r.input_tokens:>9}  {r.cached_tokens:>9}"
            f"  {r.rate:>8.1%}"
        )
    total = Row(
        "all",
        sum(r.requests for r in rows),
        sum(r.input_tokens for r in rows),
        sum(r.cached_tokens for r in rows),
    )
    print(
        f"{'all':<{width}}  {total.requests:>8}  {total.input_tokens:>9}  "
        f"{total.cached_tokens:>9}  {total.rate:>8.1%}"
    )


async def measure(args: Any) -> dict[str, Any]:
    async with build(args.scenario, args.keep) as world:
        d = Driver(world.app, world.origin, world.cookies)
        rows: list[Row] = []
        for n, scenario in enumerate(SCENARIOS):
            print(f"[{n + 1}/{len(SCENARIOS)}] {scenario.name}", flush=True)
            try:
                row, turns = await _run(d, world, scenario, n)
            except Failed as exc:
                raise SystemExit(f"{scenario.name}: {exc}") from exc
            print("\n".join(turns), flush=True)
            rows.append(row)
        print_rows(rows)
        return {"cache": [vars(r) for r in rows]}
