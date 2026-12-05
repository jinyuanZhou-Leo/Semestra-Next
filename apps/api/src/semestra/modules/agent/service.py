"""Sessions, transcript rows, proposals, attachments and preferences (M12 §2, §4)."""

from collections.abc import Callable, Sequence
from datetime import timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError

from semestra.core.capability import Capability, registry
from semestra.core.context import Ctx, ScopeRef, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.storage import delete_after_commit, get_storage, storage_usage_provider
from semestra.modules.agent import history, shown, skills
from semestra.modules.agent.models import (
    AgentAttachment,
    AgentAttachmentPage,
    AgentMessage,
    AgentPreferences,
    AgentProposal,
    AgentRoutine,
    AgentRoutineRun,
    AgentSession,
)
from semestra.modules.agent.routines import states as routine_states
from semestra.modules.agent.schemas import (
    AgentAttachmentOut,
    AgentMessageOut,
    AgentPreferencesOut,
    AgentPreferenceUpdateInput,
    AgentProposalOut,
    AgentScope,
    AgentSessionDetail,
    AgentSessionListInput,
    AgentSessionOut,
    AgentSessionUpdateInput,
    CompactionOut,
    ContextUsage,
    MessageReference,
    SessionRoutine,
)

PROPOSAL_TTL = timedelta(hours=24)


# --- sessions -------------------------------------------------------------------------------


def session_out(row: AgentSession, routine: SessionRoutine | None = None) -> AgentSessionOut:
    return AgentSessionOut(
        id=row.id,
        title=row.title,
        program_id=row.program_id,
        scope=AgentScope.model_validate(row.scope) if row.scope else None,
        pinned=row.pinned,
        temporary=row.temporary,
        created_at=row.created_at,
        updated_at=row.updated_at,
        archived_at=row.archived_at,
        routine=routine,
    )


async def routine_runs(ctx: Ctx, session_ids: Sequence[str]) -> dict[str, SessionRoutine]:
    """The routine run each of these conversations is, if any, with the Program's day it ran."""
    if not session_ids:
        return {}
    rows = await ctx.db.execute(
        select(AgentRoutineRun, AgentRoutine.program_id)
        .join(AgentRoutine, AgentRoutine.id == AgentRoutineRun.routine_id)
        .where(AgentRoutineRun.user_id == ctx.user_id, AgentRoutineRun.session_id.in_(session_ids))
    )
    from semestra.modules.academics import service as academics

    zones: dict[str, ZoneInfo] = {}
    out: dict[str, SessionRoutine] = {}
    for run, program_id in rows:
        if run.session_id is None:
            continue
        if program_id not in zones:
            program = await ctx.run(academics.get_program_row, program_id)
            zones[program_id] = ZoneInfo(program.timezone)
        out[run.session_id] = SessionRoutine(
            routine_id=run.routine_id,
            scheduled_for=run.scheduled_for,
            day=run.scheduled_for.astimezone(zones[program_id]).date(),
            unread=routine_states.is_unread(run),
        )
    return out


async def session_out_with_routine(ctx: Ctx, row: AgentSession) -> AgentSessionOut:
    return session_out(row, (await routine_runs(ctx, [row.id])).get(row.id))


def scope_ref(row: AgentSession) -> ScopeRef | None:
    if not row.scope:
        return None
    return ScopeRef(row.scope["program_id"], row.scope.get("term_id"))


async def check_scope(ctx: Ctx, scope: AgentScope | None) -> None:
    """The scope must be the user's own Program and term."""
    if scope is None:
        return
    from semestra.modules.academics import service as academics

    await ctx.run(academics.get_program_row, scope.program_id)
    if scope.term_id:
        term = await ctx.run(academics.get_term_row, scope.term_id)
        if term.program_id != scope.program_id:
            raise not_found()


async def chip_blocks(
    ctx: Ctx,
    session_id: str,
    refs: Sequence[MessageReference],
    previous: Sequence[dict[str, Any]] = (),
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The `skill` and `reference` blocks of what was picked with `/` and `@`, each once.

    A skill brings its workflow and tools; one the user cannot use (now) is refused. A course
    file is kept as an attachment of the message (`attachments.snapshot_file`), its id in the
    block. A course, term or file that is not the user's (deleted since, or never theirs) is
    left out: the text still says `@<label>`. `previous` are the blocks of the message being
    edited: skills and files it already had keep their blocks (and snapshots), so an edit never
    fails over a skill that is no longer available or reads a file again.
    """
    from semestra.modules.academics import service as academics
    from semestra.modules.agent import attachments as chat_attachments

    kept_skills = {b.get("name"): b for b in previous if b.get("type") == "skill"}
    kept_files = {
        b.get("id"): b for b in previous if b.get("type") == "reference" and b.get("kind") == "file"
    }
    skill_blocks: list[dict[str, Any]] = []
    reference_blocks: list[dict[str, Any]] = []
    unique = list({(r.kind, r.id): r for r in refs}.values())
    visible: dict[str, skills.Skill] = {}
    if any(r.kind == "skill" and r.id not in kept_skills for r in unique):
        visible = {s.name: s for s in skills.visible_skills(await registry.available(ctx, "agent"))}
    for ref in unique:
        if ref.kind == "skill":
            if (kept := kept_skills.get(ref.id)) is not None:
                skill_blocks.append({**kept, "label": ref.label})
                continue
            skill = visible.get(ref.id)
            if skill is None:
                raise not_found("skill", ref.id)
            skill_blocks.append(
                {
                    "type": "skill",
                    "name": skill.name,
                    "title": skill.title,
                    "label": ref.label,
                    "body": skill.body,
                    "tools": list(skill.tools),
                }
            )
        elif ref.kind == "file":
            if (kept := kept_files.get(ref.id)) is not None:
                reference_blocks.append({**kept, "label": ref.label})
                continue
            att = await chat_attachments.snapshot_file(ctx, session_id, ref.id)
            if att is not None:
                reference_blocks.append(
                    {
                        "type": "reference",
                        "kind": "file",
                        "id": ref.id,
                        "label": ref.label,
                        "attachment_id": att.id,
                    }
                )
        else:
            get = academics.get_course_row if ref.kind == "course" else academics.get_term_row
            try:
                await ctx.run(_load_row, get, ref.id)
            except AppError:
                continue
            reference_blocks.append(
                {"type": "reference", "kind": ref.kind, "id": ref.id, "label": ref.label}
            )
    return skill_blocks, reference_blocks


def _load_row(ctx: SyncCtx, get: Callable[[SyncCtx, str], object], row_id: str) -> object:
    return get(ctx, row_id)


async def get_session_row(ctx: Ctx, session_id: str) -> AgentSession:
    row = await ctx.db.get(AgentSession, session_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("session", session_id)
    return row


async def list_sessions(ctx: Ctx, inp: AgentSessionListInput) -> list[AgentSessionOut]:
    stmt = select(AgentSession).where(AgentSession.user_id == ctx.user_id)
    stmt = stmt.where(
        AgentSession.archived_at.is_not(None)
        if inp.archived
        else AgentSession.archived_at.is_(None)
    )
    if inp.query:
        stmt = stmt.where(func.lower(AgentSession.title).contains(inp.query.lower()))
    stmt = stmt.order_by(AgentSession.updated_at.desc()).limit(inp.limit)
    rows = (await ctx.db.scalars(stmt)).all()
    runs = await routine_runs(ctx, [r.id for r in rows])
    return [session_out(r, runs.get(r.id)) for r in rows]


async def create_session(
    ctx: Ctx,
    scope: AgentScope | None,
    client_key: str | None = None,
    *,
    temporary: bool = False,
) -> AgentSession:
    await check_scope(ctx, scope)
    if client_key is not None and (existing := await _session_by_key(ctx, client_key)):
        return existing
    row = AgentSession(
        user_id=ctx.user_id,
        temporary=temporary,
        program_id=scope.program_id if scope else None,
        scope=scope.model_dump() if scope else None,
        state={},
        client_key=client_key,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    try:
        async with ctx.db.begin_nested():
            ctx.db.add(row)
            await ctx.db.flush()
    except IntegrityError:
        # A concurrent request with the same key won (unique per user): use its session.
        existing = await _session_by_key(ctx, client_key or "")
        if existing is None:
            raise
        return existing
    return row


async def _session_by_key(ctx: Ctx, client_key: str) -> AgentSession | None:
    return await ctx.db.scalar(
        select(AgentSession).where(
            AgentSession.user_id == ctx.user_id, AgentSession.client_key == client_key
        )
    )


async def update_session(ctx: Ctx, inp: AgentSessionUpdateInput) -> AgentSession:
    row = await get_session_row(ctx, inp.id)
    fields = inp.model_fields_set
    if "title" in fields:
        row.title = (inp.title or "").strip() or None
    if "pinned" in fields and inp.pinned is not None:
        row.pinned = inp.pinned
    if "archived" in fields and inp.archived is not None:
        row.archived_at = ctx.now if inp.archived else None
    if "scope" in fields:
        await check_scope(ctx, inp.scope)
        row.scope = inp.scope.model_dump() if inp.scope else None
        row.program_id = inp.scope.program_id if inp.scope else None
    await ctx.db.flush()
    return row


async def delete_session(ctx: Ctx, session_id: str) -> None:
    row = await get_session_row(ctx, session_id)
    if ctx.state.agent.generating(row.id):
        raise AppError("agent.busy", 429)
    atts = (
        await ctx.db.scalars(select(AgentAttachment).where(AgentAttachment.session_id == row.id))
    ).all()
    keys = await stored_keys(ctx, atts)
    await ctx.db.execute(delete(AgentProposal).where(AgentProposal.session_id == row.id))
    await ctx.db.execute(delete(AgentAttachment).where(AgentAttachment.session_id == row.id))
    await ctx.db.execute(delete(AgentMessage).where(AgentMessage.session_id == row.id))
    await ctx.db.delete(row)
    delete_after_commit(ctx, keys)


# --- transcript ----------------------------------------------------------------------------


async def messages(ctx: Ctx, session_id: str) -> list[AgentMessage]:
    stmt = (
        select(AgentMessage)
        .where(AgentMessage.session_id == session_id, AgentMessage.user_id == ctx.user_id)
        .order_by(AgentMessage.created_at, AgentMessage.id)
    )
    return list((await ctx.db.scalars(stmt)).all())


async def last_message_id(ctx: Ctx, session_id: str) -> str | None:
    stmt = (
        select(AgentMessage.id)
        .where(AgentMessage.session_id == session_id, AgentMessage.user_id == ctx.user_id)
        .order_by(AgentMessage.created_at.desc(), AgentMessage.id.desc())
        .limit(1)
    )
    return await ctx.db.scalar(stmt)


def add_message(
    ctx: Ctx,
    session: AgentSession,
    role: str,
    content: list[dict[str, Any]],
    *,
    message_id: str | None = None,
    model: str | None = None,
    input_tokens: int | None = None,
    output_tokens: int | None = None,
    model_parts: list[dict[str, Any]] | None = None,
) -> AgentMessage:
    row = AgentMessage(
        user_id=ctx.user_id,
        session_id=session.id,
        role=role,
        content=content,
        model_parts=model_parts,
        model=model,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        created_at=ctx.now,
    )
    if message_id is not None:
        row.id = message_id
    ctx.db.add(row)
    session.updated_at = ctx.now
    return row


# What the transcript leaves out of a tool result: the text the model got (`content`, kept in
# `model_parts`) and the uncut text `read_tool_result` reads (`full`). The UI shows neither, and
# a long conversation would send megabytes of them on every reload.
_MODEL_ONLY = frozenset({"content", "full"})


def _public_block(block: dict[str, Any]) -> dict[str, Any]:
    # (Signatures and other provider data of reasoning live in `model_parts`, never sent here.)
    if block.get("type") == "tool_result":
        return {k: v for k, v in block.items() if k not in _MODEL_ONLY}
    return block


def message_out(row: AgentMessage) -> AgentMessageOut:
    return AgentMessageOut(
        id=row.id,
        role=row.role,  # pyright: ignore[reportArgumentType]
        content=[_public_block(b) for b in row.content],
        model=row.model,
        input_tokens=row.input_tokens,
        output_tokens=row.output_tokens,
        created_at=row.created_at,
    )


def reset_turn(session: AgentSession) -> None:
    """A new user message (or Continue): the tool-call counts of the loop start afresh."""
    st = dict(session.state or {})
    st.pop("turn", None)
    session.state = st


async def edit_message(
    ctx: Ctx,
    session: AgentSession,
    message_id: str,
    text: str,
    references: Sequence[MessageReference] | None = None,
) -> None:
    """Replaces the text of one of the user's messages (and what it picked with `/` and `@`,
    unless None) and drops everything after it: later messages and their proposals (pending
    cards included). Changes that already ran stay: they are listed in a `note` block on the
    edited message so the model does not repeat them. Attachments are kept; attachments only the
    dropped messages used are deleted."""
    rows = await messages(ctx, session.id)
    index = next(
        (i for i, r in enumerate(rows) if r.id == message_id and history.is_typed(r)), None
    )
    if index is None:
        raise not_found()
    row = rows[index]
    text = text.strip()
    blocks = [dict(b) for b in row.content]
    if references is None:
        skill_blocks = [b for b in blocks if b.get("type") == "skill"]
        reference_blocks = [b for b in blocks if b.get("type") == "reference"]
    else:
        skill_blocks, reference_blocks = await chip_blocks(ctx, session.id, references, blocks)
    rest = [b for b in blocks if b.get("type") not in ("skill", "text", "reference")]
    text_blocks = [{"type": "text", "text": text}] if text else []
    blocks = skill_blocks + text_blocks + reference_blocks + rest
    if not any(b.get("type") != "note" for b in blocks):
        raise AppError("common.validation", 422, errors=[{"loc": ["text"], "code": "missing"}])

    later = rows[index + 1 :]
    dropped = [r.id for r in later]
    props = [p for p in await proposals(ctx, session.id) if p.message_id in dropped]
    done = applied_writes(later, props)
    if done:
        # The model no longer sees those turns; it must not do the same thing again.
        blocks.append(
            {
                "type": "note",
                "text": "Already done earlier in this conversation, before the user edited this "
                "message (not undone): " + "; ".join(done),
            }
        )
    if dropped:
        await ctx.db.execute(delete(AgentProposal).where(AgentProposal.message_id.in_(dropped)))
        await ctx.db.execute(delete(AgentMessage).where(AgentMessage.id.in_(dropped)))
    await _drop_unreferenced_attachments(ctx, session, [*rows[:index], row], later, blocks)
    row.content = blocks
    row.created_at = ctx.now  # what the `[Sent …]` note shows
    st = dict(session.state or {})
    st.pop("turn", None)
    kept = {r.id for r in rows[:index]}
    if st.get("summarized_until") and st["summarized_until"] not in kept:
        # The summary covered messages that are gone or changed.
        for key in ("summary", "summarized_until", "revealed", "context"):
            st.pop(key, None)
    if st.get("cleared_until") and st["cleared_until"] not in kept:
        st.pop("cleared_until", None)
    session.state = st
    session.updated_at = ctx.now
    await ctx.db.flush()


def applied_writes(rows: Sequence[AgentMessage], props: Sequence[AgentProposal]) -> list[str]:
    """The writes in these rows that changed data: executed proposals and auto-approved calls
    whose result says so, as `capability(args)`."""
    from semestra.modules.agent import tools

    results = {b["call_id"]: b for r in rows for b in r.content if b.get("type") == "tool_result"}
    # An answered question (`ask_user`) is stored as executed too, but changed nothing.
    executed = {
        p.call_id: p for p in props if p.status == "executed" and p.capability != tools.ASK_USER
    }
    out: list[str] = []
    for r in rows:
        for b in r.content:
            late = b.get("late") if b.get("type") == "note" else None
            if late and late.get("ran") and late.get("ok"):
                # A card of an earlier answer, decided after the conversation moved on.
                out.append(f"{late['capability']}({tools.summarize_args(late.get('args') or {})})")
            if b.get("type") != "tool_call":
                continue
            prop = executed.get(b["id"])
            result = results.get(b["id"])
            if prop is not None:
                out.append(f"{prop.capability}({tools.summarize_args(prop.args)})")
            elif result is not None and result.get("changed"):
                name = tools.capability_name(b["name"])
                out.append(f"{name}({tools.summarize_args(b.get('args') or {})})")
    return out


def last_answer(rows: Sequence[AgentMessage]) -> list[AgentMessage] | None:
    """The rows after the user's last own message (notes Semestra added do not count): what
    regenerating replaces. None when there is no such message."""
    last_user = max((i for i, r in enumerate(rows) if history.is_typed(r)), default=None)
    return None if last_user is None else list(rows[last_user + 1 :])


def changed_data(rows: Sequence[AgentMessage], props: Sequence[AgentProposal]) -> bool:
    """Whether anything in these rows changed the user's data: a decided card, a card of an
    earlier answer decided here (its late note), or a write that ran without a card. A write call
    with neither a proposal nor a result may have run before the stream was cut: count it too."""
    from semestra.modules.agent import tools

    if any(p.status in ("executed", "failed") and p.capability != tools.ASK_USER for p in props):
        return True
    results = {b["call_id"]: b for r in rows for b in r.content if b.get("type") == "tool_result"}
    proposed = {p.call_id for p in props}
    for r in rows:
        for b in r.content:
            if b.get("type") == "note" and (b.get("late") or {}).get("ran"):
                return True
            if b.get("type") != "tool_call" or b["id"] in proposed:
                continue
            cap = capability(tools.capability_name(b["name"]))
            if cap is None or cap.effect == "read":
                continue
            result = results.get(b["id"])
            if result is None or result.get("changed"):
                return True
    return False


def regenerable(rows: Sequence[AgentMessage], props: Sequence[AgentProposal]) -> str | None:
    """The answer the user can regenerate (its first row's id): the last one, unless it changed
    data. The chat shows the button from this, so it never offers what the server refuses."""
    after = last_answer(rows)
    first = next((r for r in after or [] if r.role == "assistant"), None)
    if after is None or first is None:
        return None
    ids = {r.id for r in after}
    return None if changed_data(after, [p for p in props if p.message_id in ids]) else first.id


async def _drop_unreferenced_attachments(
    ctx: Ctx,
    session: AgentSession,
    kept: Sequence[AgentMessage],
    dropped: Sequence[AgentMessage],
    edited: list[dict[str, Any]],
) -> None:
    """Attachments only the dropped messages referred to: removed with their files, so they stop
    counting against the storage quota. Unsent uploads (referred to by nothing) stay."""
    # The edited message's own earlier blocks too: a file picked with `@` may be gone from it.
    gone = {b.get("attachment_id") for r in [*kept[-1:], *dropped] for b in r.content} - {None}
    still = {b.get("attachment_id") for r in kept[:-1] for b in r.content}
    still |= {b.get("attachment_id") for b in edited}
    ids = gone - still
    if not ids:
        return
    rows = [a for a in await attachments(ctx, session.id) if a.id in ids]
    keys = await stored_keys(ctx, rows)
    for a in rows:
        await ctx.db.delete(a)
    delete_after_commit(ctx, keys)


# --- proposals -----------------------------------------------------------------------------


def capability(name: str) -> Capability | None:
    try:
        return registry.get(name)
    except AppError:
        return None


def proposal_out(row: AgentProposal) -> AgentProposalOut:
    cap = capability(row.capability)
    return AgentProposalOut(
        id=row.id,
        session_id=row.session_id,
        message_id=row.message_id,
        call_id=row.call_id,
        capability=row.capability,
        effect=cap.effect if cap else "write",
        args=row.args,
        input_schema=(
            shown.edit_schema(cap.input_model) if cap and row.status == "pending" else None
        ),
        preview=shown.present(row.preview),
        status=row.status,  # pyright: ignore[reportArgumentType]
        result=row.result,
        display=shown.present(row.display),
        error_code=row.error_code,
        created_at=row.created_at,
        decided_at=row.decided_at,
        executed_at=row.executed_at,
    )


async def proposals(ctx: Ctx, session_id: str) -> list[AgentProposal]:
    stmt = (
        select(AgentProposal)
        .where(AgentProposal.session_id == session_id, AgentProposal.user_id == ctx.user_id)
        .order_by(AgentProposal.created_at, AgentProposal.id)
    )
    rows = list((await ctx.db.scalars(stmt)).all())
    for row in rows:
        settle(ctx, row)
    return rows


def settle(ctx: Ctx, row: AgentProposal) -> None:
    """What time and a lost turn did to a card while no one looked: a card left pending too long
    has expired, and one still executing when its turn is gone (the server stopped mid-write)
    was interrupted."""
    if row.status == "pending" and row.created_at + PROPOSAL_TTL <= ctx.now:
        row.status = "expired"
    elif row.status == "executing" and not ctx.state.agent.generating(row.session_id):
        row.status, row.error_code = "failed", "agent.interrupted"


async def get_proposal(ctx: Ctx, session_id: str, proposal_id: str) -> AgentProposal:
    row = await ctx.db.get(AgentProposal, proposal_id)
    if row is None or row.user_id != ctx.user_id or row.session_id != session_id:
        raise not_found("proposal", proposal_id)
    settle(ctx, row)
    return row


def check_pending(row: AgentProposal) -> None:
    if row.status == "expired":
        raise AppError("agent.proposal_expired", 410)
    if row.status != "pending":
        raise AppError("agent.proposal_not_pending", 409, current=row.status)


async def claim_proposal(ctx: Ctx, row: AgentProposal, *, reject: bool) -> None:
    """Takes a pending proposal before its write runs, so a second decision (another tab, a
    retried request) cannot run it again. An approved one is `executing` until its outcome is
    stored (`settle` turns it into interrupted if the turn ends first)."""
    values: dict[str, Any] = {
        "status": "rejected" if reject else "executing",
        "decided_at": ctx.now,
    }
    result = await ctx.db.execute(
        update(AgentProposal)
        .where(AgentProposal.id == row.id, AgentProposal.status == "pending")
        .values(**values)
    )
    if result.rowcount != 1:  # pyright: ignore[reportAttributeAccessIssue]
        raise AppError("agent.proposal_not_pending", 409, current=values["status"])


# --- attachments ---------------------------------------------------------------------------


def attachment_out(row: AgentAttachment) -> AgentAttachmentOut:
    return AgentAttachmentOut(
        id=row.id,
        session_id=row.session_id,
        kind=row.kind,  # pyright: ignore[reportArgumentType]
        name=row.name,
        mime=row.mime,
        size=row.size,
        created_at=row.created_at,
        file_item_id=row.file_item_id,
    )


async def attachments(ctx: Ctx, session_id: str) -> list[AgentAttachment]:
    stmt = select(AgentAttachment).where(
        AgentAttachment.session_id == session_id, AgentAttachment.user_id == ctx.user_id
    )
    return list((await ctx.db.scalars(stmt)).all())


async def delete_attachment(ctx: Ctx, attachment_id: str) -> None:
    row = await ctx.db.get(AgentAttachment, attachment_id)
    if row is None or row.user_id != ctx.user_id:
        raise not_found("attachment", attachment_id)
    if row.sent_at is not None:
        raise AppError("agent.attachment_in_use", 409)
    keys = await stored_keys(ctx, [row])
    await ctx.db.delete(row)
    delete_after_commit(ctx, keys)


async def stored_keys(ctx: Ctx, rows: Sequence[AgentAttachment]) -> list[str]:
    """What the attachments keep in storage: each upload and its page images (attachments
    module). Read before deleting the rows: their pages go with them."""
    images = await ctx.db.scalars(
        select(AgentAttachmentPage.image_key).where(
            AgentAttachmentPage.attachment_id.in_([a.id for a in rows]),
            AgentAttachmentPage.image_key.is_not(None),
        )
    )
    return [*(a.storage_key for a in rows), *(key for key in images if key)]


async def read_attachment(ctx: Ctx, row: AgentAttachment) -> bytes:
    chunks = [chunk async for chunk in get_storage(ctx).open(row.storage_key)]
    return b"".join(chunks)


@storage_usage_provider("agent")
async def _storage_used(ctx: Ctx) -> int:
    total = await ctx.db.scalar(
        select(func.coalesce(func.sum(AgentAttachment.size), 0)).where(
            AgentAttachment.user_id == ctx.user_id
        )
    )
    return int(total or 0)


# --- detail --------------------------------------------------------------------------------


async def detail(ctx: Ctx, session_id: str) -> AgentSessionDetail:
    row = await get_session_row(ctx, session_id)
    rows, props = await messages(ctx, row.id), await proposals(ctx, row.id)
    return AgentSessionDetail(
        session=await session_out_with_routine(ctx, row),
        messages=[message_out(m) for m in rows],
        proposals=[proposal_out(p) for p in props],
        attachments=[attachment_out(a) for a in await attachments(ctx, row.id)],
        generating=ctx.state.agent.generating(row.id),
        regenerable=regenerable(rows, props),
        compactable=compactable(row, rows),
        context=_context(row),
        compaction=_compaction(row, rows),
    )


def compactable(session: AgentSession, rows: Sequence[AgentMessage]) -> bool:
    """Whether compacting now has turns to summarize: more than one typed user turn after the
    last summary (`compaction.compact_now` keeps the last). The chat offers it from this."""
    summary = _compaction(session, rows)
    at = next((i for i, r in enumerate(rows) if summary and r.id == summary.until), -1)
    return sum(1 for r in rows[at + 1 :] if history.is_typed(r)) > 1


def _context(session: AgentSession) -> ContextUsage | None:
    usage = (session.state or {}).get("context")
    return ContextUsage.model_validate(usage) if isinstance(usage, dict) else None


def _compaction(session: AgentSession, rows: Sequence[AgentMessage]) -> CompactionOut | None:
    st = session.state or {}
    until, summary = st.get("summarized_until"), st.get("summary")
    if not until or not summary or until not in {r.id for r in rows}:
        return None
    return CompactionOut(until=until, summary=summary)


# --- preferences ---------------------------------------------------------------------------


async def preferences_row(ctx: Ctx) -> AgentPreferences | None:
    return await ctx.db.get(AgentPreferences, ctx.user_id)


async def get_preferences(ctx: Ctx) -> AgentPreferencesOut:
    row = await preferences_row(ctx)
    if row is None:
        return AgentPreferencesOut(auto_approve=[], mcp_allow_destructive=False)
    # A name saved before a capability was renamed or removed is dropped, so it neither blocks
    # saving the list again nor shows up in the settings.
    return AgentPreferencesOut(
        auto_approve=[n for n in row.auto_approve if _auto_approvable(n)],
        mcp_allow_destructive=row.mcp_allow_destructive,
    )


async def check_token_call(ctx: Ctx, cap: Capability) -> None:
    """The registry's token gate: delete actions need the user's "allow MCP clients to delete"
    preference, on `/mcp` and on REST routes alike."""
    if cap.effect == "destructive" and not (await get_preferences(ctx)).mcp_allow_destructive:
        raise AppError("auth.token_scope", 403, required="destructive")


def _auto_approvable(name: str) -> bool:
    cap = capability(name)
    return (
        cap is not None and "agent" in cap.expose and cap.effect == "write" and not cap.always_ask
    )


def _check_auto_approve(names: Sequence[str]) -> list[str]:
    """Only write capabilities offered to the agent can skip the confirmation card."""
    for name in names:
        if not _auto_approvable(name):
            raise AppError(
                "common.validation",
                422,
                errors=[{"loc": ["auto_approve"], "code": "not_auto_approvable", "name": name}],
            )
    return sorted(set(names))


async def update_preferences(ctx: Ctx, inp: AgentPreferenceUpdateInput) -> AgentPreferencesOut:
    row = await preferences_row(ctx)
    if row is None:
        row = AgentPreferences(
            user_id=ctx.user_id, auto_approve=[], mcp_allow_destructive=False, updated_at=ctx.now
        )
        ctx.db.add(row)
    if inp.auto_approve is not None:
        row.auto_approve = _check_auto_approve(inp.auto_approve)
    if inp.mcp_allow_destructive is not None:
        row.mcp_allow_destructive = inp.mcp_allow_destructive
    row.updated_at = ctx.now
    await ctx.db.flush()
    return await get_preferences(ctx)


async def remember_auto_approve(ctx: Ctx, capability: str) -> None:
    prefs = await get_preferences(ctx)
    if capability not in prefs.auto_approve:
        await update_preferences(
            ctx, AgentPreferenceUpdateInput(auto_approve=[*prefs.auto_approve, capability])
        )
