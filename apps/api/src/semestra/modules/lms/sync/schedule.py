"""When a course is synced (M09 §4.1, §4.4): the queue of `lms.course.sync` jobs, one per course.

Jobs are queued by the scheduler (`lms.sync_due`, every few minutes: courses whose last sync is
older than the account's interval, `lms.sync_every`), when the app opens a Program whose courses
were not synced lately, and when the user asks. The server's shortest interval
(`lms_sync_min_interval`) holds for the first two; asking again within `COOLDOWN` of a course's
last sync does nothing, unless that sync had a problem of Semestra's. A course whose last round
left parts or items unread for a while (`passing`: rate limited, not answered) is tried again
sooner, waiting longer the longer they stay unread (`rules.next_sync`). Jobs run in the
`background` lane, on workers of their own, so a long queue of them never delays the jobs a user
waits on. Only synced courses of a running, upcoming or recent term are synced, and only for
accounts used in the last weeks; a returning user's courses sync when the app opens.
"""

from collections.abc import Sequence
from datetime import datetime, timedelta

import structlog
from pydantic import BaseModel
from sqlalchemy import ColumnElement, func, or_, select

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.events import events
from semestra.core.jobs import CoreJob, enqueue_many, periodic
from semestra.modules.academics import service as academics
from semestra.modules.auth import service as auth
from semestra.modules.lms import rules
from semestra.modules.lms.models import (
    LmsConnection,
    LmsCourseLink,
    LmsItemCheck,
)
from semestra.modules.lms.settings import account, floor, interval
from semestra.modules.lms.sync.courses import active_course_ids, syncable_links
from semestra.modules.lms.sync.stage import UPDATED
from semestra.modules.lms.sync.stages import STAGES
from semestra.modules.notifications import service as notifications

log = structlog.get_logger()

JOB = "lms.course.sync"

# Accounts not used for this long are not synced on a schedule (opening the app syncs them),
# unless they hear of the platform's news by notification (final grades come out after the
# term, when students rarely open the app).
INACTIVE = timedelta(days=14)

# Opening a Program syncs its courses not synced for this long (or the server's shortest
# interval, when longer).
ON_OPEN = timedelta(minutes=30)

# "Sync now" leaves out a course synced this recently (unless that sync failed).
COOLDOWN = timedelta(minutes=1)

# The scheduler's round, and how many courses one round queues (the rest wait for the next).
TICK = timedelta(minutes=5)

PER_TICK = 20


class SyncPayload(BaseModel):
    course_id: str
    manual: bool = False
    # Only these stages (by name); None runs them all.
    stages: list[str] | None = None


def _dedupe(course_id: str, only: Sequence[str] | None = None) -> str:
    # A sync of some stages only is queued apart: it must not stand in for a whole one.
    return f"{JOB}:{course_id}" + (f":{'+'.join(only)}" if only else "")


# The first read of a course's calendar when its term ended long ago: the course and its
# calendar, nothing that would change its grades or fetch its files (M09 §4.8).
CALENDAR_ONLY = tuple(s.name for s in STAGES if s.after_term)


def first_calendar_reads(
    ctx: SyncCtx, program_id: str | None = None
) -> tuple[list[LmsCourseLink], list[LmsCourseLink]]:
    """Linked courses whose calendar is still to read first (M09 §4.8), on a connection that
    works: never tried, of an active term (a whole sync); and of a term long ended
    (`CALENDAR_ONLY`), never tried or last kept from it by a rate limit or an outage no sooner
    than the server's shortest interval ago. An active course tried once is left to the usual
    schedule, which reads its calendar every round."""
    query = (
        select(LmsCourseLink)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(
            LmsCourseLink.user_id == ctx.user_id,
            LmsCourseLink.sync_enabled,
            LmsConnection.credentials_encrypted.is_not(None),
            LmsConnection.status == "connected",
            _calendar_unread(ctx.now - floor(ctx)),
        )
    )
    if program_id is not None:
        query = query.where(LmsCourseLink.program_id == program_id)
    links = list(ctx.db.scalars(query))
    if not links:
        return [], []
    active = active_course_ids(ctx)
    return (
        [li for li in links if li.course_id in active and "calendar" not in li.area_reads],
        [li for li in links if li.course_id not in active],
    )


def _calendar_unread(tried_before: datetime) -> ColumnElement[bool]:
    """A course's calendar not read yet (`rules.calendar_read` "waiting"): never tried, or kept
    from it only by a rate limit or an outage, last tried before `tried_before`."""
    calendar = func.json_extract(LmsCourseLink.area_reads, "$.calendar")
    reason = func.json_extract(LmsCourseLink.area_reads, "$.calendar.reason")
    read_at = func.json_extract(LmsCourseLink.area_reads, "$.calendar.read_at")
    at = func.json_extract(LmsCourseLink.area_reads, "$.calendar.at")
    return or_(
        calendar.is_(None),
        read_at.is_(None) & reason.in_(sorted(rules.PASSING)) & (at <= tried_before.isoformat()),
    )


def _queue_first_calendar_reads(
    ctx: SyncCtx, links: tuple[list[LmsCourseLink], list[LmsCourseLink]], room: int
) -> int:
    """Queues these first reads, the active term's first, at most `room`; skips courses with a
    sync queued or running already."""
    current, ended = links
    busy = syncing_courses(ctx, [li.course_id for li in current + ended])
    current = [li for li in current if li.course_id not in busy][:room]
    ended = [li for li in ended if li.course_id not in busy][: room - len(current)]
    queued = queue(ctx, current) if current else 0
    if ended:
        queued += queue(ctx, ended, stages=CALENDAR_ONLY)
    return queued


def queue(
    ctx: SyncCtx,
    links: Sequence[LmsCourseLink],
    *,
    manual: bool = False,
    stages: Sequence[str] | None = None,
) -> int:
    """Queues a sync of each link's course (or only of `stages`): one job per course. A course
    already queued is not queued twice; one syncing now syncs again once it ends, as that run
    may have read the course before what this asks for (a restore, a changed setting). Returns
    how many were queued."""
    if not links:
        return 0
    only = list(stages) if stages is not None else None
    # A course never synced first: until then its pages show nothing from the platform.
    ordered = sorted(links, key=lambda li: li.synced_at is not None)
    enqueue_many(
        ctx,
        JOB,
        [
            (
                SyncPayload(course_id=link.course_id, manual=manual, stages=only),
                _dedupe(link.course_id, only),
            )
            for link in ordered
        ],
        again=True,
    )
    for program_id in {li.program_id for li in links}:
        events.publish(ctx, UPDATED, {"program_id": program_id})
    return len(links)


def request_sync(
    ctx: SyncCtx,
    program_id: str,
    course_id: str | None = None,
    *,
    force: bool = False,
    stages: Sequence[str] | None = None,
) -> int:
    """A sync the app asks for: of one course or the Program's, those not synced in the last
    `ON_OPEN` or the server's shortest interval (opening the app), or in the last `COOLDOWN`
    (`force`: the user asked). `stages`: a Refresh of one course's assignments or announcements,
    those stages only (after the course stage), whenever it last synced."""
    academics.get_program_row(ctx, program_id)  # owned, or not found
    if stages is not None:
        links = [
            li
            for li in syncable_links(ctx, program_id, active_only=False)
            if li.course_id == course_id
        ]
        only = ["course", *(s for s in stages if s != "course")]
        return queue(ctx, links, manual=True, stages=only) if links else 0
    # The user asking for one course: its term may have ended, it is read all the same.
    links = syncable_links(ctx, program_id, active_only=not (force and course_id))
    if course_id is not None:
        links = [li for li in links if li.course_id == course_id]
    since = ctx.now - (COOLDOWN if force else max(ON_OPEN, floor(ctx)))
    # A course whose last sync left something not updated is tried again whenever the user
    # asks; a sync queued already is not queued twice either way.
    links = [
        li
        for li in links
        if li.synced_at is None or li.synced_at <= since or (force and _not_updated(li))
    ]
    if not force:
        # Opening the app asks for nothing new: a course syncing now is left to that run.
        busy = syncing_courses(ctx, [li.course_id for li in links])
        links = [li for li in links if li.course_id not in busy]
    queued = queue(ctx, links, manual=force) if links else 0
    if course_id is None and not force:
        # A course whose calendar was never read is read now, whenever it last synced (§4.8).
        # At most a round's worth; the scheduler reads the rest (§4.8).
        current, ended = first_calendar_reads(ctx, program_id)
        picked = {li.course_id for li in links}
        current = [li for li in current if li.course_id not in picked]
        queued += _queue_first_calendar_reads(ctx, (current, ended), PER_TICK)
    return queued


def _not_updated(link: LmsCourseLink) -> bool:
    """Whether the course's last sync left something not updated: a problem of Semestra's, or
    a part the platform did not give (M09 表 5c)."""
    return bool(link.sync_problems) or any(
        (e or {}).get("result") == "unavailable" for e in (link.area_reads or {}).values()
    )


def syncing_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> set[str]:
    """Which of these courses have a sync queued or running (whole, or its calendar only)."""
    keys = {_dedupe(c): c for c in course_ids} | {_dedupe(c, CALENDAR_ONLY): c for c in course_ids}
    if not keys:
        return set()
    rows = ctx.db.scalars(
        select(CoreJob.dedupe_key).where(
            CoreJob.user_id == ctx.user_id,
            CoreJob.kind == JOB,
            CoreJob.status.in_(("pending", "running")),
            CoreJob.dedupe_key.in_(list(keys)),
        )
    )
    return {keys[k] for k in rows if k in keys}


def sync_round(ctx: SyncCtx, course_ids: Sequence[str]) -> tuple[int, int] | None:
    """(done, total) courses of the sync running now when the user asked for it; None when
    none runs or it is the background's own. The round is every course sync queued since the
    oldest one still to finish, counted by course: one the user asked for while another round
    ran joins it."""
    keys = [_dedupe(c) for c in course_ids]
    if not keys:
        return None
    active = list(
        ctx.db.execute(
            select(CoreJob.created_at, CoreJob.payload).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind == JOB,
                CoreJob.status.in_(("pending", "running")),
                CoreJob.dedupe_key.in_(keys),  # a finished job's key is cleared
            )
        )
    )
    if not any((r.payload or {}).get("manual") for r in active):
        return None
    wanted = set(course_ids)
    since = list(
        ctx.db.scalars(
            select(CoreJob.payload).where(
                CoreJob.user_id == ctx.user_id,
                CoreJob.kind == JOB,
                CoreJob.created_at >= min(r.created_at for r in active),
            )
        )
    )
    # By course: one asked for again while the round runs counts once.
    courses = {c for p in since if (c := (p or {}).get("course_id")) in wanted}
    running = {(r.payload or {}).get("course_id") for r in active}
    return len(courses - running), len(courses)


def due_links(ctx: SyncCtx, every: timedelta) -> list[LmsCourseLink]:
    """The ctx user's courses due a sync (`rules.next_sync`): after the account's interval
    `every`, or sooner while parts or items of the last round are left `passing` (M09 表 5c,
    "再试")."""
    links = syncable_links(ctx)
    waiting = [li for li in links if li.synced_at is not None]
    items: dict[str, datetime] = {}
    if waiting:
        rows = ctx.db.execute(
            select(LmsItemCheck.link_id, func.min(LmsItemCheck.unavailable_since))
            .where(
                LmsItemCheck.link_id.in_([li.id for li in waiting]),
                LmsItemCheck.result == "unavailable",
                LmsItemCheck.reason.in_(sorted(rules.PASSING)),
            )
            .group_by(LmsItemCheck.link_id)
        )
        items = {link_id: since for link_id, since in rows if since is not None}

    def due(li: LmsCourseLink) -> bool:
        if li.synced_at is None:
            return True
        since, retry_at = rules.passing_since(li.area_reads)
        if (item := items.get(li.id)) is not None and (since is None or item < since):
            since = item
        return rules.next_sync(li.synced_at, every, floor(ctx), since, retry_at) <= ctx.now

    return [li for li in links if due(li)]


def _due_users(ctx: SyncCtx) -> tuple[Sequence[str], set[str], set[str]]:
    """The users `sync_due` looks at, those who used the app lately, and those away who hear of
    the platform by notification."""
    since = ctx.now - floor(ctx)
    users = (
        ctx.db.scalars(
            select(LmsCourseLink.user_id)
            .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
            .where(
                LmsCourseLink.sync_enabled,
                LmsConnection.credentials_encrypted.is_not(None),
                or_(
                    LmsCourseLink.synced_at.is_(None),
                    LmsCourseLink.synced_at <= since,
                    _calendar_unread(since),
                ),
            )
            .distinct()
        )
    ).all()
    active = auth.active_user_ids(ctx, list(users), ctx.now - INACTIVE)
    listening = notifications.users_with_devices(ctx, [u for u in users if u not in active])
    return users, active, listening


@periodic("lms.sync_due", every=TICK, first_after=timedelta(minutes=1))
async def sync_due(ctx: Ctx) -> None:
    """Queues the courses whose last sync is older than their account's interval, oldest first,
    at most `PER_TICK` a round. Reads only the database, so a restart loses nothing. Only users
    with a course not synced within the server's shortest interval are looked at: no account
    syncs more often than that."""
    users, active, listening = await ctx.run(_due_users)
    room = PER_TICK
    for user_id in users:
        if room <= 0 or (user_id not in active and user_id not in listening):
            continue
        queued = 0

        def due(sys: SyncCtx, room: int = room, listens: bool = user_id in listening) -> None:
            nonlocal queued
            if listens and notifications.settings_of(sys).lms == "off":
                return  # away and not told: nothing to sync for
            # Calendars never read go first (§4.8).
            queued = _queue_first_calendar_reads(sys, first_calendar_reads(sys), room)
            room -= queued
            links = due_links(sys, interval(sys, account(sys)))
            busy = syncing_courses(sys, [li.course_id for li in links])
            links = [li for li in links if li.course_id not in busy][:room]
            queued += queue(sys, links) if links else 0

        try:
            await run_as_system(ctx.state, user_id, due)
        except Exception:
            # One user's broken data must not stop the round.
            log.exception("lms.sync_due_failed", user_id=user_id)
        room -= queued
