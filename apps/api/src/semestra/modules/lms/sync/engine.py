"""Runs one course's sync, the job `lms.course.sync` (M09 §4.4).

It runs the stages (`stages.STAGES`) in order. Each reads the platform first and then writes in a
transaction of its own, so a failing stage leaves what went wrong in
`LmsCourseLink.sync_problems` (Semestra's own problems) or `area_reads` (the platform's answers,
M09 表 5c) and the next one still runs (table 5b). Only the course itself not read, or an answer
about the account or the connection (`STOPPING`), ends the run. When all have run the link's
`synced_at` moves on and `lms.course.synced` says what the run did, for notifications (M18) and
the app's status line.
"""

import contextlib
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import structlog
from pydantic import BaseModel
from starlette.datastructures import State

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.core.jobs import JobCtx, job_handler
from semestra.modules.lms import rules
from semestra.modules.lms.answers import BUG, STOPPING
from semestra.modules.lms.connection import calls, link_rows
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import (
    LmsCourseLink,
)
from semestra.modules.lms.providers import Call, prefetch
from semestra.modules.lms.sync.round import SyncRound
from semestra.modules.lms.sync.schedule import JOB, SyncPayload
from semestra.modules.lms.sync.stage import UPDATED, Skipped, StageResult, SyncStage
from semestra.modules.lms.sync.stages import STAGES

log = structlog.get_logger()

SYNCED = "lms.course.synced"


class SyncOutcome(BaseModel):
    course_id: str
    applied: int = 0
    pending: int = 0
    errors: dict[str, str] = {}


class _Unlinked(Exception):
    """The course was unlinked or paused since the job was queued."""


# Not in the status bar's job list: the sync has its own status line (M09 §4.4).
@job_handler(JOB, stages=[("syncing", 1)], max_attempts=1, lane="background", listed=False)
async def sync_job(ctx: JobCtx, payload: SyncPayload) -> SyncOutcome:
    async def progress(done: int, total: int) -> None:
        await ctx.stage("syncing", current=done, total=total)

    return await sync_course(
        ctx.state, ctx.user_id, payload.course_id, payload.manual, progress, payload.stages
    )


async def sync_course(
    state: State,
    user_id: str,
    course_id: str,
    manual: bool = False,
    progress: Callable[[int, int], Awaitable[None]] | None = None,
    only: Sequence[str] | None = None,
) -> SyncOutcome:
    """Runs every stage for one course (or `only` these), each in a transaction of its own.
    Its provider calls share their answers (`calls.shared_reads`)."""
    with calls.shared_reads():
        return await _round(state, user_id, course_id, manual, progress, only)


async def _round(
    state: State,
    user_id: str,
    course_id: str,
    manual: bool,
    progress: Callable[[int, int], Awaitable[None]] | None,
    only: Sequence[str] | None,
) -> SyncOutcome:
    todo = [s for s in STAGES if only is None or s.name in only]
    this_round = SyncRound()
    results: list[StageResult] = []
    # Semestra's own problems, by stage (M09 表 5c, `sync_problems`).
    problems: dict[str, dict[str, Any]] = {}
    # Stages that raised, with the code: their parts were not read this round.
    failed: dict[str, AppError] = {}
    ran: set[str] = set()
    off: set[str] = set()
    # Parts the provider does not offer, of every stage (M09 table 2, row 15).
    missing: set[str] = set()
    # What ended the round before its last stage (M09 table 5b, rows 1-2).
    ended: AppError | None = None
    for n, stage in enumerate(todo):
        if progress is not None:
            await progress(n, len(todo))
        request_id = ""

        async def run(sys: Ctx, stage: SyncStage = stage) -> None:
            nonlocal request_id
            request_id = sys.request_id
            linked = await sys.run(_linked, course_id, [stage])
            if linked is None:
                raise _Unlinked
            link, b, enabled = linked
            for s in STAGES:
                missing.update(s.unsupported(b))
            for part in missing:
                this_round.unsupported(part)
            if not enabled:
                off.add(stage.name)
                return
            this_round.begin(sys.now)
            ran.add(stage.name)
            reads, items = len(this_round.bug_reads), len(this_round.bug_items)
            # Its logs carry the run's id, which the panel shows (M09 表 5c, rows 2-4).
            with structlog.contextvars.bound_contextvars(request_id=sys.request_id):
                result = await stage.run(sys, link, b, this_round)
            results.append(result)
            problem = _problem(
                result.skipped,
                this_round.bug_reads[reads:],
                this_round.bug_items[items:],
                sys.request_id,
            )
            if problem is not None:
                problems[stage.name] = problem
            if result.skipped:
                this_round.unkept(stage.part_names)

        try:
            await run_as_system(state, user_id, run)
        except _Unlinked:
            return SyncOutcome(course_id=course_id)
        except AppError as exc:
            failed[stage.name] = exc
            if rules.sync_reason(exc.code) == "ours":
                log.error(
                    "lms.sync_stage_failed",
                    stage=stage.name,
                    course_id=course_id,
                    code=exc.code,
                    request_id=request_id,
                )
                problems[stage.name] = {"code": exc.code, "request_id": request_id}
            if stage.name == "course" or exc.code in STOPPING:
                # The course itself could not be read (M09 table 5b, row 1), or the account or the
                # connection answered (row 2): the stages left would only be refused.
                ended = exc
        except Exception:
            log.exception(
                "lms.sync_stage_failed",
                stage=stage.name,
                course_id=course_id,
                request_id=request_id,
            )
            failed[stage.name] = AppError(BUG, 500)
            problems[stage.name] = {"code": BUG, "request_id": request_id}
            if stage.name == "course":
                ended = failed[stage.name]
        if stage.name in failed:
            this_round.unkept(stage.part_names)
        if ended is not None:
            if stage.name in problems:
                problems[stage.name]["ended"] = True
            break
        if n == 0 and stage.name == "course" and stage.name in ran:
            await _prefetch(state, user_id, course_id, todo[1:], this_round)
    outcome = SyncOutcome(
        course_id=course_id,
        applied=sum(len(r.applied) for r in results),
        pending=sum(r.pending for r in results),
        errors={stage: p["code"] for stage, p in problems.items()},
    )

    def finish(sys: SyncCtx) -> None:
        link = link_rows.link_row(sys, course_id)
        if link is None:
            return
        if only is None:
            link.synced_at = sys.now
        # The parts read this round, then those of the stages that raised or that the round
        # never reached (the course could not be read, the account or the connection answered):
        # not read this round, for the reason that stopped them (M09 表 5c). A stage that is off
        # for the course reads nothing and leaves its parts as they were, and a part the provider
        # does not offer stays `unsupported`.
        this_round.save(sys, link, [])
        if ended is not None:
            off.update(_off(sys, link, [s for s in todo if s.name not in ran | off]))
        reads = dict(link.area_reads)
        for stage in todo:
            exc = failed.get(stage.name) or (ended if stage.name not in ran | off else None)
            if exc is None:
                continue
            retry = exc.params.get("retry_after")
            for part in stage.part_names:
                if part in missing:
                    continue
                reads[part] = rules.area_entry(
                    reads.get(part),
                    "unavailable",
                    sys.now,
                    exc.code,
                    float(retry) if isinstance(retry, int | float) else None,
                    exc.params,
                )
        if reads != link.area_reads:
            link.area_reads = reads
        _name_items(sys, link, problems)
        # A round of some stages only says nothing new of the others.
        names = {s.name for s in todo}
        kept = {k: v for k, v in link.sync_problems.items() if k not in names}
        link.sync_problems = problems if only is None else {**kept, **problems}
        events.publish(
            sys,
            SYNCED,
            {
                "course_id": course_id,
                "program_id": link.program_id,
                "manual": manual,
                "applied": [
                    {
                        "change_id": a.change_id,
                        "ref_id": a.ref_id,
                        "name": a.name,
                        "field": a.field,
                        "external_id": a.external_id,
                    }
                    for r in results
                    for a in r.applied
                ],
                "notices": [
                    {
                        "kind": x.kind,
                        "external_id": x.external_id,
                        "title": x.title,
                        "item_id": x.item_id,
                    }
                    for r in results
                    for x in r.notices
                ],
                "pending": outcome.pending,
                "errors": outcome.errors,
            },
        )
        events.publish(sys, UPDATED, {"program_id": link.program_id})

    await run_as_system(state, user_id, finish)
    return outcome


async def _prefetch(
    state: State, user_id: str, course_id: str, todo: Sequence[SyncStage], this_round: SyncRound
) -> None:
    """The lists the stages left will read, read side by side now (through the connection's
    gate), each stage then given its answers as it asks (`providers.round_shared`). Only how
    soon they are read changes: what this fails to read, a stage reads itself, and its answer
    or error counts as it always does (M09 table 5b)."""

    async def run(sys: Ctx) -> None:
        linked = await sys.run(_linked, course_id, [s for s in todo if s.reads is not None])
        if linked is None:
            return
        link, b, enabled = linked
        ahead: list[Call] = []
        for stage in enabled:
            assert stage.reads is not None
            ahead += stage.reads(link, b, this_round)
        if not ahead:
            return
        with contextlib.suppress(AppError):
            await calls.call(sys, b, lambda i: prefetch(i, b.provider, b.cfg, b.creds, ahead))

    try:
        await run_as_system(state, user_id, run)
    except Exception:
        # Ahead of time only: the stages read what this did not.
        log.warning("lms.sync_prefetch_failed", course_id=course_id, exc_info=True)


def _linked(
    ctx: SyncCtx, course_id: str, stages: Sequence[SyncStage]
) -> tuple[LmsCourseLink, Bound, list[SyncStage]] | None:
    """The course's link and its bound connection while the link syncs, with those of `stages`
    that are on for the course."""
    link = link_rows.link_row(ctx, course_id)
    if link is None or not link.sync_enabled:
        return None
    b = calls.bound(ctx, calls.get_connection_row(ctx, link.connection_id))
    return link, b, [s for s in stages if s.on(ctx, link, b)]


def _problem(
    skipped: Sequence[Skipped],
    reads: Sequence[str],
    items: Sequence[tuple[str, str]],
    request_id: str,
) -> dict[str, Any] | None:
    """A stage's problems of Semestra's own this round (M09 表 5c, rows 3-4): the items it could
    not write, the items and the parts it could not read for a bug in the provider."""
    listed = [
        {"kind": x.kind, "external_id": x.external_id, "title": x.title, "code": x.code}
        for x in skipped
    ]
    written = {(x.kind, x.external_id) for x in skipped}
    listed += [
        {"kind": kind, "external_id": ext, "title": None, "code": BUG}
        for kind, ext in items
        if (kind, ext) not in written
    ]
    if not listed and not reads:
        return None
    code = listed[0]["code"] if listed else BUG
    return {"code": code, "request_id": request_id, "items": listed, "reads": list(reads)}


def _off(ctx: SyncCtx, link: LmsCourseLink, unreached: Sequence[SyncStage]) -> set[str]:
    """Of the stages a round never reached, those off for the course: they would have read
    nothing. Told without reading the platform; when the connection can't be bound (no
    credentials), none is known to be off."""
    if not unreached:
        return set()
    try:
        b = calls.bound(ctx, calls.get_connection_row(ctx, link.connection_id))
    except AppError:
        return set()
    return {s.name for s in unreached if not s.on(ctx, link, b)}


def _name_items(ctx: SyncCtx, link: LmsCourseLink, problems: dict[str, dict[str, Any]]) -> None:
    """Names the items of `problems` that their stage did not (read on their own and not
    written): as Semestra keeps them (`SyncStage.names`)."""
    for stage in STAGES:
        items = (problems.get(stage.name) or {}).get("items") or []
        by_kind: dict[str, list[dict[str, Any]]] = {}
        for item in items:
            if not item["title"]:
                by_kind.setdefault(item["kind"], []).append(item)
        for kind, wanted in by_kind.items():
            ids = [item["external_id"] for item in wanted]
            names = stage.names(ctx, link, kind, ids) if stage.names is not None else {}
            for item in wanted:
                item["title"] = names.get(item["external_id"]) or None
