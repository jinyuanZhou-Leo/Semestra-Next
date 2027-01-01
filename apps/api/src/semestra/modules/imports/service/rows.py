"""Import sessions' rows and their outputs (M08)."""

import asyncio
import time as time_
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from semestra.core.capability import withheld_fields
from semestra.core.context import AnyCtx, Ctx, SyncCtx, own_session
from semestra.core.errors import not_found
from semestra.core.pagination import cursor_offset
from semestra.modules.imports.models import ImportsItem, ImportsSession
from semestra.modules.imports.schemas import (
    DATA_MODELS,
    IMPORT_ITEM,
    ImportItem,
    ImportSession,
    ImportSessionDetail,
)
from semestra.modules.imports.states import READING

WAIT_POLL_SECONDS = 0.5
MAX_SOURCE_REFS = 50


def get_session_row(ctx: SyncCtx, session_id: str) -> ImportsSession:
    row = ctx.get_owned(ImportsSession, session_id)
    if row is None:
        raise not_found("session", session_id)
    return row


def module_meta(row: ImportsSession, module: str) -> dict[str, Any]:
    """What a source module keeps about its own session: the part of `source_meta` under its
    name (a copy; empty when it kept nothing)."""
    return dict(row.source_meta.get(module) or {})


def set_module_meta(row: ImportsSession, module: str, meta: dict[str, Any]) -> None:
    """Replaces the module's part of `source_meta` and nothing else: the session's own keys
    (`only`, `keep_files`, …) and other modules' parts stay."""
    row.source_meta = {**row.source_meta, module: meta}


def add_source_refs(row: ImportsSession, refs: Sequence[dict[str, Any]]) -> None:
    """Source files added to what the session already lists, up to the most it shows."""
    row.source_refs = [*row.source_refs, *refs][:MAX_SOURCE_REFS]


async def wait_while_extracting(ctx: Ctx, row: ImportsSession, seconds: int) -> None:
    """Holds the call until the background extraction ends or `seconds` pass, so the assistant
    can wait with one call instead of polling. Reads through its own session: the caller's
    transaction may not see the job's commits."""
    deadline = time_.monotonic() + seconds
    status = row.status
    while status in READING and time_.monotonic() < deadline:
        await asyncio.sleep(WAIT_POLL_SECONDS)
        status = await own_session(ctx.state, _status, row.id)
    if status != row.status:
        # No rollback first: the driver opens a transaction only for writes, so this read sees the
        # job's commit, and a rollback would expire what the request already loaded (the user).
        await ctx.run(_refresh, row)


def _status(db: Session, session_id: str) -> str | None:
    return db.scalar(select(ImportsSession.status).where(ImportsSession.id == session_id))


def _refresh(ctx: SyncCtx, row: ImportsSession) -> None:
    ctx.db.refresh(row)


def session_items(ctx: SyncCtx, session_id: str) -> list[ImportsItem]:
    return list(
        (
            ctx.db.scalars(
                select(ImportsItem)
                .where(ImportsItem.user_id == ctx.user_id, ImportsItem.session_id == session_id)
                .order_by(ImportsItem.position, ImportsItem.id)
            )
        ).all()
    )


@dataclass(frozen=True)
class ModuleSession:
    """An import another module started (`create_session(module_meta=…)`), as that module
    reads it back: what it kept with the session, and how many items wait."""

    id: str
    program_id: str
    status: str
    target: dict[str, Any]
    meta: dict[str, Any]
    created_at: datetime
    items: int


def module_sessions(
    ctx: SyncCtx,
    source_kind: str,
    *,
    program_id: str | None = None,
    statuses: Collection[str] | None = None,
) -> list[ModuleSession]:
    """The user's imports of one source, newest first, with their item counts (one query each),
    so the module that started them never reads the import tables itself."""
    query = select(ImportsSession).where(
        ImportsSession.user_id == ctx.user_id, ImportsSession.source_kind == source_kind
    )
    if program_id is not None:
        query = query.where(ImportsSession.program_id == program_id)
    if statuses is not None:
        query = query.where(ImportsSession.status.in_(list(statuses)))
    rows = list(ctx.db.scalars(query.order_by(ImportsSession.created_at.desc())))
    counts: dict[str, int] = {}
    if rows:
        counted = ctx.db.execute(
            select(ImportsItem.session_id, func.count())
            .where(
                ImportsItem.user_id == ctx.user_id,
                ImportsItem.session_id.in_([r.id for r in rows]),
            )
            .group_by(ImportsItem.session_id)
        )
        counts = {session_id: n for session_id, n in counted.all()}
    return [
        ModuleSession(
            r.id, r.program_id, r.status, dict(r.target), dict(r.source_meta), r.created_at,
            counts.get(r.id, 0),
        )
        for r in rows
    ]  # fmt: skip


EXCERPT_CHARS = 200


def excerpt(text: str | None) -> str | None:
    """The start of a pasted text on one line, to recognize it by (the whole text stays here)."""
    if not text:
        return None
    line = " ".join(text.split())
    return line if len(line) <= EXCERPT_CHARS else f"{line[:EXCERPT_CHARS].rstrip()}…"


def session_out(row: ImportsSession) -> ImportSession:
    return ImportSession.model_validate(
        {
            "id": row.id,
            "program_id": row.program_id,
            "source_kind": row.source_kind,
            "target": row.target,
            "status": row.status,
            "job_id": row.job_id,
            "source_refs": row.source_refs,
            "source_meta": row.source_meta,
            "summary": row.summary,
            "error_code": row.error_code,
            "excerpt": excerpt(row.text),
            "created_at": row.created_at,
            "updated_at": row.updated_at,
            "committed_at": row.committed_at,
        }
    )


def item_out(row: ImportsItem, *, agent: bool = False) -> ImportItem:
    data = row.data
    if agent:
        # `source_ref` only ties an item to its source for re-imports; an assistant never needs
        # it. What it could not send back (`held`) it does not see either.
        hidden = {"source_ref", *withheld_fields(DATA_MODELS[row.type], "agent")}
        data = {k: v for k, v in data.items() if k not in hidden}
    return IMPORT_ITEM.validate_python(
        {
            "id": row.id,
            "session_id": row.session_id,
            "type": row.type,
            "data": data,
            "evidence": row.evidence,
            "confidence": row.confidence,
            "decision": row.decision,
            "issues": row.issues,
            "depends_on": row.depends_on,
            "result": row.result,
            "position": row.position,
        }
    )


# What the assistant and MCP clients get of each item unless they ask for other `fields`, and
# how many items per page: a whole session can be tens of thousands of characters.
AGENT_ITEM_FIELDS = ("type", "data", "decision", "issues", "result")


AGENT_PAGE = 25


def for_agent(ctx: AnyCtx) -> bool:
    """Called by an assistant or MCP client: they get trimmed, paged results. HTTP callers
    (personal access tokens included) always get the whole session."""
    return ctx.surface != "http"


def detail(
    ctx: SyncCtx,
    row: ImportsSession,
    *,
    item_ids: Collection[str] | None = None,
    types: Collection[str] | None = None,
    cursor: str | None = None,
    limit: int | None = None,
) -> ImportSessionDetail:
    """The session with its items: all of them, or those with these ids or types, a page at a
    time when `limit` is given (`cursor` is the position to go on from)."""
    items = [
        i
        for i in session_items(ctx, row.id)
        if (item_ids is None or i.id in item_ids) and (types is None or i.type in types)
    ]
    start = cursor_offset(cursor)
    end = start + limit if limit is not None else len(items)
    return ImportSessionDetail(
        **session_out(row).model_dump(),
        items=[item_out(i, agent=for_agent(ctx)) for i in items[start:end]],
        next_cursor=str(end) if end < len(items) else None,
    )
