"""Reading files in the background, as one list (M07 §3.1): every `files.process` and
`files.process_synced` job of the user with the file it reads, for the status bar's "Reading
files" line and its panel. Each job is cancelled with `core.job.cancel` and a failed file is read
again with `files.item.reprocess`; `cancel_all` stops all of them at once."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.core.jobs import CoreJob, JobOut, JobRef, job_cancel, waiting_now
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse
from semestra.modules.files import content, service
from semestra.modules.files.models import FilesDocument, FilesItem
from semestra.modules.files.parse.readers import OCR_KIND_OF_MIME, read_again_when_asked
from semestra.modules.files.schemas import Id
from semestra.modules.files.service import PROCESS_KINDS

ACTIVE = ("pending", "running")
ENDED = ("succeeded", "failed", "cancelled")
# Queued files listed; the rest are counted (one sync can queue hundreds).
QUEUED_SHOWN = 100
# Files of the current round that ended, listed: all that failed or were stopped (so none is
# pushed out by a sync's successes), then the latest successes.
ROUND_FAILED_SHOWN = 300
ROUND_DONE_SHOWN = 100
# Failures of earlier rounds, listed until the user has seen them.
EARLIER_FAILED_SHOWN = 50
ENDED_WITHIN = timedelta(days=7)
# The most item ids one "process again" takes.
RETRY_MAX = 500


class ProcessingFile(BaseModel):
    job: JobOut = Field(description="The file's latest processing job")
    item_id: str
    name: str
    mime_type: str | None
    course_id: str
    folder_id: str | None
    program_id: str
    course_code: str = Field(description="The course's code, or its title when it has none")
    course_color: str
    synced: bool = Field(description="Kept in step with its source (M09's course materials)")


class ProcessingList(BaseModel):
    files: list[ProcessingFile] = Field(
        description="One row per file, with its latest job: running files, then queued ones in "
        "the order they will run (at most 100), then the files of the current round that ended, "
        "then files that failed earlier in the last 7 days"
    )
    active: int = Field(description="Files running or queued, all of them")
    done: int = Field(
        description="Files of the current round that ended: with `active`, how far it is"
    )
    since: datetime | None = Field(
        description="When the current round started (or the last one, when nothing is left): "
        "going back from now, when the queue was last empty"
    )


class ProcessingFailure(BaseModel):
    job_id: str
    status: str = Field(description="`failed` or `cancelled` (stopped)")
    in_round: bool = Field(description="Part of the current round (else an earlier failure)")


class ProcessingSummary(BaseModel):
    """What the status line needs of `ProcessingList`, without the files (the panel reads the
    list when it opens)."""

    active: int = Field(description="Files running or queued, all of them")
    done: int = Field(description="Files of the current round that ended")
    succeeded: int = Field(description="Files of the current round that were read")
    own_active: bool = Field(description="A running or queued file is one the user added")
    waiting: bool = Field(description="Every running or queued file is waiting (queued, or held)")
    failures: list[ProcessingFailure] = Field(
        description="The failed or stopped files the panel lists, as in `ProcessingList`"
    )
    last_end: datetime | None = Field(description="When the last file ended")


class CancelledAll(BaseModel):
    cancelled: int


class RetryInput(BaseModel):
    item_ids: list[Id] = Field(max_length=RETRY_MAX, description="The files to process again")


class Retried(BaseModel):
    retried: int


class Outdated(BaseModel):
    count: int = Field(
        description="Files (PDFs) read by an older reader, which may have missed handwriting"
    )


def _mine(ctx: SyncCtx):
    return (CoreJob.user_id == ctx.user_id, CoreJob.kind.in_(PROCESS_KINDS))


@dataclass(frozen=True)
class _Job:
    """What the list is worked out from, read for every job of the last 7 days in one query
    (a sync's reads refetch it as each file starts and ends); the jobs shown are then loaded."""

    id: str
    item_id: str
    kind: str
    status: str
    created_at: datetime
    run_after: datetime
    started_at: datetime | None
    finished_at: datetime | None


def _round_start(jobs: list[_Job]) -> datetime | None:
    """Going back from now, when the processing queue was last empty: jobs whose times overlap
    are one round (a job queued while another ran joins its round)."""
    start = min((j.created_at for j in jobs if j.status in ACTIVE), default=None)
    ended = [j for j in jobs if j.status in ENDED]
    ended.sort(key=lambda j: j.finished_at or j.created_at, reverse=True)
    for job in ended:
        if start is None:
            start = job.created_at  # nothing left to do: the last round
        elif job.finished_at is not None and job.finished_at >= start:
            start = min(start, job.created_at)
        else:
            break  # the queue was empty between this job and the round
    return start


@dataclass(frozen=True)
class _Round:
    """The jobs the line and its panel are about, worked out from one query of the columns."""

    since: datetime | None
    running: list[_Job]
    queued: list[_Job]  # all of them, in the order they will run
    shown: list[_Job]  # what the list returns, in its order
    ended: int  # files of the current round that ended
    succeeded: int  # of which read
    last_end: datetime | None


def _round(ctx: SyncCtx) -> _Round:
    found = ctx.db.execute(
        select(
            CoreJob.id,
            CoreJob.subject_id,
            CoreJob.kind,
            CoreJob.status,
            CoreJob.created_at,
            CoreJob.run_after,
            CoreJob.started_at,
            CoreJob.finished_at,
        ).where(
            *_mine(ctx),
            or_(CoreJob.status.in_(ACTIVE), CoreJob.finished_at >= ctx.now - ENDED_WITHIN),
        )
    )
    jobs = [_Job(row.id, _subject(row.id, row.subject_id), *row[2:]) for row in found.all()]
    since = _round_start(jobs)
    # Each file's latest job (a file read again has several).
    latest: dict[str, _Job] = {}
    for job in jobs:
        if (seen := latest.get(job.item_id)) is None or (job.created_at, job.id) > (
            seen.created_at,
            seen.id,
        ):
            latest[job.item_id] = job

    def of(*statuses: str, round_: bool | None = None) -> list[_Job]:
        return [
            j
            for j in latest.values()
            if j.status in statuses
            and (round_ is None or (since is not None and j.created_at >= since) == round_)
        ]

    def newest(rows: list[_Job], limit: int) -> list[_Job]:
        return sorted(rows, key=lambda j: j.finished_at or j.created_at, reverse=True)[:limit]

    running = sorted(of("running"), key=lambda j: (j.started_at or j.created_at, j.id))
    # The order the runner takes them in: the user's own files before synced ones.
    queued = sorted(of("pending"), key=lambda j: (j.kind != PROCESS_KINDS[0], j.run_after, j.id))
    return _Round(
        since=since,
        running=running,
        queued=queued,
        shown=[
            *running,
            *queued[:QUEUED_SHOWN],
            *newest(of("failed", "cancelled", round_=True), ROUND_FAILED_SHOWN),
            *newest(of("succeeded", round_=True), ROUND_DONE_SHOWN),
            *newest(of("failed", round_=False), EARLIER_FAILED_SHOWN),
        ],
        ended=len(of(*ENDED, round_=True)),
        succeeded=len(of("succeeded", round_=True)),
        last_end=max((j.finished_at for j in latest.values() if j.finished_at), default=None),
    )


def list_processing(ctx: SyncCtx) -> ProcessingList:
    round_ = _round(ctx)
    rows = {
        row.id: row
        for row in ctx.db.scalars(
            select(CoreJob).where(CoreJob.id.in_([j.id for j in round_.shown]))
        )
    }
    return ProcessingList(
        files=_files(ctx, [(rows[j.id], j.item_id) for j in round_.shown if j.id in rows]),
        active=len(round_.running) + len(round_.queued),
        done=round_.ended,
        since=round_.since,
    )


def processing_summary(ctx: SyncCtx) -> ProcessingSummary:
    """What the status line shows, without the files: the same round as `list_processing`."""
    round_ = _round(ctx)
    active = [*round_.running, *round_.queued]
    in_round = round_.since
    return ProcessingSummary(
        active=len(active),
        done=round_.ended,
        succeeded=round_.succeeded,
        own_active=any(j.kind == PROCESS_KINDS[0] for j in active),
        waiting=bool(active)
        and all(j.status == "pending" or waiting_now(j.id) is not None for j in active),
        failures=[
            ProcessingFailure(
                job_id=j.id,
                status=j.status,
                in_round=in_round is not None and j.created_at >= in_round,
            )
            for j in round_.shown
            if j.status in ("failed", "cancelled")
        ],
        last_end=round_.last_end,
    )


def _subject(job_id: str, subject_id: str | None) -> str:
    """The file a processing job is about: its handler declares it as the job's subject."""
    if subject_id is None:
        raise RuntimeError(f"processing job {job_id} has no subject")
    return subject_id


def _files(ctx: SyncCtx, jobs: list[tuple[CoreJob, str]]) -> list[ProcessingFile]:
    ids = {item_id for _, item_id in jobs}
    items = {
        row.id: row
        for row in ctx.db.scalars(
            select(FilesItem).where(FilesItem.user_id == ctx.user_id, FilesItem.id.in_(ids))
        )
    }
    courses = {
        row.id: row
        for row in academics.courses_by_id(ctx, list({i.course_id for i in items.values()}))
    }
    colors: dict[str, str] = {}
    by_program: dict[str, list[AcademicsCourse]] = {}
    for course in courses.values():
        by_program.setdefault(course.program_id, []).append(course)
    for program_id, rows in by_program.items():
        program = academics.get_program_row(ctx, program_id)
        for out_course in academics.courses_out(ctx, program, rows):
            colors[out_course.id] = out_course.resolved_color
    out: list[ProcessingFile] = []
    for job, item_id in jobs:
        item = items.get(item_id)
        course = courses.get(item.course_id) if item else None
        if item is None or course is None:
            continue  # the file was deleted meanwhile; its job ends on its own
        out.append(
            ProcessingFile(
                job=JobOut.of(job),
                item_id=item.id,
                name=item.display_name,
                mime_type=item.mime_type,
                course_id=course.id,
                folder_id=item.folder_id,
                program_id=course.program_id,
                course_code=course.code or course.title,
                course_color=colors[course.id],
                synced=job.kind == PROCESS_KINDS[1],
            )
        )
    return out


def cancel_all(ctx: SyncCtx) -> CancelledAll:
    """Every running or queued file is stopped; each is left marked as not read
    (`files.cancelled`) and can be read again later."""
    ids = _cancellable(ctx)
    for job_id in ids:
        job_cancel(ctx, JobRef(job_id=job_id))
    return CancelledAll(cancelled=len(ids))


def _cancellable(ctx: SyncCtx) -> Sequence[str]:
    return (
        ctx.db.scalars(
            select(CoreJob.id).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind.in_(PROCESS_KINDS),
                CoreJob.status.in_(ACTIVE),
                CoreJob.cancel_requested.is_(False),
            )
        )
    ).all()


def retry(ctx: SyncCtx, inp: RetryInput) -> Retried:
    """Each listed file is queued to be read again. Unlike `files.item.reprocess` the bytes are
    not read here (the job tells the type again in its first stage), so a few hundred files cost
    one short write; files deleted meanwhile, links, and files that are being read are skipped."""
    ids = list(dict.fromkeys(inp.item_ids))
    rows = (
        ctx.db.scalars(
            select(FilesItem).where(FilesItem.user_id == ctx.user_id, FilesItem.id.in_(ids))
        )
    ).all()
    again = [
        row
        for row in rows
        if content.has_content(row) and row.doc_status not in ("pending", "processing")
    ]
    service.request_reads(ctx, again, "user")
    for row in again:
        events.publish(ctx, "files.item.updated", {"item_id": row.id, "course_id": row.course_id})
    ctx.db.flush()
    return Retried(retried=len(again))


def _outdated(ctx: SyncCtx) -> list[FilesItem]:
    """The user's files read by an older version of a reader that may use a model
    (`readers.read_again_when_asked`): not read again in the background, as reading them may
    cost model use, but when the user asks (`reread_outdated`)."""
    found = ctx.db.execute(
        select(FilesItem, FilesDocument.parser_fingerprint)
        .join(FilesDocument, FilesDocument.id == FilesItem.active_document_id)
        .where(
            FilesItem.user_id == ctx.user_id,
            FilesItem.doc_status == "ready",
            FilesItem.mime_type.in_(OCR_KIND_OF_MIME),
        )
    )
    return [
        row
        for row, fingerprint in found.all()
        if content.has_content(row) and read_again_when_asked(row.mime_type, fingerprint)
    ]


def count_outdated(ctx: SyncCtx) -> Outdated:
    return Outdated(count=len(_outdated(ctx)))


def reread_outdated(ctx: SyncCtx) -> Retried:
    """Each file read by an older reader is read again, as the user's own read (the "Reading
    files" line shows them); a course material is fetched from its source again as with
    `files.item.reprocess`."""
    # Without an engine the pages that need OCR could not be read, so nothing would improve.
    config = ai.load_config(ctx)
    local = ai.local_ocr.choice(ctx.settings, config)
    if local is None and ai.resolve(ctx.settings, config, "ocr", with_key=False) is None:
        raise AppError("files.ocr_unavailable", 409)
    rows = _outdated(ctx)
    service.request_reads(ctx, rows, "user")
    for row in rows:
        events.publish(ctx, "files.item.updated", {"item_id": row.id, "course_id": row.course_id})
    ctx.db.flush()
    return Retried(retried=len(rows))
