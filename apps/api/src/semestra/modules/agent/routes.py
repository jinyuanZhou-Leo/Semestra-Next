"""Streaming routes (M12 §4): sending, editing a message, deciding proposals, regenerating an
answer and continuing after a pause, with server-sent events, plus attachment upload. The SSE
routes are left out of the OpenAPI schema; the web client reads them with `fetch` (see web
`modules/assistant/stream.ts`).

Each of them starts the turn as a background generation (`AgentRuntime.start`) and follows it:
a client that goes away does not stop the turn, and `GET /agent/sessions/{id}/events` follows it
again, after `Last-Event-ID` or from its start."""

from collections.abc import AsyncIterator
from typing import TYPE_CHECKING, Annotated, Any

import anyio
from fastapi import APIRouter, Depends, Form, Header, Request, Response, UploadFile
from sqlalchemy import delete
from sse_starlette import EventSourceResponse
from starlette.datastructures import State

from semestra.core.config import Settings
from semestra.core.context import Ctx, SyncCtx, get_ctx, run_after_commit
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.storage import CHUNK_SIZE, charge, discard_on_error, stage, user_key
from semestra.core.uploads import limit_upload
from semestra.modules.agent import attachments, calls, service
from semestra.modules.agent import stream_events as se
from semestra.modules.agent.models import (
    AgentAttachment,
    AgentCall,
    AgentMessage,
    AgentSession,
)
from semestra.modules.agent.runtime import AgentRuntime, Claim, agent_ctx, load_loop
from semestra.modules.agent.schemas import (
    AgentAttachmentOut,
    CompactBody,
    DecideBody,
    DecideManyBody,
    Decision,
    EditMessageBody,
    SendMessageBody,
)
from semestra.modules.files.parse import detect

if TYPE_CHECKING:
    from semestra.modules.agent import decisions

router = APIRouter(tags=["agent"])

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024


def _attachment_limit(settings: Settings) -> tuple[int, AppError]:
    """Checked while the body arrives; the route checks the file itself exactly."""
    del settings
    return MAX_ATTACHMENT_BYTES, _too_large()


def _too_large() -> AppError:
    return AppError("agent.attachment_too_large", 413, limit_bytes=MAX_ATTACHMENT_BYTES)


limit_upload("/agent/attachments", _attachment_limit)
IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}
PING_SECONDS = 15


def _runtime(request: Request) -> AgentRuntime:
    return request.app.state.agent


async def _check_ai(ctx: Ctx, rt: AgentRuntime) -> None:
    """Refuses a turn without a chat model, and loads the code a turn runs."""
    if not await rt.chat_available(ctx):
        raise AppError("ai.not_configured", 409, purpose="chat")
    await load_loop()


async def _events(
    state: State,
    claim: Claim,
    decided: decisions.Claimed | None = None,
) -> AsyncIterator[dict[str, str]]:
    """The turn's events. The first, `start`, names the last row stored before the turn: a
    client following from the start drops what it has after that row, as the events rebuild it.
    Decided cards run first, as part of the turn: a client that reloads meanwhile follows it."""
    from semestra.modules.agent import decisions, loop, store

    async with agent_ctx(state, claim.user_id, scope=None) as ctx:
        after = await ctx.run(service.last_message_id, claim.session_id)
    yield store.sse(se.TurnStart(data=se.TurnStartData(after=after)))
    if decided is not None:
        before, resume = await decisions.run(state, claim.user_id, claim.session_id, decided)
        for item in before:
            yield store.sse(item)
        if resume:
            async with agent_ctx(state, claim.user_id, scope=None) as check:
                resume = await state.agent.chat_available(check)
        if not resume:
            return
    async for item in loop.generate(state, claim.user_id, claim.session_id, claim.cancel):
        yield store.sse(item)


def _follow(items: AsyncIterator[dict[str, str]]) -> Response:
    return EventSourceResponse(items, ping=PING_SECONDS, headers={"Cache-Control": "no-store"})


def _respond(rt: AgentRuntime, stream: AsyncIterator[dict[str, str]], claim: Claim) -> Response:
    """Starts the turn in the background (it holds the claimed slot until it ends) and follows
    it."""
    return _follow(rt.start(claim, stream).follow())


@router.get("/agent/sessions/{session_id}/events", include_in_schema=False)
async def follow_events(
    session_id: str,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
    last_event_id: Annotated[str | None, Header()] = None,
) -> Response:
    """Follows the session's turn (another tab, a reload, a lost connection): after
    `Last-Event-ID` when it names this turn, else from its start. 204 when no turn is running or
    just ended."""
    session = await ctx.run(service.get_session_row, session_id)
    await ctx.close()
    gen = _runtime(request).generation(session.id)
    if gen is None:
        return Response(status_code=204)
    return _follow(gen.follow(gen.position(last_event_id)))


@router.post("/agent/sessions/{session_id}/messages", include_in_schema=False)
async def send_message(
    session_id: str,
    body: SendMessageBody,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    text = body.text.strip()
    if not text and not body.attachment_ids and not any(r.kind == "skill" for r in body.references):
        raise AppError("common.validation", 422, errors=[{"loc": ["text"], "code": "missing"}])
    await _check_ai(ctx, rt)
    claim = rt.claim(ctx.user_id, session.id)
    try:
        await _store_message(ctx, session, body)
    except BaseException:
        claim.release()
        raise
    state = request.app.state
    await ctx.close()
    return _respond(rt, _events(state, claim), claim)


async def _store_message(ctx: Ctx, session: AgentSession, body: SendMessageBody) -> None:
    text = body.text.strip()
    skill_blocks, reference_blocks = await service.chip_blocks(ctx, session.id, body.references)
    blocks = [*skill_blocks, *([{"type": "text", "text": text}] if text else []), *reference_blocks]
    await ctx.run(_add_message, session, body, blocks)
    await ctx.commit()


def _add_message(
    ctx: SyncCtx, session: AgentSession, body: SendMessageBody, blocks: list[dict[str, Any]]
) -> None:
    owned = {a.id: a for a in service.attachments(ctx, session.id)}
    for att_id in dict.fromkeys(body.attachment_ids):
        att = owned.get(att_id)
        if att is None:
            raise not_found()
        att.sent_at = att.sent_at or ctx.now
        blocks.append(
            {
                "type": "image_ref" if att.kind == "image" else "file_ref",
                "attachment_id": att.id,
                "name": att.name,
                "mime": att.mime,
            }
        )
    from semestra.modules.agent import decisions

    # Cards still waiting get a placeholder result first: the history stays append-only.
    decisions.close_open_calls(ctx, session)
    service.reset_turn(session)
    service.add_message(ctx, session, "user", blocks, message_id=new_id())


async def _decide(request: Request, ctx: Ctx, session_id: str, chosen: list[Decision]) -> Response:
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    user_id, state = ctx.user_id, request.app.state
    await ctx.close()
    await load_loop()
    from semestra.modules.agent import decisions

    # Held from before the pending check until the turn ends: two decisions on the same
    # proposal (two tabs, "approve all" and a card, a retry) can never both execute it.
    claim = rt.claim(user_id, session.id)
    try:
        decided = await decisions.claim(state, user_id, session.id, chosen)
    except BaseException:
        claim.release()
        raise
    return _respond(rt, _events(state, claim, decided), claim)


@router.post("/agent/sessions/{session_id}/proposals/{proposal_id}:decide", include_in_schema=False)
async def decide_one(
    session_id: str,
    proposal_id: str,
    body: DecideBody,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    decision = Decision(proposal_id=proposal_id, **body.model_dump())
    return await _decide(request, ctx, session_id, [decision])


@router.post("/agent/sessions/{session_id}:compact", include_in_schema=False)
async def compact_session(
    session_id: str,
    body: CompactBody,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    """Summarizes the conversation before the user's last message now (the user asked); runs as
    a turn, so Stop ends it and other tabs follow it."""
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    await _check_ai(ctx, rt)
    user_id, state = ctx.user_id, request.app.state
    await ctx.close()
    claim = rt.claim(user_id, session.id)
    return _respond(rt, _compaction_events(state, claim, body.focus.strip()), claim)


async def _compaction_events(
    state: State, claim: Claim, focus: str
) -> AsyncIterator[dict[str, str]]:
    from semestra.modules.agent import loop, store

    async with agent_ctx(state, claim.user_id, scope=None) as ctx:
        after = await ctx.run(service.last_message_id, claim.session_id)
    yield store.sse(se.TurnStart(data=se.TurnStartData(after=after)))
    async for item in loop.compact_session(
        state, claim.user_id, claim.session_id, claim.cancel, focus
    ):
        yield store.sse(item)


@router.post("/agent/sessions/{session_id}/proposals:decide", include_in_schema=False)
async def decide_many(
    session_id: str,
    body: DecideManyBody,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    """ "Approve all" on the proposals of one answer."""
    return await _decide(request, ctx, session_id, body.decisions)


@router.post(
    "/agent/sessions/{session_id}/messages/{message_id}:regenerate", include_in_schema=False
)
async def regenerate(
    session_id: str,
    message_id: str,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    """Drops the last answer (everything after the last user message) and answers again.
    Refused when that answer already changed data (`agent.cannot_regenerate`)."""
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    await _check_ai(ctx, rt)
    claim = rt.claim(ctx.user_id, session.id)
    try:
        await ctx.run(_drop_last_answer, session, message_id)
        await ctx.commit()
    except BaseException:
        claim.release()
        raise
    state = request.app.state
    await ctx.close()
    return _respond(rt, _events(state, claim), claim)


@router.post("/agent/sessions/{session_id}/messages/{message_id}:edit", include_in_schema=False)
async def edit_message(
    session_id: str,
    message_id: str,
    body: EditMessageBody,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    """Replaces the text of one of the user's messages, drops everything after it (messages and
    proposals) and answers again. The slot is held from the edit to the end of the answer."""
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    await _check_ai(ctx, rt)
    claim = rt.claim(ctx.user_id, session.id)
    try:
        await service.edit_message(ctx, session, message_id, body.text, body.references)
        await ctx.commit()
    except BaseException:
        claim.release()
        raise
    await run_after_commit(ctx)  # removes the files of dropped attachments
    state = request.app.state
    await ctx.close()
    return _respond(rt, _events(state, claim), claim)


@router.post("/agent/sessions/{session_id}:continue", include_in_schema=False)
async def continue_turn(
    session_id: str,
    request: Request,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> Response:
    """Goes on after the turn paused on a loop (the answer ends with a `paused` block) or was
    cut short by an error (an `interrupted` one): the counts start afresh."""
    rt = _runtime(request)
    session = await ctx.run(service.get_session_row, session_id)
    await _check_ai(ctx, rt)
    user_id, state = ctx.user_id, request.app.state
    await ctx.close()
    from semestra.modules.agent import decisions

    claim = rt.claim(user_id, session.id)
    try:
        await decisions.continue_turn(state, user_id, session.id)
    except BaseException:
        claim.release()
        raise
    return _respond(rt, _events(state, claim), claim)


def _drop_last_answer(ctx: SyncCtx, session: AgentSession, message_id: str) -> None:
    rows = service.messages(ctx, session.id)
    after = service.last_answer(rows)
    if after is None or message_id not in {r.id for r in after if r.role == "assistant"}:
        raise not_found()
    ids = [r.id for r in after]
    if service.changed_data(after, calls.of_session(ctx, session.id)):
        raise AppError("agent.cannot_regenerate", 409)
    ctx.db.execute(delete(AgentCall).where(AgentCall.message_id.in_(ids)))
    ctx.db.execute(delete(AgentMessage).where(AgentMessage.id.in_(ids)))
    service.reset_turn(session)


async def _read(file: UploadFile) -> AsyncIterator[bytes]:
    while chunk := await file.read(CHUNK_SIZE):
        yield chunk


@router.post(
    "/agent/attachments",
    operation_id="agentAttachmentUpload",
    response_model=AgentAttachmentOut,
    summary="Upload a file or image for the assistant.",
)
async def upload_attachment(
    session_id: Annotated[str, Form()],
    file: UploadFile,
    ctx: Annotated[Ctx, Depends(get_ctx)],
) -> AgentAttachmentOut:
    session = await ctx.run(service.get_session_row, session_id)
    staged = await stage(
        ctx,
        user_key(ctx.user_id, "agent"),
        _read(file),
        cap=MAX_ATTACHMENT_BYTES,
        too_large=_too_large(),
        keep=True,
    )
    stored = [staged.key]  # with the page images, once stored
    async with discard_on_error(ctx, stored):
        # The type comes from the content, not the browser's claim (Windows often sends
        # application/octet-stream for .ics and .md).
        name = file.filename or "file"
        detected = await anyio.to_thread.run_sync(detect, staged.data, name)
        if detected.mime in IMAGE_TYPES:
            kind = "image"
        elif detected.kind in attachments.DOCUMENT_KINDS:
            kind = "file"
        else:
            raise AppError("agent.attachment_unsupported", 415, mime=detected.mime)
        reading = await attachments.read_upload(ctx, staged.data, detected)
        row = AgentAttachment(
            id=new_id(),
            user_id=ctx.user_id,
            session_id=session.id,
            kind=kind,
            name=name[:200],
            storage_key=staged.key,
            mime=detected.mime,
            size=staged.stored.size,
            created_at=ctx.now,
        )
        ctx.db.add(row)
        await attachments.store_reading(ctx, row, reading, stored)
        await ctx.run(charge)
        await ctx.commit()
    return service.attachment_out(row)
