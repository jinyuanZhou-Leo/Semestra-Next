"""Creating import sessions and their items (M08 §2-§3)."""

from collections.abc import AsyncIterator, Sequence
from typing import Any

import anyio.to_thread
from pydantic import ValidationError

from semestra.core.context import Ctx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found, validation_error
from semestra.core.jobs import enqueue
from semestra.core.storage import get_storage
from semestra.modules import ai
from semestra.modules.academics import rules as academics_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram
from semestra.modules.imports import build, deps, paste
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
from semestra.modules.imports.sources import SOURCES, source
from semestra.modules.imports.states import CLOSED, announce, move


async def _check_target(
    ctx: Ctx, program: AcademicsProgram, target: SessionTarget
) -> SessionTarget:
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
        term = academics_rules.current_term(
            await ctx.run(academics.program_terms, program_id), today
        )
        if term is None:
            raise AppError("common.validation", 422, errors=[{"loc": ["target", "term_id"]}])
        target = target.model_copy(update={"term_id": term.id})
    if target.kind == "course" and target.course_id is None:
        raise AppError("common.validation", 422, errors=[{"loc": ["target", "course_id"]}])
    if target.term_id is not None:
        term = await ctx.run(academics.get_term_row, target.term_id)
        if term.program_id != program_id:
            raise not_found("term", target.term_id)
    if target.course_id is not None:
        course = await ctx.run(academics.get_course_row, target.course_id)
        if course.program_id != program_id:
            raise not_found("course", target.course_id)
        if target.term_id is None:
            target = target.model_copy(update={"term_id": await _course_term(ctx, program, course)})
    if target.kind != "term_wizard":
        target = target.model_copy(update={"start_date": None, "end_date": None})
    return target


async def _course_term(ctx: Ctx, program: AcademicsProgram, course: AcademicsCourse) -> str | None:
    """The term a course import reads its dates against ("Week 5", "Oct 3"): the course's term
    that has not ended yet (a full-year course's current or next one), else its last."""
    terms = [
        await ctx.run(academics.get_term_row, t)
        for t in (await ctx.run(academics.course_out, course)).term_ids
    ]
    today = academics.program_today(ctx, program)
    return next((t.id for t in terms if t.end_date >= today), terms[-1].id if terms else None)


async def _claim_uploads(
    ctx: Ctx, session_id: str, upload_ids: Sequence[str]
) -> list[ImportsUpload]:
    uploads: list[ImportsUpload] = []
    for upload_id in upload_ids:
        upload = await ctx.db.get(ImportsUpload, upload_id)
        if upload is None or upload.user_id != ctx.user_id or upload.session_id is not None:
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
        upload = await get_upload(ctx, out.id)
        upload.session_id = session_id
        uploads.append(upload)
    return uploads


async def read_upload_bytes(ctx: Ctx, upload: ImportsUpload) -> bytes:
    return b"".join([chunk async for chunk in get_storage(ctx).open(upload.storage_key)])


async def create_session(
    ctx: Ctx, inp: SessionCreateInput, *, module_meta: dict[str, Any] | None = None
) -> ImportSessionDetail:
    """`module_meta`: what the calling module (M09) keeps with the session for its commit hook;
    only code calling this function can set it, never a capability's input."""
    program = await ctx.run(academics.get_program_row, inp.program_id)
    target = await _check_target(ctx, program, inp.target)
    kind = inp.source_kind
    about = SOURCES[kind]
    if about.module and module_meta is None:
        # Started by the module itself (M09), never through the capability.
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["source_kind"], "code": "invalid"}]
        )
    files = [*inp.upload_ids, *inp.attachment_ids]
    if kind in ("ics", "timetable_image") and not files:
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["upload_ids"], "code": "missing"}]
        )
    if kind == "syllabus" and not (files or inp.file_item_ids):
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["upload_ids"], "code": "missing"}]
        )
    if inp.source_meta.only == "dates" and kind not in ("text", "syllabus"):
        raise AppError(
            "common.validation", 422, errors=[{"loc": ["source_meta", "only"], "code": "dates"}]
        )
    await paste.check(ctx, inp)
    if kind == "text" and not (inp.text or "").strip():
        raise AppError("common.validation", 422, errors=[{"loc": ["text"], "code": "missing"}])
    purpose = about.purpose
    if purpose is not None and not await ctx.run(ai.available, purpose):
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
    await ctx.db.flush()
    await announce(ctx, row)
    uploads = await _claim_uploads(ctx, row.id, inp.upload_ids)
    uploads += await _attachment_uploads(ctx, row.id, inp.attachment_ids)
    refs: list[dict[str, Any]] = [
        {"upload_id": u.id, "filename": u.filename, "status": "pending"} for u in uploads
    ]
    for item_id in inp.file_item_ids:
        item = await deps.call(ctx, "files.item.get", {"item_id": item_id})
        refs.append(
            {"file_item_id": item_id, "filename": item.get("display_name"), "status": "pending"}
        )
    if about.reads_text:
        refs.append({"filename": None, "status": "pending"})
    row.source_refs = refs

    if kind == "ics":
        await _ics_items(ctx, row, uploads)
    elif purpose is not None:
        from semestra.modules.imports.jobs import ExtractPayload

        job = await ctx.run(enqueue, "imports.extract", ExtractPayload(session_id=row.id))
        row.job_id = job.id
    else:
        await move(ctx, row, "ready")
        await revalidate(ctx, row, [])
    return await detail(ctx, row, limit=AGENT_PAGE if for_agent(ctx) else None)


async def retry(ctx: Ctx, session_id: str) -> ImportSessionDetail:
    """Reads a failed import's sources again (they are kept until it is discarded), as a new
    reading of the same import: the user started it, so the AI is checked as when creating it."""
    row = await get_session_row(ctx, session_id)
    if row.status != "failed":
        raise AppError("import.session_closed", 409, state=row.status)
    purpose = source(row.source_kind).purpose
    if purpose is None:
        raise AppError("import.session_closed", 409, state=row.status)
    if not await ctx.run(ai.available, purpose):
        raise AppError("ai.not_configured", 409, purpose=purpose)
    from semestra.modules.imports.jobs import ExtractPayload

    row.source_refs = [
        {k: v for k, v in ref.items() if k != "error_code"} | {"status": "pending"}
        for ref in row.source_refs
    ]
    row.error_code = None
    row.readings = {}
    job = await ctx.run(enqueue, "imports.extract", ExtractPayload(session_id=row.id))
    row.job_id = job.id
    row.updated_at = ctx.now
    await move(ctx, row, "extracting")
    return await detail(ctx, row, limit=AGENT_PAGE if for_agent(ctx) else None)


async def _ics_items(ctx: Ctx, row: ImportsSession, uploads: Sequence[ImportsUpload]) -> None:
    program = await ctx.run(academics.get_program_row, row.program_id)
    context = await build_context(ctx, row)
    program_terms = await terms_dates(ctx, await ctx.run(academics.program_terms, row.program_id))
    terms = build.ics_terms(context, program_terms)
    if not terms:
        raise AppError("import.term_unresolved", 422)
    # Only the dates of these terms are read: a calendar app's export reaches back years.
    span = (min(t.start for t in terms.values()), max(t.end for t in terms.values()))
    new: list[NewItem] = []
    refs = list(row.source_refs)
    for index, upload in enumerate(uploads):
        data = await read_upload_bytes(ctx, upload)
        result = await anyio.to_thread.run_sync(parse_ics, data, program.timezone, span)
        new += build.from_ics(result, context, terms)
        refs[index] = {**refs[index], "status": "done"}
        if result.truncated:
            refs[index]["warning_code"] = "import.ics_truncated"
    row.source_refs = refs
    if not new:
        raise AppError("import.no_content", 422)
    await add_items(ctx, row, new)
    await move(ctx, row, "ready")


def validated_data(type_: str, data: dict[str, Any], *, strict: bool = False) -> dict[str, Any]:
    """Drafts keep only known fields; `strict` refuses unknown ones instead of dropping them
    (what a caller sends by hand: a misspelt field must not pass as a change)."""
    model = (STRICT_MODELS if strict else DATA_MODELS)[type_]
    try:
        return model.model_validate(data).model_dump(mode="json", exclude_none=True)
    except ValidationError as exc:
        raise validation_error(exc, ("data",)) from exc


async def check_course_refs(ctx: Ctx, row: ImportsSession, data: Sequence[dict[str, Any]]) -> None:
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
        for c in await ctx.run(academics.courses_by_id, ids)
        if c.program_id == row.program_id
    }
    if missing := sorted(refs - found):
        raise AppError("import.course_ref_missing", 422, ref=missing[0])


async def check_new_items(
    ctx: Ctx, row: ImportsSession, new: Sequence[NewItem], existing_ids: set[str]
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
    await check_course_refs(ctx, row, [n.data for n in new])


async def add_items(ctx: Ctx, row: ImportsSession, new: Sequence[NewItem]) -> list[ImportsItem]:
    """Appends items; `item:<key>` references between them become `item:<id>`."""
    existing = await session_items(ctx, row.id)
    position = max((i.position for i in existing), default=-1) + 1
    ids = {n.key: new_id() for n in new if n.key}
    known = {i.id for i in existing}

    def resolve(ref: Any) -> Any:
        if isinstance(ref, str) and ref.startswith("item:"):
            return f"item:{ids.get(ref.removeprefix('item:'), ref.removeprefix('item:'))}"
        return ref

    await check_new_items(ctx, row, new, known)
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
    await ctx.db.flush()
    items = [*existing, *rows]
    await revalidate(ctx, row, items)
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
        await revalidate(ctx, row, items)
    return rows


def _duplicate_of(item: ImportsItem) -> str | None:
    """The assessment the item duplicates: its id when the item can be bound to it, else ''."""
    for issue in item.issues:
        if issue["code"] == "import.duplicate_assessment":
            return str(issue["params"].get("assessment_id") or "")
    return None


async def add_items_capability(
    ctx: Ctx, session_id: str, new: Sequence[NewItem]
) -> ImportSessionDetail:
    row = await get_session_row(ctx, session_id)
    require_open(row)
    added = await add_items(ctx, row, new)
    # The assistant gets the items it added (their ids), not the whole session again.
    return await detail(ctx, row, item_ids={i.id for i in added} if for_agent(ctx) else None)


def require_open(row: ImportsSession) -> None:
    if row.status in CLOSED or row.status == "committing":
        raise AppError("import.session_closed", 409, state=row.status)
