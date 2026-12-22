"""Creating import sessions and their items (M08 §2-§3)."""

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any

import anyio.to_thread
from pydantic import ValidationError

from semestra.core.context import Ctx, SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found, validation_error
from semestra.core.jobs import enqueue
from semestra.core.storage import get_storage
from semestra.modules import ai
from semestra.modules.academics import rules as academics_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram
from semestra.modules.imports import build, dates, deps, paste
from semestra.modules.imports.ics import parse_ics
from semestra.modules.imports.models import ImportsItem, ImportsSession, ImportsUpload
from semestra.modules.imports.schemas import (
    DATA_MODELS,
    STRICT_MODELS,
    ImportSessionDetail,
    NewItem,
    SessionCreateInput,
    SessionTarget,
)
from semestra.modules.imports.service.context import build_context, revalidate, terms_dates
from semestra.modules.imports.service.rows import (
    AGENT_PAGE,
    detail,
    for_agent,
    get_session_row,
    session_items,
)
from semestra.modules.imports.service.uploads import get_upload, store_upload
from semestra.modules.imports.sources import SOURCES, read_mode, source
from semestra.modules.imports.states import CLOSED, announce, move


def _check_target(ctx: SyncCtx, program: AcademicsProgram, target: SessionTarget) -> SessionTarget:
    program_id = program.id
    if target.kind == "term_wizard" and ctx.delegated:
        # The new-term wizard in the app creates the term and its courses before the commit;
        # an assistant or MCP client cannot finish such an import.
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["target", "kind"], "code": "wizard_only"}]
        )
    if target.kind == "term" and target.term_id is None:
        # The Program's current term, as the app shows it ("Week 5" is read against it).
        today = academics.program_today(ctx, program)
        term = academics_rules.current_term(academics.program_terms(ctx, program_id), today)
        if term is None:
            raise AppError("common.validation", 422, errors=[{"loc": ["target", "term_id"]}])
        target = target.model_copy(update={"term_id": term.id})
    if target.kind == "course" and target.course_id is None:
        raise AppError("common.validation", 422, errors=[{"loc": ["target", "course_id"]}])
    if target.term_id is not None:
        term = academics.get_term_row(ctx, target.term_id)
        if term.program_id != program_id:
            raise not_found("term", target.term_id)
    if target.course_id is not None:
        course = academics.get_course_row(ctx, target.course_id)
        if course.program_id != program_id:
            raise not_found("course", target.course_id)
        if target.term_id is None:
            target = target.model_copy(update={"term_id": _course_term(ctx, program, course)})
    if target.kind != "term_wizard":
        target = target.model_copy(update={"start_date": None, "end_date": None})
    return target


def _course_term(ctx: SyncCtx, program: AcademicsProgram, course: AcademicsCourse) -> str | None:
    """The term a course import reads its dates against ("Week 5", "Oct 3"): the course's term
    that has not ended yet (a full-year course's current or next one), else its last."""
    terms = [academics.get_term_row(ctx, t) for t in academics.course_out(ctx, course).term_ids]
    today = academics.program_today(ctx, program)
    return next((t.id for t in terms if t.end_date >= today), terms[-1].id if terms else None)


def _claim_uploads(ctx: SyncCtx, session_id: str, upload_ids: Sequence[str]) -> list[ImportsUpload]:
    uploads: list[ImportsUpload] = []
    for upload_id in upload_ids:
        upload = ctx.get_owned(ImportsUpload, upload_id)
        if upload is None or upload.session_id is not None:
            raise not_found()
        upload.session_id = session_id
        uploads.append(upload)
    return uploads


async def _attachment_uploads(
    ctx: Ctx, session_id: str, attachment_ids: Sequence[str]
) -> list[ImportsUpload]:
    """Copies files attached to an assistant conversation into the session's uploads, so the
    importers, "show source" and moving the file into the course work as for any upload."""
    uploads: list[ImportsUpload] = []
    for attachment_id in dict.fromkeys(attachment_ids):
        filename, _, data = await deps.read_attachment(ctx, attachment_id)

        async def chunks(data: bytes = data) -> AsyncIterator[bytes]:
            yield data

        out = await store_upload(ctx, filename=filename, chunks=chunks())
        upload = await ctx.run(get_upload, out.id)
        upload.session_id = session_id
        uploads.append(upload)
    return uploads


async def read_upload_bytes(ctx: Ctx, upload: ImportsUpload) -> bytes:
    return b"".join([chunk async for chunk in get_storage(ctx).open(upload.storage_key)])


@dataclass(frozen=True)
class _IcsPlan:
    """What reading the ICS uploads needs from the database, worked out before they are read."""

    timezone: str
    context: build.BuildContext
    terms: dict[str, dates.TermDates]
    span: tuple[date, date]


async def create_session(
    ctx: Ctx, inp: SessionCreateInput, *, module_meta: dict[str, Any] | None = None
) -> ImportSessionDetail:
    """`module_meta`: what the calling module (M09) keeps with the session for its commit hook;
    only code calling this function can set it, never a capability's input."""
    row, purpose, uploads = await ctx.run(_begin, inp, module_meta)
    uploads += await _attachment_uploads(ctx, row.id, inp.attachment_ids)
    planned = await ctx.run(_read_sources, row, inp, uploads, purpose)
    if isinstance(planned, _IcsPlan):
        return await _ics_items(ctx, row, uploads, planned)
    return planned


def open_session(
    ctx: SyncCtx, inp: SessionCreateInput, *, module_meta: dict[str, Any] | None = None
) -> ImportSessionDetail:
    """`create_session` of a session with nothing to read first (no assistant attachment, not
    ICS): all in the caller's database work, e.g. inside its savepoint."""
    if inp.attachment_ids or inp.source_kind == "ics":
        raise ValueError("this session reads files first: use create_session")
    row, purpose, uploads = _begin(ctx, inp, module_meta)
    planned = _read_sources(ctx, row, inp, uploads, purpose)
    assert not isinstance(planned, _IcsPlan)
    return planned


def _begin(
    ctx: SyncCtx, inp: SessionCreateInput, module_meta: dict[str, Any] | None
) -> tuple[ImportsSession, ai.Purpose | None, list[ImportsUpload]]:
    program = academics.get_program_row(ctx, inp.program_id)
    target = _check_target(ctx, program, inp.target)
    kind = inp.source_kind
    about = SOURCES[kind]
    if about.module and module_meta is None:
        # Started by the module itself (M09), never through the capability.
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["source_kind"], "code": "invalid"}]
        )
    files = [*inp.upload_ids, *inp.attachment_ids]
    if (kind in ("ics", "timetable_image") and not files) or (
        kind == "syllabus" and not (files or inp.file_item_ids)
    ):
        # Named as the caller passes files: the app uploads them, Sem has the conversation's
        # attachments, an MCP client only the course's files.
        wanted = {"http": "upload_ids", "agent": "attachment_ids", "mcp": "file_item_ids"}
        raise AppError(
            "common.validation", 422, errors=[{"loc": [wanted[ctx.surface]], "code": "missing"}]
        )
    only = inp.source_meta.only
    mode = read_mode(inp.source_meta.model_dump())
    if mode and mode.kinds is not None and kind not in mode.kinds:
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["source_meta", "only"], "code": only}]
        )
    paste.check(ctx, inp)
    if kind == "text" and not (inp.text or "").strip():
        raise AppError("common.validation", 422, errors=[{"loc": ["text"], "code": "missing"}])
    purpose = about.purpose
    if purpose is not None and not ai.available(ctx, purpose):
        raise AppError("ai.not_configured", 409, purpose=purpose)

    row = ImportsSession(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=inp.program_id,
        source_kind=kind,
        target=target.model_dump(mode="json"),
        status="extracting",  # read below (ICS, nothing to read) or by `imports.extract`
        source_refs=[],
        source_meta={**inp.source_meta.model_dump(exclude_defaults=True), **(module_meta or {})},
        text=inp.text if about.reads_text else None,
        summary={},
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(row)
    ctx.db.flush()
    announce(ctx, row)
    uploads = _claim_uploads(ctx, row.id, inp.upload_ids)
    return row, purpose, uploads


def _read_sources(
    ctx: SyncCtx,
    row: ImportsSession,
    inp: SessionCreateInput,
    uploads: list[ImportsUpload],
    purpose: ai.Purpose | None,
) -> ImportSessionDetail | _IcsPlan:
    kind = inp.source_kind
    about = SOURCES[kind]
    refs: list[dict[str, Any]] = [
        {"upload_id": u.id, "filename": u.filename, "status": "pending"} for u in uploads
    ]
    for item_id in inp.file_item_ids:
        item = deps.call(ctx, "files.item.get", {"item_id": item_id})
        refs.append(
            {"file_item_id": item_id, "filename": item.get("display_name"), "status": "pending"}
        )
    if about.reads_text:
        refs.append({"filename": None, "status": "pending"})
    row.source_refs = refs

    if kind == "ics":
        return _ics_plan(ctx, row)
    elif purpose is not None:
        from semestra.modules.imports.jobs import ExtractPayload

        job = enqueue(ctx, "imports.extract", ExtractPayload(session_id=row.id))
        row.job_id = job.id
    else:
        move(ctx, row, "ready")
        revalidate(ctx, row, [])
    return _session_detail(ctx, row)


def _session_detail(ctx: SyncCtx, row: ImportsSession) -> ImportSessionDetail:
    return detail(ctx, row, limit=AGENT_PAGE if for_agent(ctx) else None)


def retry(ctx: SyncCtx, session_id: str) -> ImportSessionDetail:
    """Reads a failed import's sources again (they are kept until it is discarded), as a new
    reading of the same import: the user started it, so the AI is checked as when creating it."""
    row = get_session_row(ctx, session_id)
    if row.status != "failed":
        raise AppError("import.session_closed", 409, state=row.status)
    purpose = source(row.source_kind).purpose
    if purpose is None:
        raise AppError("import.session_closed", 409, state=row.status)
    if not ai.available(ctx, purpose):
        raise AppError("ai.not_configured", 409, purpose=purpose)
    from semestra.modules.imports.jobs import ExtractPayload

    row.source_refs = [
        {k: v for k, v in ref.items() if k != "error_code"} | {"status": "pending"}
        for ref in row.source_refs
    ]
    row.error_code = None
    row.readings = {}
    job = enqueue(ctx, "imports.extract", ExtractPayload(session_id=row.id))
    row.job_id = job.id
    row.updated_at = ctx.now
    move(ctx, row, "extracting")
    return _session_detail(ctx, row)


def _ics_plan(ctx: SyncCtx, row: ImportsSession) -> _IcsPlan:
    program = academics.get_program_row(ctx, row.program_id)
    context = build_context(ctx, row)
    program_terms = terms_dates(ctx, academics.program_terms(ctx, row.program_id))
    terms = build.ics_terms(context, program_terms)
    if not terms:
        raise AppError("import.term_unresolved", 422)
    # Only the dates of these terms are read: a calendar app's export reaches back years.
    span = (min(t.start for t in terms.values()), max(t.end for t in terms.values()))
    return _IcsPlan(program.timezone, context, terms, span)


async def _ics_items(
    ctx: Ctx, row: ImportsSession, uploads: Sequence[ImportsUpload], plan: _IcsPlan
) -> ImportSessionDetail:
    new: list[NewItem] = []
    refs = list(row.source_refs)
    for index, upload in enumerate(uploads):
        data = await read_upload_bytes(ctx, upload)
        result = await anyio.to_thread.run_sync(parse_ics, data, plan.timezone, plan.span)
        new += build.from_ics(result, plan.context, plan.terms)
        refs[index] = {**refs[index], "status": "done"}
        if result.truncated:
            refs[index]["warning_code"] = "import.ics_truncated"
    return await ctx.run(_ics_added, row, refs, new)


def _ics_added(
    ctx: SyncCtx, row: ImportsSession, refs: list[dict[str, Any]], new: list[NewItem]
) -> ImportSessionDetail:
    row.source_refs = refs
    if not new:
        raise AppError("import.no_content", 422)
    add_items(ctx, row, new)
    move(ctx, row, "ready")
    return _session_detail(ctx, row)


def validated_data(type_: str, data: dict[str, Any], *, strict: bool = False) -> dict[str, Any]:
    """Drafts keep only known fields; `strict` refuses unknown ones instead of dropping them
    (what a caller sends by hand: a misspelt field must not pass as a change)."""
    model = (STRICT_MODELS if strict else DATA_MODELS)[type_]
    try:
        return model.model_validate(data).model_dump(mode="json", exclude_none=True)
    except ValidationError as exc:
        raise validation_error(exc, ("data",)) from exc


def check_course_refs(ctx: SyncCtx, row: ImportsSession, data: Sequence[dict[str, Any]]) -> None:
    """A `course:<id>` ref names one of the session's Program courses: the review checks an
    item against that Program's courses and terms, and the commit writes it there."""
    refs = {
        ref
        for d in data
        if isinstance(ref := d.get("course_ref"), str) and ref.startswith("course:")
    }
    if not refs:
        return
    ids = [ref.removeprefix("course:") for ref in refs]
    found = {
        f"course:{c.id}"
        for c in academics.courses_by_id(ctx, ids)
        if c.program_id == row.program_id
    }
    if missing := sorted(refs - found):
        raise AppError("import.course_ref_missing", 422, ref=missing[0])


def check_new_items(
    ctx: SyncCtx, row: ImportsSession, new: Sequence[NewItem], existing_ids: set[str]
) -> None:
    """What adding refuses, in one place (the Sem card runs it too): an `item:` ref to nothing in
    the session or the batch, a `course:` ref outside the session's Program."""
    known = existing_ids | {n.key for n in new if n.key}
    for n in new:
        for name in ("course_ref", "category_ref"):
            ref = n.data.get(name)
            if (
                isinstance(ref, str)
                and ref.startswith("item:")
                and ref.removeprefix("item:") not in known
            ):
                raise AppError("import.course_ref_missing", 422, ref=ref)
    check_course_refs(ctx, row, [n.data for n in new])


def add_items(ctx: SyncCtx, row: ImportsSession, new: Sequence[NewItem]) -> list[ImportsItem]:
    """Appends items; `item:<key>` references between them become `item:<id>`."""
    existing = session_items(ctx, row.id)
    position = max((i.position for i in existing), default=-1) + 1
    ids = {n.key: new_id() for n in new if n.key}
    known = {i.id for i in existing}

    def resolve(ref: Any) -> Any:
        if isinstance(ref, str) and ref.startswith("item:"):
            return f"item:{ids.get(ref.removeprefix('item:'), ref.removeprefix('item:'))}"
        return ref

    check_new_items(ctx, row, new, known)
    rows: list[ImportsItem] = []
    for offset, n in enumerate(new):
        data = dict(n.data)
        for name in ("course_ref", "category_ref"):
            if name in data:
                data[name] = resolve(data[name])
        data = validated_data(n.type, data)
        depends = [
            ref.removeprefix("item:")
            for name in ("course_ref", "category_ref")
            if isinstance(ref := data.get(name), str) and ref.startswith("item:")
        ]
        item = ImportsItem(
            id=ids.get(n.key) if n.key else new_id(),
            user_id=ctx.user_id,
            session_id=row.id,
            type=n.type,
            data=data,
            evidence={
                k: v.model_dump(mode="json", exclude_none=True) for k, v in n.evidence.items()
            },
            confidence=dict(n.confidence),
            decision=n.decision,
            issues=[],
            depends_on=depends,
            result=None,
            position=position + offset,
        )
        ctx.db.add(item)
        rows.append(item)
    ctx.db.flush()
    items = [*existing, *rows]
    revalidate(ctx, row, items)
    # Already in the gradebook (M08 §5): an item from a source is bound to the assessment made
    # by hand (each one once), any other is left out unless the user ticks it. Only when added,
    # so a later edit never undoes the user's choice.
    duplicates = [i for i in rows if i.decision == "accept" and _duplicate_of(i) is not None]
    if duplicates:
        taken = {i.data.get("existing_assessment_id") for i in items} - {None}
        for item in duplicates:
            match = _duplicate_of(item)
            if match and match not in taken:
                item.data = {**item.data, "existing_assessment_id": match}
                taken.add(match)
            else:
                item.decision = "reject"
        revalidate(ctx, row, items)
    return rows


def _duplicate_of(item: ImportsItem) -> str | None:
    """The assessment the item duplicates: its id when the item can be bound to it, else ''."""
    for issue in item.issues:
        if issue["code"] == "import.duplicate_assessment":
            return str(issue["params"].get("assessment_id") or "")
    return None


def add_items_capability(
    ctx: SyncCtx, session_id: str, new: Sequence[NewItem]
) -> ImportSessionDetail:
    row = get_session_row(ctx, session_id)
    require_open(row)
    added = add_items(ctx, row, new)
    # The assistant gets the items it added (their ids), not the whole session again.
    return detail(ctx, row, item_ids={i.id for i in added} if for_agent(ctx) else None)


def require_open(row: ImportsSession) -> None:
    if row.status in CLOSED or row.status == "committing":
        raise AppError("import.session_closed", 409, state=row.status)
