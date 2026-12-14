from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

Effect = Literal["read", "write", "destructive"]
# What a call's row shows (`calls.shown_status`): its stored status (`calls.CallStatus`), or
# `expired` for a card left pending longer than `calls.TTL`.
ShownStatus = Literal["called", "pending", "executing", "executed", "failed", "rejected", "expired"]


class AgentScope(BaseModel):
    program_id: str = Field(description="Program the assistant works in.")
    term_id: str | None = Field(default=None, description="Term it works in, if any.")


class AgentModelChoice(BaseModel):
    provider_id: str = Field(description="One of the user's AI providers.")
    model: str = Field(min_length=1, max_length=200, description="The provider's model id.")


class SessionRoutine(BaseModel):
    """The routine run a conversation is (M12 自动任务)."""

    routine_id: str
    scheduled_for: datetime
    day: date = Field(description="The day it ran, in the Program's time zone")
    unread: bool = Field(description="The user has not opened it since it ran")


class AgentSessionOut(BaseModel):
    id: str
    title: str | None
    program_id: str | None
    scope: AgentScope | None
    model: AgentModelChoice | None = Field(
        description="The model picked for this conversation; null follows the AI settings."
    )
    pinned: bool
    temporary: bool
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None
    routine: SessionRoutine | None = None


class AgentSessionList(BaseModel):
    items: list[AgentSessionOut]


class AgentMessageOut(BaseModel):
    id: str
    role: Literal["user", "assistant", "tool"]
    content: list[dict[str, Any]] = Field(
        description="Blocks: text, reasoning, image_ref, file_ref, skill, reference, note, "
        "timing, paused, interrupted, routine, previous_run, trigger. Tool calls are `calls`."
    )
    model: str | None
    input_tokens: int | None
    output_tokens: int | None
    created_at: datetime


class AgentCallOut(BaseModel):
    """One tool call of an answer (`agent_calls`): the step the chat shows and, for a card,
    what the user decides on."""

    id: str
    session_id: str
    message_id: str = Field(description="The assistant message whose answer made the call.")
    position: int = Field(description="Its place among that message's calls.")
    call_id: str
    capability: str
    effect: Effect
    args: dict[str, Any]
    card: bool = Field(description="It waited, or waits, for the user's decision.")
    input_schema: dict[str, Any] | None = Field(
        description="JSON schema of `args`, for the edit form; only while the card is pending."
    )
    preview: dict[str, Any] | None
    status: ShownStatus = Field(
        description="`called`: asked for, not done yet (running while the turn runs). A call "
        "still called or executing when no turn runs shows as failed with agent.interrupted."
    )
    error_code: str | None
    write: bool = Field(description="A change to the user's data, whether or not it went through.")
    changed: bool = Field(description="It changed the user's data.")
    result: Any = Field(description="A decided card's outcome (an answer to a question).")
    display: dict[str, Any] | None = Field(
        default=None, description="Names and counts for the step's line once it ran."
    )
    memory: dict[str, Any] | None = Field(
        default=None, description="What a memory call saved, updated or forgot."
    )
    citations: list[dict[str, Any]] = Field(description="The files the result quoted.")
    created_at: datetime
    decided_at: datetime | None
    executed_at: datetime | None


class AgentAttachmentOut(BaseModel):
    id: str
    session_id: str
    kind: Literal["image", "file"]
    name: str
    mime: str
    size: int
    created_at: datetime
    # The course file it was saved as (`agent.attachment.save`).
    file_item_id: str | None = None


class ContextParts(BaseModel):
    """Estimated tokens of each kind in the last request."""

    instructions: int = Field(default=0, description="Sem's instructions and memory index.")
    tools: int = Field(default=0, description="Tool definitions.")
    summary: int = Field(default=0, description="The summary of compacted turns.")
    conversation: int = Field(default=0, description="Messages, answers and tool calls.")
    reads: int = Field(default=0, description="What tools returned: files, pages, records.")
    attachments: int = Field(default=0, description="Files and images the user attached.")


class ContextUsage(BaseModel):
    used: int = Field(description="Tokens the last request took, as estimated after compaction.")
    window: int = Field(description="The chat model's context window.")
    parts: ContextParts | None = Field(
        default=None, description="What fills it, by kind; absent before this was recorded."
    )


class CompactionOut(BaseModel):
    until: str = Field(description="The last message the summary covers.")
    summary: str


class AgentSessionDetail(BaseModel):
    session: AgentSessionOut
    messages: list[AgentMessageOut]
    calls: list[AgentCallOut] = Field(description="Every tool call, in order.")
    attachments: list[AgentAttachmentOut]
    generating: bool = Field(description="An answer is being generated right now.")
    regenerable: str | None = Field(
        default=None,
        description="The answer that can be regenerated (its first message's id), if any.",
    )
    compactable: bool = Field(
        default=False, description="There are turns before the last message to compact now."
    )
    context: ContextUsage | None = Field(default=None, description="How full the context is.")
    compaction: CompactionOut | None = Field(
        default=None, description="The summary that stands in for the earlier conversation."
    )


class AgentSessionListInput(BaseModel):
    query: str | None = Field(default=None, description="Matches the title.")
    archived: bool = Field(default=False, description="List archived sessions instead.")
    limit: int = Field(default=100, ge=1, le=500, description="At most this many, newest first.")


class SessionIdInput(BaseModel):
    id: str = Field(description="Session id.")


class AttachmentIdInput(BaseModel):
    id: str = Field(description="Attachment id.")


class AgentSessionCreateInput(BaseModel):
    scope: AgentScope | None = Field(default=None, description="Page scope to start from.")
    client_key: str | None = Field(
        default=None,
        min_length=8,
        max_length=64,
        description="Random key of the new conversation in the client; creating again with "
        "the same key returns the same conversation (double sends, upload and send racing).",
    )
    temporary: bool = Field(
        default=False, description="A temporary chat neither reads nor writes memories."
    )
    model: AgentModelChoice | None = Field(
        default=None, description="The model to answer with; null follows the AI settings."
    )


class AgentSessionUpdateInput(BaseModel):
    id: str = Field(description="Session id.")
    title: str | None = Field(default=None, max_length=200, description="New title.")
    pinned: bool | None = Field(
        default=None,
        description="Pin to the top of the list. An archived conversation is not pinned.",
    )
    archived: bool | None = Field(default=None, description="Archive (which unpins) or restore.")
    model: AgentModelChoice | None = Field(
        default=None,
        description="The model to answer with from now on; null follows the AI settings.",
    )


class AgentPreferencesOut(BaseModel):
    auto_approve: list[str] = Field(description="Write capabilities that run without asking.")
    mcp_allow_destructive: bool = Field(description="MCP clients may run delete actions.")


class AgentPreferenceUpdateInput(BaseModel):
    auto_approve: list[str] | None = Field(
        default=None, description="Write capabilities that run without asking."
    )
    mcp_allow_destructive: bool | None = Field(
        default=None, description="Let MCP clients run delete actions."
    )


class AgentToolInfo(BaseModel):
    name: str
    module: str
    summary: str
    effect: Effect
    plugin_id: str | None
    core: bool = Field(description="Always bound in the assistant.")
    mcp: bool = Field(description="Also offered to MCP clients.")
    confirm: bool = Field(
        description="Changes data behind a confirmation card (memory tools never ask)."
    )
    always_ask: bool = Field(
        default=False, description="The card is never skipped (it cannot be auto-approved)."
    )


class AgentToolCatalog(BaseModel):
    items: list[AgentToolInfo]


class AgentSkillInfo(BaseModel):
    name: str
    title: dict[str, str]
    command: str | None
    description: str
    module: str


class AgentSkillList(BaseModel):
    items: list[AgentSkillInfo]


class AgentSeenResult(BaseModel):
    seen: bool = Field(description="A routine run's conversation was unread until now.")


class AgentStopResult(BaseModel):
    stopped: bool


# --- streaming routes (not capabilities) --------------------------------------------------


class MessageReference(BaseModel):
    """A skill picked with `/` (the text holds it as `/<label>`; `id` is its name), or a course,
    term or file picked with `@` (the text holds it as `@<label>`)."""

    kind: Literal["skill", "course", "term", "file"] = Field(description="What was picked")
    id: str = Field(min_length=1, max_length=64, description="The skill's name or the id")
    label: str = Field(min_length=1, max_length=200, description="As written in the text")


class SendMessageBody(BaseModel):
    text: str = Field(default="", max_length=20_000)
    attachment_ids: list[str] = Field(default_factory=list, max_length=10)
    references: list[MessageReference] = Field(default_factory=list, max_length=20)


class EditMessageBody(BaseModel):
    text: str = Field(default="", max_length=20_000)
    references: list[MessageReference] | None = Field(
        default=None,
        max_length=20,
        description="Replaces its skills and references; null keeps them.",
    )


class Decision(BaseModel):
    proposal_id: str
    decision: Literal["approve", "reject", "edit", "answer"]
    args: dict[str, Any] | None = None
    answer: str | None = Field(
        default=None, max_length=2000, description="The reply to a question (`answer`)."
    )
    remember: bool = False
    reason: str | None = Field(default=None, max_length=1000)
    keep: dict[str, bool] | None = Field(
        default=None,
        description="The user's choices on the card's `preview.conflicts`: key → keep what is "
        "there (approve or edit).",
    )


class CompactBody(BaseModel):
    focus: str = Field(default="", max_length=1000, description="What the summary should keep.")


class DecideBody(BaseModel):
    decision: Literal["approve", "reject", "edit", "answer"]
    args: dict[str, Any] | None = None
    answer: str | None = Field(
        default=None, max_length=2000, description="The reply to a question (`answer`)."
    )
    remember: bool = False
    reason: str | None = Field(default=None, max_length=1000)
    keep: dict[str, bool] | None = Field(
        default=None,
        description="The user's choices on the card's `preview.conflicts`: key → keep what is "
        "there (approve or edit).",
    )


class DecideManyBody(BaseModel):
    decisions: list[Decision] = Field(min_length=1, max_length=20)


SuggestionCode = Literal[
    "overdue",
    "due_today",
    "due_tomorrow",
    "due_soon",
    "classes_today",
    "import_syllabus",
    "grade_target",
    "week_deadlines",
    "term_gpa",
    "gpa",
    "history",
]


class Suggestion(BaseModel):
    """A starting point above the input box (M12 §6.1). The client words it from `code` and
    `params` unless the small model already did (`text`)."""

    key: str = Field(description="The fact it is about, stable while the fact holds.")
    code: SuggestionCode
    params: dict[str, str] = Field(default_factory=dict)
    course_id: str | None = None
    text: str | None = Field(default=None, description="The small model's wording, if any.")


class SuggestionList(BaseModel):
    items: list[Suggestion]


class WordedQuestion(BaseModel):
    fact: int | None = Field(
        description="Number of the fact the question is about; null for one from the recent "
        "conversations."
    )
    course: str | None = Field(
        default=None, description="Code of the course it is about, exactly as listed, if any."
    )
    text: str = Field(description="The question, as the student would type it.")


class SuggestionWording(BaseModel):
    questions: list[WordedQuestion]
