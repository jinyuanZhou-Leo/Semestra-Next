"""The model's view of the transcript (M12 §3.1): Pydantic AI messages.

Assistant and tool rows keep the Pydantic AI message they came from (`model_parts`), so what the
model saw is sent back unchanged. User rows are rendered from their blocks on every request: the
`[Sent …]` note, the text, a chosen skill and attachments (`attachment_content`). The rendering
depends only on the row, so earlier messages read the same on every request (prompt caching).

Every tool call needs a result. A call still waiting for the user's decision when they write
again gets a placeholder (`PENDING`); the real result arrives later as a note.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import datetime
from typing import Any

from pydantic_ai.messages import (
    InstructionDeltaPart,
    ModelMessage,
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelRequestPart,
    ModelResponse,
    RetryFeedbackPart,
    TextPart,
    ThinkingPart,
    ToolAvailabilityDeltaPart,
    ToolCallPart,
    ToolReturnPart,
    UserContent,
    UserPromptPart,
    is_multi_modal_content,
)
from pydantic_ai.toolsets._tool_search import (  # pyright: ignore[reportPrivateImportUsage]
    discovered_tool_names_in_order,
)

from semestra.core.context import Ctx
from semestra.modules import ai
from semestra.modules.agent import shown, tools
from semestra.modules.agent.models import AgentAttachment, AgentMessage, AgentProposal

PENDING = "Waiting for the user's decision on the confirmation card; not executed yet."
EXPIRED = "The confirmation card expired without a decision; the action was not executed."
CHARS_PER_TOKEN = 4
IMAGE_TOKENS = 1_200
SUMMARY_HEADER = "[Summary of the earlier conversation]"


# --- stored messages ------------------------------------------------------------------------


LOOKED = "[A page image: shown only in the turn it was viewed. View the page again if you need it.]"


def dump(message: ModelMessage) -> list[dict[str, Any]]:
    """A message for `model_parts`. The instructions are left out: they are sent fresh with
    every request, so keeping a copy per row would only grow the table. Page images a tool
    returned (`view_pages`) are kept only for the rest of their turn: stored, each is a note,
    so later turns neither resend them (each is ~1,500 tokens) nor depend on the model still
    seeing images."""
    if isinstance(message, ModelRequest):
        parts = [_without_images(p) for p in message.parts]
        message = replace(message, instructions=None, parts=parts)
    return ModelMessagesTypeAdapter.dump_python([message], mode="json")


def _without_images(part: ModelRequestPart) -> ModelRequestPart:
    if not isinstance(part, ToolReturnPart) or not part.files:
        return part
    items = part.content if isinstance(part.content, list) else [part.content]
    notes: Any = [LOOKED if is_multi_modal_content(i) else i for i in items]
    return replace(part, content=notes)


def load(row: AgentMessage) -> ModelMessage | None:
    if not row.model_parts:
        return None
    return ModelMessagesTypeAdapter.validate_python(row.model_parts)[0]


# --- user messages --------------------------------------------------------------------------


async def attachment_content(
    ctx: Ctx, att: AgentAttachment, *, vision: bool, budget: int
) -> tuple[list[UserContent], int]:
    """What the model gets for one attachment of a user message, and the document text it took
    from the message's `budget`. Called on every request, so it must give the same result each
    time."""
    from semestra.modules.agent import attachment_context

    return await attachment_context.render(ctx, att, vision=vision, budget=budget)


def is_typed(row: AgentMessage) -> bool:
    """A user row the person wrote (rows of only `note` blocks are added by Semestra)."""
    return row.role == "user" and any(b.get("type") != "note" for b in row.content)


async def user_request(
    ctx: Ctx,
    row: AgentMessage,
    *,
    attachments: dict[str, AgentAttachment],
    stamp: Callable[[datetime], str],
    vision: bool,
) -> ModelRequest | None:
    """`stamp` turns the row's stored time into the `[Sent …]` note put before what the user
    wrote. A chosen skill brings its workflow and reveals its tools. A course file picked with
    `@` is given like an attachment (its text as it was when sent); attachments and files share
    one text budget, in the order the blocks are stored."""
    from semestra.modules.agent.attachment_context import MESSAGE_TEXT_CHARS

    content: list[UserContent] = []
    revealed: list[str] = []
    budget = MESSAGE_TEXT_CHARS

    async def attached(att: AgentAttachment) -> list[UserContent]:
        nonlocal budget
        given, used = await attachment_content(ctx, att, vision=vision, budget=budget)
        budget -= used
        return given

    for block in row.content:
        kind = block.get("type")
        if kind == "text" and block.get("text"):
            content.append(block["text"])
        elif kind == "skill":
            label = json.dumps(f"/{block.get('label', '')}", ensure_ascii=False)
            content.append(
                f"[The user chose the skill `{block['name']}` ({label} in the message)]\n\n"
                f"{block.get('body', '')}"
            )
            revealed += [tools.tool_name(t) for t in block.get("tools", [])]
        elif kind == "reference" and block.get("kind") == "file":
            label = json.dumps(f"@{block.get('label', '')}", ensure_ascii=False)
            att = attachments.get(block.get("attachment_id", ""))
            content.append(
                f"[{label} in the message is the course file with id {block.get('id')}, "
                "attached below as it was when the message was sent]"
            )
            if att is not None:
                content += await attached(att)
        elif kind == "reference":
            label = json.dumps(f"@{block.get('label', '')}", ensure_ascii=False)
            content.append(
                f"[{label} in the message is the {block.get('kind')} with id {block.get('id')}]"
            )
        elif kind == "note":
            content.append(f"[Note] {block.get('text', '')}")
        elif kind == "routine":
            may = ROUTINE_PERMISSION.get(block.get("permission") or "draft", "")
            if block.get("manual"):
                # Watched, like the app's own notices of a run (M18 skips "Run now").
                how = "The user ran it now and is watching: send no notification"
            else:
                how = (
                    "It runs on its own; your answer stays in the conversation list, unread. "
                    "Send the user a notification (agent.notification.send) when what you found "
                    "needs their attention soon, and only then; when the message says when to "
                    "notify, follow it"
                )
            content.append(
                f"[This message is the user's routine {json.dumps(block.get('title', ''))} "
                f"(id {block.get('routine_id')}), due {block.get('scheduled_for')}. "
                "Answer without asking questions back: nobody answers them during the run. "
                f"{may} {how}. When there is nothing the user needs to see, call "
                "agent.routine.quiet and send no notification]"
            )
        elif kind == "trigger":
            content.append(trigger_text(block.get("items") or []))
        elif kind == "previous_run":
            content.append(
                f"[The routine's previous run ({block.get('scheduled_for')}, conversation "
                f"{block.get('session_id')}) answered as below]\n\n"
                + ai.wrap_untrusted(block.get("text", ""), "previous answer")
            )
        elif kind in ("image_ref", "file_ref"):
            att = attachments.get(block.get("attachment_id", ""))
            if att is None:
                content.append(f"[Attachment {block.get('name', '')} is no longer available]")
            else:
                content += await attached(att)
    if not content:
        return None
    if is_typed(row):
        content.insert(0, stamp(row.created_at))
    parts: list[ModelRequestPart] = [UserPromptPart(content, timestamp=row.created_at)]
    if revealed:
        parts.append(ToolAvailabilityDeltaPart(tools_added=revealed))
    return ModelRequest(parts=parts, timestamp=row.created_at)


# What a routine's run is told it may do (`routines.rules.allows`); the rest is not run.
ROUTINE_PERMISSION = {
    "read": "The user let it only read: changes are not run.",
    "draft": "The user let it read and prepare imports the user reviews later: other changes "
    "are not run.",
    "write": "The user let it read and change their data but not delete: deletes are not run.",
    "all": "The user let it read, change and delete their data.",
}


# What an event's run is told of each kind of thing that happened (`routines.triggers`).
_HAPPENED = {
    "announcement": "New announcement",
    "assignment": "New assignment on the LMS",
    "grade": "New grade or feedback on the LMS",
    "due_changed": "Due date changed on the LMS",
    "file": "New course file",
    "due_soon": "Coming due",
}
_REF = {
    "announcement": "lms ref",
    "assignment": "lms ref",
    "grade": "lms ref",
    "due_changed": "lms ref",
    "file": "course file item_id",
    "due_soon": "to-do id",
}


def trigger_text(items: Sequence[dict[str, Any]]) -> str:
    """What happened, for an event's run: one line each, the titles marked as others' text."""
    from semestra.modules.agent.routines.rules import MAX_ITEMS

    lines = []
    for item in items[:MAX_ITEMS]:
        kind = str(item.get("event", ""))
        course = item.get("course_id")
        where = f"course {course} ({item.get('course')}), " if course else ""
        lines.append(
            f"- {_HAPPENED.get(kind, kind)}: {where}{_REF.get(kind, 'id')} {item.get('ref')}, "
            f"title {json.dumps(item.get('title', ''), ensure_ascii=False)}"
        )
    more = len(items) - MAX_ITEMS
    if more > 0:
        lines.append(f"- and {more} more of the same kind")
    return "[The routine runs because of what happened:]\n" + ai.wrap_untrusted(
        "\n".join(lines), "what happened"
    )


def note_request(text: str) -> ModelRequest:
    return ModelRequest(parts=[UserPromptPart(f"[Note] {text}")])


def late_note(name: str, content: str, is_error: bool) -> str:
    """A result for a call the conversation already moved past (decided after a new message)."""
    return (
        f"[Update on the earlier `{name}` call] "
        + ("It failed: " if is_error else "Result: ")
        + content
    )


# --- what the model called and got -----------------------------------------------------------


def open_calls(messages: Sequence[ModelMessage]) -> list[ToolCallPart]:
    """Tool calls of the last response that have no result yet (proposals waiting at the end).

    Only the requests after that response answer it. Call ids are the provider's and need not
    be unique in a conversation (Kimi K2 numbers them per response: `functions.add:0`), so a
    result answers the nearest earlier call with its id, as in Pydantic AI; the ids are never
    rewritten. Two calls with one id in the same response are not told apart."""
    at = next(
        (i for i in range(len(messages) - 1, -1, -1) if isinstance(messages[i], ModelResponse)),
        None,
    )
    if at is None:
        return []
    answered = {
        p.tool_call_id
        for m in messages[at + 1 :]
        if isinstance(m, ModelRequest)
        for p in m.parts
        if isinstance(p, ToolReturnPart)
    }
    return [
        p
        for p in messages[at].parts
        if isinstance(p, ToolCallPart) and p.tool_call_id not in answered
    ]


def open_proposals(
    rows: Sequence[AgentMessage], props: Sequence[AgentProposal]
) -> dict[str, AgentProposal]:
    """The cards of the last response's calls, by call id: a card belongs to the answer that
    made the call (ids repeat across answers, see `open_calls`)."""
    last = next((r.id for r in reversed(rows) if isinstance(load(r), ModelResponse)), None)
    return {p.call_id: p for p in props if p.message_id == last}


def args_of(part: ToolCallPart) -> dict[str, Any]:
    try:
        return part.args_as_dict(raise_if_invalid=True)
    except ValueError, AssertionError:
        return {}


def response_blocks(response: ModelResponse, thinking_ms: int | None) -> list[dict[str, Any]]:
    """The UI's blocks for an answer: readable reasoning, the text, the tool calls, the time the
    model worked before it started to answer."""
    blocks: list[dict[str, Any]] = []
    text = ""
    for part in response.parts:
        if isinstance(part, ThinkingPart) and part.content:
            blocks.append({"type": "reasoning", "text": part.content})
        elif isinstance(part, TextPart):
            text += part.content
    blocks += [{"type": "text", "text": text}] if text else []
    blocks += [
        {"type": "tool_call", "id": p.tool_call_id, "name": p.tool_name, "args": args_of(p)}
        for p in response.parts
        if isinstance(p, ToolCallPart)
    ]
    blocks += [{"type": "timing", "thinking_ms": thinking_ms}] if thinking_ms is not None else []
    return blocks


def result_block(part: ToolReturnPart) -> dict[str, Any]:
    """The UI's block for one tool result. Our tools put `ok`, `error_code`, `changed` and the
    uncut text (`full`) in the return's metadata, which the model never sees. A call Pydantic AI
    sent back to the model (bad arguments, a tool not found yet) has no metadata."""
    name = part.tool_name or ""
    content = part.model_response_str(wrap_if_error=False)
    meta = dict(part.metadata or {}) if isinstance(part.metadata, dict) else {}
    if part.outcome == "retried":
        cause = part.retry.cause if part.retry is not None else None
        # Rows stored before Pydantic AI 2.65 load without a cause.
        missing = cause in ("unknown_tool", "unavailable_tool") or (
            cause is None and ("Unknown tool" in content or "not available yet" in content)
        )
        meta = {"ok": False, "error_code": "common.not_found" if missing else "common.validation"}
    block: dict[str, Any] = {
        "type": "tool_result",
        "call_id": part.tool_call_id,
        "name": name,
        "capability": tools.capability_name(name),
        "content": content,
        "is_error": not meta.get("ok", True),
        "error_code": meta.get("error_code"),
        # Something changed in the user's data: the turn can no longer be regenerated.
        "changed": bool(meta.get("changed")),
        # A change to the user's data, whether or not it went through.
        "write": bool(meta.get("write")),
    }
    if meta.get("full"):
        block["full"] = meta["full"]
    if meta.get("memory"):
        block["memory"] = meta["memory"]
    if meta.get("display"):
        block["display"] = shown.present(meta["display"])
    return block


def request_blocks(request: ModelRequest) -> list[dict[str, Any]]:
    """Blocks of a tool row: one result per call, then the files those results quoted."""
    blocks: list[dict[str, Any]] = []
    citations: list[dict[str, Any]] = []
    for part in request.parts:
        if isinstance(part, ToolReturnPart) and part.tool_name:
            blocks.append(result_block(part))
            meta = part.metadata
            if isinstance(meta, dict):
                citations += [{"type": "citation", **c} for c in meta.get("citations", [])]
    return blocks + citations


def strip_full(request: ModelRequest) -> None:
    """The uncut text lives in the row's blocks only (`read_tool_result` reads it there)."""
    for part in request.parts:
        if isinstance(part, ToolReturnPart) and isinstance(part.metadata, dict):
            part.metadata.pop("full", None)


# --- size and compaction --------------------------------------------------------------------


def estimate_tokens(messages: Sequence[ModelMessage]) -> int:
    chars, images = 0, 0
    for msg in messages:
        for part in msg.parts:
            if isinstance(part, UserPromptPart):
                items = [part.content] if isinstance(part.content, str) else part.content
                for item in items:
                    if isinstance(item, str):
                        chars += len(item)
                    else:
                        images += 1
            elif isinstance(part, TextPart | ThinkingPart):
                chars += len(part.content)
            elif isinstance(part, ToolCallPart):
                chars += len(part.args_as_json_str()) + len(part.tool_name)
            elif isinstance(part, ToolReturnPart):
                chars += len(part.model_response_str())
                images += len(part.files)
            elif isinstance(part, RetryFeedbackPart):
                chars += len(part.model_response())
            elif isinstance(part, InstructionDeltaPart):
                chars += len(part.content or "")
    return chars // CHARS_PER_TOKEN + images * IMAGE_TOKENS


def prompt_tokens(messages: Sequence[ModelMessage]) -> int:
    """How big a request is: what the provider counted for the last answer (instructions, tools
    and attachments included) plus that answer and an estimate of what came after it. Only
    the estimate before the first answer."""
    for i in range(len(messages) - 1, -1, -1):
        msg = messages[i]
        if isinstance(msg, ModelResponse) and msg.usage.input_tokens:
            return (
                msg.usage.input_tokens
                + msg.usage.output_tokens
                + estimate_tokens(messages[i + 1 :])
            )
    return estimate_tokens(messages)


# What fills the context, by kind, for the chat's context card (M12 §3.4). `instructions` and
# `tools` come from the request's parameters; the rest from the messages.
type ContextParts = dict[str, int]
PART_KINDS = ("instructions", "tools", "summary", "conversation", "reads", "attachments")


def context_parts(messages: Sequence[ModelMessage], overhead: ContextParts) -> ContextParts:
    """Estimated tokens of each kind: what tools returned (`reads`; tool definitions found by
    search count as `tools`), files and images the user attached, the compaction summary, and
    the rest of the conversation."""
    chars = dict.fromkeys(PART_KINDS, 0)
    images, looked = 0, 0
    for msg in messages:
        for part in msg.parts:
            if isinstance(part, UserPromptPart):
                items = [part.content] if isinstance(part.content, str) else part.content
                # A message's attachments come after its text, each opening with its manifest
                # (`attachment_context.manifest`); what follows one (outline, hints, page
                # text) is the attachment's too.
                attached = False
                for item in items:
                    if not isinstance(item, str):
                        images += 1
                    elif item.startswith(SUMMARY_HEADER):
                        chars["summary"] += len(item)
                    elif attached or item.startswith("<attachment "):
                        attached = True
                        chars["attachments"] += len(item)
                    else:
                        chars["conversation"] += len(item)
            elif isinstance(part, TextPart | ThinkingPart):
                chars["conversation"] += len(part.content)
            elif isinstance(part, ToolCallPart):
                chars["conversation"] += len(part.args_as_json_str()) + len(part.tool_name)
            elif isinstance(part, ToolReturnPart):
                # What `search_tools`/`load_capability` return are tool definitions.
                found = part.tool_name in (tools.SEARCH_TOOLS, tools.LOAD_CAPABILITY)
                chars["tools" if found else "reads"] += len(part.model_response_str())
                looked += len(part.files)  # `view_pages`
            elif isinstance(part, RetryFeedbackPart):
                chars["reads"] += len(part.model_response())
            elif isinstance(part, InstructionDeltaPart):  # a loaded skill's workflow
                chars["instructions"] += len(part.content or "")
    parts = {k: v // CHARS_PER_TOKEN for k, v in chars.items()}
    parts["attachments"] += images * IMAGE_TOKENS
    parts["reads"] += looked * IMAGE_TOKENS
    for kind in ("instructions", "tools"):
        parts[kind] += overhead.get(kind, 0)
    return parts


def request_overhead(instructions: str | None, tool_defs: Sequence[Any]) -> ContextParts:
    """Estimated tokens of the instructions and the tool definitions a request sends. A deferred
    tool (native tool search) sends only its name until it is revealed."""
    tool_chars = 0
    for d in tool_defs:
        tool_chars += len(d.name)
        if not getattr(d, "defer_loading", False):
            tool_chars += len(d.description or "") + len(json.dumps(d.parameters_json_schema))
    return {
        "instructions": len(instructions or "") // CHARS_PER_TOKEN,
        "tools": tool_chars // CHARS_PER_TOKEN,
    }


def counted(messages: Sequence[ModelMessage]) -> bool:
    """Whether the provider counted an earlier request of these (`prompt_tokens` builds on it)."""
    return any(isinstance(m, ModelResponse) and m.usage.input_tokens for m in messages)


def scaled(parts: ContextParts, total: int) -> ContextParts:
    """`parts` in proportion, adding up to `total` (the provider's count with the estimate)."""
    sum_ = sum(parts.values())
    if sum_ <= 0:
        return parts
    out = {k: v * total // sum_ for k, v in parts.items()}
    biggest = max(out, key=lambda k: out[k])
    out[biggest] += total - sum(out.values())
    return out


def transcript_text(messages: Sequence[ModelMessage]) -> str:
    """Plain text of messages for the summarizer (attachments and tool payloads abbreviated)."""
    lines: list[str] = []
    for msg in messages:
        for part in msg.parts:
            if isinstance(part, UserPromptPart):
                items = [part.content] if isinstance(part.content, str) else part.content
                for item in items:
                    lines.append(
                        f"user: {item}" if isinstance(item, str) else "user attached a file"
                    )
            elif isinstance(part, TextPart) and part.content:
                lines.append(f"assistant: {part.content}")
            elif isinstance(part, ToolCallPart):
                lines.append(f"assistant called {part.tool_name}({part.args_as_json_str()[:300]})")
            elif isinstance(part, ToolReturnPart):
                lines.append(f"tool {part.tool_name}: {part.model_response_str()[:500]}")
    return "\n".join(lines)


def revealed_tools(messages: Sequence[ModelMessage]) -> list[str]:
    """Tools that search or a skill revealed in these messages (kept visible after compaction),
    in the order they were found. Pydantic AI's own reading of the history, so it follows the
    library's search strategies and result shapes."""
    return list(discovered_tool_names_in_order(messages))


def summary_request(summary: str, revealed: list[str]) -> ModelRequest:
    parts: list[ModelRequestPart] = [UserPromptPart(f"{SUMMARY_HEADER}\n{summary}")]
    if revealed:
        parts.append(ToolAvailabilityDeltaPart(tools_added=revealed))
    return ModelRequest(parts=parts)


def args_json(args: dict[str, Any]) -> str:
    return json.dumps(args, ensure_ascii=False, sort_keys=True, default=str)
