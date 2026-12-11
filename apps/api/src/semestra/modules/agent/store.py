"""Storing a run as it goes (M12 §3.1): each model response, each batch of tool results and
what was streamed before a stop, as transcript rows; and the events the chat gets for them."""

import json
import time
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field, replace
from typing import TYPE_CHECKING, Any

from pydantic_ai.messages import (
    SYNTHESIZED_TOOL_RETURN_METADATA_KEY,
    InstructionDeltaPart,
    ModelMessage,
    ModelRequest,
    ModelResponse,
    TextPart,
    ThinkingPart,
    ToolAvailabilityDeltaPart,
    ToolCallPart,
    ToolReturnPart,
)

from semestra.core.context import AnyCtx, SyncCtx
from semestra.core.db import new_id
from semestra.modules.agent import calls, history, service
from semestra.modules.agent.models import AgentCall, AgentMessage, AgentSession
from semestra.modules.agent.runtime import agent_ctx

if TYPE_CHECKING:
    from semestra.modules.agent.turn import Turn

Event = dict[str, Any]


def event(name: str, /, **data: Any) -> Event:
    return {"event": name, "data": data}


def sse(item: Event) -> dict[str, str]:
    return {
        "event": item["event"],
        "data": json.dumps(item["data"], ensure_ascii=False, default=str),
    }


def elapsed_ms(started: float) -> int:
    return round((time.monotonic() - started) * 1000)


@dataclass
class Answer:
    """The model response being streamed."""

    message_id: str
    started: float = field(default_factory=time.monotonic)
    text: str = ""
    thought: str = ""
    thinking_ms: int | None = None

    def timing(self, response: ModelResponse) -> int:
        # A step that only called tools worked all the way to its end.
        calls = any(isinstance(p, ToolCallPart) for p in response.parts)
        if self.thinking_ms is None or calls:
            return elapsed_ms(self.started)
        return self.thinking_ms


def save_state(session: AgentSession, turn: Turn) -> None:
    session.state = {**turn.memo, "turn": asdict(turn.counters)}


class Store:
    """Writes the run's messages as they complete, and each response's tool calls as rows
    (`calls`). Tool results are told apart by the part object, not by position: Pydantic AI
    merges every run of consecutive requests in the history (a tool row followed by a note, say),
    so indexes into the stored history do not hold, while the merge keeps the part objects. A
    result goes to the call row of its id in this run (`Turn.call_rows`): ids are the provider's
    and repeat across answers, never within one."""

    def __init__(self, turn: Turn, messages: Sequence[ModelMessage]) -> None:
        self.turn = turn
        # `id()` of every result part already stored; the parts stay alive in the run's history.
        self.answered: set[int] = {
            id(p)
            for m in messages
            if isinstance(m, ModelRequest)
            for p in m.parts
            if isinstance(p, ToolReturnPart)
        }
        # Each stored tool row by the `id()` of its results, and the instruction changes
        # already stored with one.
        self.rows: dict[int, tuple[str, ModelRequest]] = {}
        self.stated: set[int] = set()

    async def answer(
        self, response: ModelResponse, answer: Answer, *, paused: str | None = None
    ) -> list[Event]:
        """An assistant row with the id announced in `message_start`, and a row for each of its
        tool calls; returns their events."""
        blocks = history.response_blocks(response, answer.timing(response))
        if paused:
            blocks.append({"type": "paused", "reason": paused})
        response.metadata = {
            **(response.metadata or {}),
            "source": self.turn.model.source,
            "row_id": answer.message_id,
        }
        replayed = any(
            isinstance(p, TextPart | ToolCallPart | ThinkingPart) for p in response.parts
        )

        def write(ctx: SyncCtx) -> list[Event]:
            session = service.get_session_row(ctx, self.turn.session_id)
            service.add_message(
                ctx,
                session,
                "assistant",
                blocks,
                message_id=answer.message_id,
                model=self.turn.model.name,
                input_tokens=response.usage.input_tokens or None,
                output_tokens=response.usage.output_tokens or None,
                model_parts=history.dump(response) if replayed else None,
            )
            ctx.db.flush()  # the calls refer to the row
            rows = calls.create(ctx, session.id, answer.message_id, response)
            ctx.db.flush()
            self.turn.call_rows.update((r.call_id, r.id) for r in rows)
            save_state(session, self.turn)
            return [call_event(r, ctx) for r in rows]

        async with agent_ctx(self.turn.state, self.turn.user_id, scope=None) as ctx:
            out = await ctx.run(write)
            await ctx.commit()
        return out

    async def partial(self, answer: Answer) -> None:
        """What was streamed before a stop or an error: the text goes back to the model, the
        unsigned partial thinking is only shown."""
        response = ModelResponse(parts=[TextPart(answer.text)] if answer.text else [])
        if not answer.text and not answer.thought:
            return
        blocks: list[dict[str, Any]] = (
            [{"type": "reasoning", "text": answer.thought}] if answer.thought else []
        )
        blocks += [{"type": "text", "text": answer.text}] if answer.text else []
        blocks.append(
            {"type": "timing", "thinking_ms": answer.thinking_ms or elapsed_ms(answer.started)}
        )

        def write(ctx: SyncCtx) -> None:
            session = service.get_session_row(ctx, self.turn.session_id)
            service.add_message(
                ctx,
                session,
                "assistant",
                blocks,
                message_id=answer.message_id,
                model=self.turn.model.name,
                model_parts=history.dump(response) if answer.text else None,
            )
            save_state(session, self.turn)

        async with agent_ctx(self.turn.state, self.turn.user_id, scope=None) as ctx:
            await ctx.run(write)
            await ctx.commit()

    def _new_results(self, message: ModelRequest) -> list[ToolReturnPart]:
        """Results in `message` not stored yet. Returns Pydantic AI made up for calls an earlier
        interruption left unanswered are not stored: it makes them again on every run."""
        return [
            p
            for p in message.parts
            if isinstance(p, ToolReturnPart)
            and id(p) not in self.answered
            and not (
                isinstance(p, ToolReturnPart)
                and isinstance(p.metadata, dict)
                and p.metadata.get(SYNTHESIZED_TOOL_RETURN_METADATA_KEY)
            )
        ]

    def _new_instructions(self, message: ModelRequest) -> list[InstructionDeltaPart]:
        return [
            p
            for p in message.parts
            if isinstance(p, InstructionDeltaPart) and id(p) not in self.stated
        ]

    def _late_instructions(
        self, messages: Sequence[ModelMessage]
    ) -> list[tuple[str, ModelRequest, list[InstructionDeltaPart]]]:
        """Instructions Pydantic AI added to a stored tool row's request when it sent the next
        one (a loaded skill's workflow, from 2.65 on): they belong to that row."""
        late = []
        for m in messages:
            if not isinstance(m, ModelRequest) or not (parts := self._new_instructions(m)):
                continue
            row = next((self.rows[id(p)] for p in m.parts if id(p) in self.rows), None)
            if row is not None:
                late.append((*row, parts))
        return late

    async def sync(self, messages: Sequence[ModelMessage]) -> list[Event]:
        """New tool results become tool rows; a call row without its result yet (one that
        finished as the turn was stopped or failed) gets it. Returns those calls' events."""
        new = [
            (m, parts)
            for m in messages
            if isinstance(m, ModelRequest) and (parts := self._new_results(m))
        ]
        late = self._late_instructions(messages)
        if not new and not late:
            return []
        async with agent_ctx(self.turn.state, self.turn.user_id, scope=None) as ctx:
            out = await ctx.run(self._write_rows, new, late)
            await ctx.commit()
        return out

    async def result(self, part: ToolReturnPart) -> list[Event]:
        """A call's result as it arrives, so the chat shows each step done as soon as it is;
        the tool row with what the model gets follows with the next request (`sync`)."""
        async with agent_ctx(self.turn.state, self.turn.user_id, scope=None) as ctx:
            out = await ctx.run(self._finish, [part])
            await ctx.commit()
        return out

    def _finish(self, ctx: SyncCtx, parts: Sequence[ToolReturnPart]) -> list[Event]:
        out: list[Event] = []
        for part in parts:
            row_id = self.turn.call_rows.get(part.tool_call_id)
            row = ctx.db.get(AgentCall, row_id) if row_id else None
            if row is not None and calls.finish(ctx, row, part):
                out.append(call_event(row, ctx))
        return out

    def _write_rows(
        self,
        ctx: SyncCtx,
        new: list[tuple[ModelRequest, list[ToolReturnPart]]],
        late: list[tuple[str, ModelRequest, list[InstructionDeltaPart]]],
    ) -> list[Event]:
        session = service.get_session_row(ctx, self.turn.session_id)
        out = self._finish(ctx, [p for _, parts in new for p in parts])
        for row_id, stored, parts in late:
            self.stated.update(id(p) for p in parts)
            stored.parts = [*stored.parts, *parts]
            row = ctx.db.get(AgentMessage, row_id)
            if row is not None:
                row.model_parts = history.dump(stored)
        for m, parts in new:
            self.answered.update(id(p) for p in parts)
            stated = self._new_instructions(m)
            self.stated.update(id(p) for p in stated)
            kept = [*parts, *reveals(m, parts), *stated]
            request = replace(m, parts=kept) if len(kept) != len(m.parts) else m
            history.strip_full(request)
            row = service.add_message(
                ctx,
                session,
                "tool",
                [],
                message_id=new_id(),  # known before the flush, for `rows`
                model_parts=history.dump(request),
            )
            self.turn.rows.mark(request, row.id)
            # A copy: the run's own request goes on changing.
            saved = replace(request, parts=list(request.parts))
            self.rows.update((id(p), (row.id, saved)) for p in parts)
        save_state(session, self.turn)
        return out


def reveals(
    message: ModelRequest, results: Sequence[ToolReturnPart]
) -> list[ToolAvailabilityDeltaPart]:
    """The tools these results revealed (a loaded skill's, say). Pydantic AI keeps them next to
    the result in the same request; without them a history loaded back from the rows no longer
    shows those tools and refuses calls to them."""
    ids = {r.tool_call_id for r in results}
    return [
        p
        for p in message.parts
        if isinstance(p, ToolAvailabilityDeltaPart) and p.tool_call_id in ids
    ]


def call_event(row: AgentCall, ctx: AnyCtx) -> Event:
    """A call's row as it now is: the chat replaces its copy with it."""
    return event("call", **calls.out(row, ctx).model_dump(mode="json"))


def interrupted_block(item: Event) -> dict[str, Any] | None:
    """The mark a turn's event leaves on its answer: stopped by the user, or ended by an error."""
    if item["event"] == "message_end" and item["data"].get("stopped"):
        return {"type": "interrupted", "by": "stop"}
    if item["event"] == "error":
        data = item["data"]
        return {
            "type": "interrupted",
            "by": "error",
            "code": data["code"],
            "params": data["params"],
        }
    return None


async def mark_interrupted(
    state: Any, user_id: str, session_id: str, block: dict[str, Any]
) -> Event:
    """Ends the turn's answer with `block`, so the transcript says it is unfinished and why even
    after a reload: on the answer's last row, else on an answer of its own (the
    turn failed or was stopped before Sem said anything). The block is only shown, never sent
    to the model."""

    def write(ctx: SyncCtx) -> str:
        session = service.get_session_row(ctx, session_id)
        last = service.answer_end(service.messages(ctx, session_id))
        if last is not None and last.role == "assistant":
            kept = [b for b in last.content if b.get("type") != "interrupted"]
            last.content = [*kept, block]
            return last.id
        return service.add_message(ctx, session, "assistant", [block], message_id=new_id()).id

    async with agent_ctx(state, user_id, scope=None) as ctx:
        message_id = await ctx.run(write)
        await ctx.commit()
    return event(
        "interrupted", message_id=message_id, **{k: v for k, v in block.items() if k != "type"}
    )
