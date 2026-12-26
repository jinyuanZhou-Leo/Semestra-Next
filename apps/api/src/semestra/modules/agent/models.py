from datetime import datetime
from typing import Any

from sqlalchemy import JSON, CheckConstraint, ForeignKey, Index, Integer, String, text
from sqlalchemy.orm import Mapped, mapped_column

from semestra.core.db import Base, OwnedMixin, new_id


class AgentSession(Base, OwnedMixin):
    """One assistant conversation (M12 §2). `state` holds what the loop keeps between requests:
    the summary of compacted turns and the tool-call counts of the current user message."""

    __tablename__ = "agent_sessions"
    __table_args__ = (
        Index("ix_agent_sessions_user_updated", "user_id", "updated_at"),
        Index("ux_agent_sessions_user_client_key", "user_id", "client_key", unique=True),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str | None] = mapped_column(String, default=None)
    title: Mapped[str | None] = mapped_column(String, default=None)
    # The page scope the session was started from: {program_id, term_id?}.
    scope: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    # The model picked for this conversation in the input box: {provider_id, model}; None
    # follows the AI settings' choice for Sem (M12 §6.1).
    model: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    pinned: Mapped[bool] = mapped_column(default=False)
    # A temporary chat neither reads nor writes memories (M12 记忆).
    temporary: Mapped[bool] = mapped_column(default=False)
    # When Auto Dream last read the conversation for memories (`memory.dream`).
    memory_processed_at: Mapped[datetime | None] = mapped_column(default=None)
    # {summary: str | None, summarized_until: message id | None,
    #  turn: {last_call, repeats} (see `loop.Counters`),
    #  memory: the memories as the conversation started (`memory.snapshot`)}
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column()
    updated_at: Mapped[datetime] = mapped_column()
    archived_at: Mapped[datetime | None] = mapped_column(default=None)
    # The client's key for the new conversation: creating it twice returns this one (M12 §4).
    client_key: Mapped[str | None] = mapped_column(String, default=None)

    def set_pinned(self, pinned: bool) -> None:
        """Archived is out of the way: an archived conversation is never pinned, so the archived
        list has no pinned group (and Pin is hidden there, so nobody could unpin it)."""
        self.pinned = pinned and self.archived_at is None

    def set_archived(self, at: datetime | None) -> None:
        self.archived_at = at
        self.set_pinned(self.pinned)  # archiving unpins


class AgentMessage(Base, OwnedMixin):
    """One message of the transcript. `content` is what the UI shows, a list of blocks: text,
    reasoning, image_ref, file_ref, skill, reference, note, timing, paused, interrupted (an
    unfinished answer: stopped or ended by an error), routine, previous_run, trigger. Tool calls
    are rows of their own (`AgentCall`).
    `model_parts` is what the model sees: the Pydantic AI message of an assistant or tool row
    (`history.dump`); user rows are rendered from their blocks (`history.user_request`)."""

    __tablename__ = "agent_messages"
    __table_args__ = (Index("ix_agent_messages_session_created", "session_id", "created_at"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_sessions.id", ondelete="CASCADE")
    )
    role: Mapped[str] = mapped_column(String)  # 'user' | 'assistant' | 'tool'
    content: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    model_parts: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, default=None)
    model: Mapped[str | None] = mapped_column(String, default=None)
    input_tokens: Mapped[int | None] = mapped_column(Integer, default=None)
    output_tokens: Mapped[int | None] = mapped_column(Integer, default=None)
    created_at: Mapped[datetime] = mapped_column()

    @property
    def is_typed(self) -> bool:
        """A user row the person wrote (rows of only `note` blocks are added by Semestra)."""
        return self.role == "user" and any(b.get("type") != "note" for b in self.content)


class AgentCall(Base, OwnedMixin):
    """One tool call of an answer (M12 §3.5): the single record of what the model asked for,
    whether it waits for the user's decision (a card), and what it did. The model's own copy of
    the call and its result stays in `AgentMessage.model_parts` (what is replayed to it); the
    chat, the regenerate and edit rules and the stream read this row. Its status changes only
    through `calls.move`, along `calls.NEXT`."""

    __tablename__ = "agent_calls"
    __table_args__ = (
        Index("ix_agent_calls_session", "session_id"),
        CheckConstraint(
            "status IN ('called', 'pending', 'executing', 'executed', 'failed', 'rejected')",
            name="ck_agent_calls_status",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_sessions.id", ondelete="CASCADE")
    )
    # The assistant row whose response made the call, and the call's place in it.
    message_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_messages.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer, default=0)
    # The provider's id: unique only within one response (`history.open_calls`).
    call_id: Mapped[str] = mapped_column(String)
    # The capability's name (`tools.capability_name`), or one of the loop's own tools.
    capability: Mapped[str] = mapped_column(String)
    # As called; for a card, with the arguments filled in from the conversation, and once
    # decided, what ran (the user may edit them).
    args: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # A card: the call waited (or waits) for the user's decision.
    card: Mapped[bool] = mapped_column(default=False)
    preview: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    # `calls.CallStatus`; `calls.shown_status` adds what time and a lost turn make of it.
    status: Mapped[str] = mapped_column(String, default="called")
    error_code: Mapped[str | None] = mapped_column(String, default=None)
    # A change to the user's data, whether or not it went through; and whether it changed it.
    write: Mapped[bool] = mapped_column(default=False)
    changed: Mapped[bool] = mapped_column(default=False)
    # A card's outcome as the model gets it when the run resumes (`calls.outcome`).
    result: Mapped[Any] = mapped_column(JSON, default=None, nullable=True)
    # The chat's names and counts for the step once it ran (`display.describe`).
    display: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None, nullable=True)
    # What a memory call saved, updated or forgot (the chat offers to undo it).
    memory: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None, nullable=True)
    # The files the result quoted (M07 citations: `[[cite:<id>]]` in the answer).
    citations: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # The uncut result when the model got it cut (`read_tool_result` reads on in it). Deferred:
    # it can be large, and the rows of a conversation are read every turn (`calls.full_result`
    # reads it when asked for).
    full: Mapped[str | None] = mapped_column(String, default=None, deferred=True)
    # The user note that told the model a card's outcome, when the conversation had moved on
    # before the decision: what ran belongs to the answer of that note (regenerate, edit).
    note_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("agent_messages.id", ondelete="SET NULL"), default=None, index=True
    )
    decided_at: Mapped[datetime | None] = mapped_column(default=None)
    executed_at: Mapped[datetime | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column()


class AgentAttachment(Base, OwnedMixin):
    """A file or image dropped into the composer; counted in the storage quota."""

    __tablename__ = "agent_attachments"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_sessions.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[str] = mapped_column(String)  # 'image' | 'file'
    name: Mapped[str] = mapped_column(String)
    storage_key: Mapped[str] = mapped_column(String)
    mime: Mapped[str] = mapped_column(String)
    size: Mapped[int] = mapped_column(Integer)
    file_item_id: Mapped[str | None] = mapped_column(String, default=None)
    # A course file picked with `@` (no `storage_key`): the version of it whose text the pages
    # copy. One snapshot per conversation and version; `size` is the copied text's bytes.
    file_document_id: Mapped[str | None] = mapped_column(String, default=None)
    created_at: Mapped[datetime] = mapped_column()
    # When a message first carried it; unsent uploads (null) are removed after a day.
    sent_at: Mapped[datetime | None] = mapped_column(default=None)
    # Read on upload with M07's parser (`attachments.py`): the detected kind (pdf, docx, ics,
    # image, ...), the number of pages stored in `agent_attachment_pages`, or why it failed.
    doc_kind: Mapped[str | None] = mapped_column(String, default=None)
    page_count: Mapped[int | None] = mapped_column(Integer, default=None)
    parse_error: Mapped[str | None] = mapped_column(String, default=None)
    # Of the stored pages, found once when they are stored: their characters and their headings
    # (M07 `documents.outline_of`: level, title, page). The model is given them on every turn.
    char_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    outline: Mapped[list[Any]] = mapped_column(JSON, default=list, server_default="[]")


class AgentAttachmentPage(Base, OwnedMixin):
    """One page of an attachment as markdown (M12 实现说明). Not chunked or indexed: saving the
    attachment to the course's files does that."""

    __tablename__ = "agent_attachment_pages"

    attachment_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_attachments.id", ondelete="CASCADE"), primary_key=True
    )
    page_no: Mapped[int] = mapped_column(Integer, primary_key=True)
    markdown: Mapped[str] = mapped_column(String, default="")
    # A scanned page without a text layer: its markdown is empty.
    needs_ocr: Mapped[bool] = mapped_column(default=False)
    # The page as a model sees it (`PageRenderer.model_image`), rendered once on upload for the
    # first scanned pages and the first parts of an image (`attachments.SHOWN_IMAGES`).
    image_key: Mapped[str | None] = mapped_column(String, default=None)
    image_type: Mapped[str | None] = mapped_column(String, default=None)


class AgentPreferences(Base):
    __tablename__ = "agent_preferences"

    user_id: Mapped[str] = mapped_column(
        String, ForeignKey("auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    auto_approve: Mapped[list[str]] = mapped_column(JSON, default=list)
    mcp_allow_destructive: Mapped[bool] = mapped_column(default=False)
    updated_at: Mapped[datetime] = mapped_column()
    # When Auto Dream last tidied the memories (`memory.dream`): at most once a day.
    memory_dreamed_at: Mapped[datetime | None] = mapped_column(default=None)


class AgentMemory(Base, OwnedMixin):
    """One thing Sem remembers about the user across conversations (M12 记忆): who they are, how
    they want Sem to work, what they are working towards, or where to find something outside the
    app. The structured data (courses, grades, the timetable) is never copied here."""

    __tablename__ = "agent_memories"
    __table_args__ = (
        Index("ix_agent_memories_user_updated", "user_id", "updated_at"),
        Index("ux_agent_memories_user_name", "user_id", "name", unique=True),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    # A kebab-case handle the model picks: how it updates, reads and links (`[[name]]`) a memory.
    name: Mapped[str] = mapped_column(String)
    type: Mapped[str] = mapped_column(String)  # user | feedback | project | reference
    # One line: what the index in the prompt shows.
    description: Mapped[str] = mapped_column(String)
    # The detail, read on demand with `agent.memory.get`; empty when the line says it all.
    body: Mapped[str] = mapped_column(String, default="")
    # The conversation it came from; kept when that conversation is deleted.
    source_session_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("agent_sessions.id", ondelete="SET NULL"), default=None, index=True
    )
    created_at: Mapped[datetime] = mapped_column()
    updated_at: Mapped[datetime] = mapped_column()


class AgentSuggestions(Base, OwnedMixin):
    """The small model's wording of the starting points above the input box for one Program
    (M12 §6.1): rewritten at most twice a day, shown while the facts they speak of still hold."""

    __tablename__ = "agent_suggestions"
    __table_args__ = (
        Index("ux_agent_suggestions_user_program", "user_id", "program_id", unique=True),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str] = mapped_column(
        String, ForeignKey("academics_programs.id", ondelete="CASCADE"), index=True
    )
    locale: Mapped[str] = mapped_column(String)
    # [{key, course_id, text}]: `key` names the fact a question is about (null: from history).
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    generated_at: Mapped[datetime] = mapped_column()


class AgentMcpChange(Base, OwnedMixin):
    """A change an MCP client made with one of the user's API tokens (M12 §5): what "Recent
    changes" lists. Kept for `mcp_changes.RETENTION` whatever happens to the token: the record
    matters most after a connection is revoked."""

    __tablename__ = "agent_mcp_changes"
    __table_args__ = (
        Index("ix_agent_mcp_changes_user_created", "user_id", "created_at"),
        Index("ix_agent_mcp_changes_token_created", "token_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    # Cleared when the token row is deleted (30 days after it is revoked or expires).
    token_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("auth_personal_access_tokens.id", ondelete="SET NULL")
    )
    # The connection's name when the change was made, shown once the token is gone.
    client: Mapped[str] = mapped_column(String)
    capability: Mapped[str] = mapped_column(String)
    # The names of what it changed, as the chat shows them (`display.labels`); may be empty.
    target: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column()


class AgentRoutine(Base, OwnedMixin):
    """A prompt Sem runs on its own at set times (M12 自动任务): each run is a new conversation
    in the Program, its result pushed to the user. `next_run_at` (UTC) is when the tick picks it
    up next; empty while it is off or once a `once` routine has run."""

    __tablename__ = "agent_routines"
    __table_args__ = (
        Index("ix_agent_routines_due", "enabled", "next_run_at"),
        CheckConstraint(
            "(schedule IS NULL) <> (event IS NULL)", name="ck_agent_routines_one_trigger"
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str] = mapped_column(
        String, ForeignKey("academics_programs.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String)
    # What is sent, as the input box sends it: the text (with `/skill` and `@name` in it) and
    # what was picked with `/` and `@` (`MessageReference`s).
    prompt: Mapped[str] = mapped_column(String)
    references: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # When it runs: at set times (`routines.rules.Schedule`: {kind, time, date?, weekdays?, day?}
    # in the Program's time zone) or when something happens (`routines.rules.EventTrigger`:
    # {kind, course_ids, inbox, lead}); exactly one of the two.
    schedule: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    event: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), default=None)
    # The preset it was added from (`presets.PRESETS`); it never changes the routine afterwards.
    preset: Mapped[str | None] = mapped_column(String, default=None)
    # What its runs may do without anyone there (`routines.rules.Permission`): read | draft |
    # write | all. A run never shows a card; what this does not allow is not run.
    permission: Mapped[str] = mapped_column(String, default="draft", server_default="draft")
    enabled: Mapped[bool] = mapped_column(default=True)
    next_run_at: Mapped[datetime | None] = mapped_column(default=None)
    # When it was last turned on: only what happens after it starts runs.
    armed_at: Mapped[datetime | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column()
    updated_at: Mapped[datetime] = mapped_column()


class AgentRoutineRun(Base, OwnedMixin):
    """One time a routine ran, or should have: what the routine's history lists."""

    __tablename__ = "agent_routine_runs"
    __table_args__ = (
        Index("ix_agent_routine_runs_routine_created", "routine_id", "created_at"),
        # A scheduled time runs once, however many ticks see it.
        Index(
            "ux_agent_routine_runs_scheduled", "routine_id", "scheduled_for", "manual", unique=True
        ),
        # What happens gathers in one waiting run of a routine (`routines.triggers._gather`).
        Index(
            "ux_agent_routine_runs_queued",
            "routine_id",
            unique=True,
            sqlite_where=text("status = 'queued'"),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    routine_id: Mapped[str] = mapped_column(
        String, ForeignKey("agent_routines.id", ondelete="CASCADE")
    )
    # When it was due (or when "Run now" was pressed).
    scheduled_for: Mapped[datetime] = mapped_column()
    manual: Mapped[bool] = mapped_column(default=False)
    # queued (an event's run, gathering what else happens before it starts) | running | done |
    # quiet (nothing new to tell) | failed | skipped | missed
    status: Mapped[str] = mapped_column(String)
    reason: Mapped[str | None] = mapped_column(String, default=None)  # an error code
    # The conversation it ran in; none when it was skipped or missed. Kept when deleted.
    session_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("agent_sessions.id", ondelete="SET NULL"), default=None, index=True
    )
    # What happened, for an event's run: [{event, course_id, id, title, url, at}].
    trigger: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSON(none_as_null=True), default=None
    )
    # Capabilities the run wanted but the routine may not use (its permission): not run.
    skipped: Mapped[list[str] | None] = mapped_column(JSON(none_as_null=True), default=None)
    # The first time the user opened that conversation (the unread dot until then).
    seen_at: Mapped[datetime | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column()


class AgentPresetOff(Base, OwnedMixin):
    """A preset routine the user turned off for the whole account: Semestra still adds it to a
    Program on its own, but off. Only the announcement routine, for users who had turned off
    reading announcements before it was a routine (migration 0093)."""

    __tablename__ = "agent_preset_off"
    __table_args__ = (Index("ux_agent_preset_off", "user_id", "preset", unique=True),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    preset: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column()


class AgentPresetOffer(Base, OwnedMixin):
    """A preset routine Semestra added to a Program on its own (the announcement routine when
    the Program is bound to a learning platform, M12 自动任务): added once, so one the user
    deleted is not added again."""

    __tablename__ = "agent_preset_offers"
    __table_args__ = (Index("ux_agent_preset_offers", "program_id", "preset", unique=True),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str] = mapped_column(
        String, ForeignKey("academics_programs.id", ondelete="CASCADE")
    )
    preset: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column()
