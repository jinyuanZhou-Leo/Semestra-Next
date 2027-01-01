"""Reminders (M18 §4): classes, one-off events (the user's and the LMS calendar's), to-dos with a
due time, the daily summary, and those of other modules (`reminder_source`: a habit not checked
in yet).

Planning reads the calendar (M04 sources) for classes and events and the open to-dos (M05, which
include the one of each dated assessment) for the next `HORIZON`, and stores one row per reminder;
it runs when the calendar or the settings change and every few hours to move the horizon on. A
minute tick sends the rows that are due. Only users with at least one device are planned."""

import asyncio
from collections import defaultdict
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from starlette.datastructures import State

from semestra.core.context import AnyCtx, Ctx, SyncCtx, system_ctx
from semestra.core.jobs import periodic
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.academics.zone import home_zone
from semestra.modules.notifications import digest, service, texts
from semestra.modules.notifications.models import NotificationsDevice, NotificationsReminder
from semestra.modules.notifications.settings import NotificationsSettings
from semestra.modules.notifications.sources import CALENDAR, once
from semestra.modules.schedule.calendar import OccurrenceQuery, collect
from semestra.modules.settings import service as settings_service
from semestra.modules.settings.schemas import Preferences
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.models import TasksItem

log = structlog.get_logger()

# Must cover the replanning period plus the longest lead (a day): see `replan_all`.
HORIZON = timedelta(hours=36)
REPLAN_EVERY = timedelta(hours=6)
# A reminder the tick missed by more than this (the server was down) is dropped, not sent late.
STALE = timedelta(minutes=15)

# Kind → setting holding its lead in minutes.
_LEADS = {"class": "class_reminder", "event": "event_reminder", "task": "task_reminder"}
_CALENDAR_KINDS = ("class", "event")


@dataclass(frozen=True)
class _Item:
    """Something to be reminded of: a class, an event or an open to-do with a due time."""

    id: str
    kind: str
    title: str
    start_at: datetime
    location: str | None = None
    course_id: str | None = None
    source: str | None = None


async def _calendar_items(
    ctx: Ctx, program_id: str, start: datetime, end: datetime, kinds: list[str]
) -> list[_Item]:
    q = OccurrenceQuery(program_id, start, end)
    return [
        _Item(o.id, o.kind, o.title, o.start_at, o.location, o.course_id, o.source)
        for o in await collect(ctx, q, CALENDAR, kinds)  # pyright: ignore[reportArgumentType]
        if not o.all_day and o.status not in ("cancelled", "done")
    ]


def _open_tasks(
    ctx: SyncCtx, program: AcademicsProgram, start: datetime, end: datetime
) -> list[_Item]:
    """Open to-dos due at a time in [start, end): those with a date only get no reminder of
    their own (the daily summary names them)."""
    zone = ZoneInfo(program.timezone)
    rows = tasks.program_rows(
        ctx,
        program.id,
        open_only=True,
        due_from=start.astimezone(zone).date(),
        due_to=end.astimezone(zone).date(),
    )
    items: list[_Item] = []
    for r in rows:
        assert r.due_date is not None
        if r.due_time is None:
            continue
        at = datetime.combine(r.due_date, r.due_time, tzinfo=zone)
        if start <= at < end:
            items.append(
                _Item(f"tasks.item:{r.id}", "task", r.title, at.astimezone(UTC), None, r.course_id)
            )
    return items


@dataclass(frozen=True)
class Planned:
    """A reminder another module plans: `key` is unique for the user (prefix it with the kind),
    `params` are kept for its `message`, which decides at `fire_at` whether it is still worth
    sending (the habit may be checked in by then)."""

    key: str
    program_id: str
    fire_at: datetime
    expires_at: datetime
    params: dict[str, object]


@dataclass(frozen=True)
class ReminderSource:
    # Reminders of the ctx user within [since, end) in the given Programs.
    # Either may be written either way (`async def f(ctx: Ctx, ...)` or `def f(ctx: SyncCtx, ...)`).
    plan: (
        Callable[[Ctx, Sequence[AcademicsProgram], datetime, datetime], Awaitable[list[Planned]]]
        | Callable[[SyncCtx, Sequence[AcademicsProgram], datetime, datetime], list[Planned]]
    )
    # What to send for a due row, None when it is not worth it any more.
    message: (
        Callable[[Ctx, NotificationsReminder], Awaitable[service.Message | None]]
        | Callable[[SyncCtx, NotificationsReminder], service.Message | None]
    )


_EXTRA: dict[str, ReminderSource] = {}


def reminder_source(kind: str, source: ReminderSource) -> None:
    """Lets another module plan reminders of its own (M14's habits). Its own settings decide
    whether there are any; quiet hours, devices and sending are this module's. When those
    settings change, the module calls `plan` for the Programs concerned."""
    _EXTRA[kind] = source


def _lead(cfg: NotificationsSettings, setting: str) -> int | None:
    value = getattr(cfg, setting)
    return None if value == "off" else int(value)


def _start(ctx: SyncCtx, program_ids: list[str] | None) -> _Start | None:
    """The settings and Programs to plan; None without a device. Reads only."""
    if not service.has_devices(ctx):
        return None
    programs = [
        p for p in academics.program_rows(ctx) if program_ids is None or p.id in program_ids
    ]
    return service.settings_of(ctx), programs


type _Start = tuple[NotificationsSettings, list[AcademicsProgram]]

# What `_apply` compares and keeps of a planned row.
_FIELDS = ("program_id", "kind", "fire_at", "expires_at", "params")


def _apply(ctx: SyncCtx, program_ids: list[str] | None, rows: list[dict[str, object]]) -> None:
    """Makes the pending reminders of the planned Programs those of `rows`, writing only what
    differs, in one database call: planning again with nothing changed writes nothing, so it
    takes no write lock. Sent and skipped rows stay until planning can no longer bring their
    reminder back, `STALE` after their occurrence is past (their key keeps a reminder from being
    sent twice); a planned row with such a key is left out.

    The rows are read before the first write begins the transaction, so the minute's send
    may claim one in between (`pending` → `sent`): a pending row is changed or deleted only
    while it is still pending, never by what was read."""
    R = NotificationsReminder
    existing = ctx.db.execute(
        select(R.id, R.key, R.status, *(getattr(R, f) for f in _FIELDS)).where(
            R.user_id == ctx.user_id
        )
    ).all()
    planned = {row["key"]: row for row in rows}
    expired: list[str] = []
    stale: list[str] = []
    kept: set[object] = set()
    for row in existing:
        if row.expires_at < ctx.now - STALE:
            expired.append(row.id)
            continue
        in_scope = program_ids is None or row.program_id in program_ids
        if in_scope and row.status == "pending" and row.key not in planned:
            stale.append(row.id)
            continue
        kept.add(row.key)
        wanted = planned.get(row.key)
        if wanted is not None and row.status == "pending":
            changed = {f: wanted[f] for f in _FIELDS if getattr(row, f) != wanted[f]}
            if changed:
                ctx.db.execute(
                    update(R).where(R.id == row.id, R.status == "pending").values(**changed)
                )
    if expired:
        ctx.db.execute(delete(R).where(R.id.in_(expired)))
    if stale:
        ctx.db.execute(delete(R).where(R.id.in_(stale), R.status == "pending"))
    new = [row for key, row in planned.items() if key not in kept]
    if new:
        ctx.db.execute(
            sqlite_insert(R)
            .values([{"user_id": ctx.user_id, **row} for row in new])
            .on_conflict_do_nothing(index_elements=["user_id", "key"])
        )


@dataclass
class _Turn:
    """A user's planning: one at a time, and requests made while one runs are merged into the
    next (`plan`)."""

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    # The Programs asked for since the last run began: None means all of them.
    wanted: set[str] | None = field(default_factory=lambda: set[str]())
    asked: bool = False
    users: int = 0


def _turns(state: State) -> dict[str, _Turn]:
    turns: dict[str, _Turn] | None = getattr(state, "reminder_turns", None)
    if turns is None:
        turns = state.reminder_turns = {}
    return turns


async def plan(ctx: Ctx, program_ids: list[str] | None = None) -> None:
    """Replaces the pending reminders of the ctx user (of `program_ids`, or all Programs).

    Everything is read and worked out first, holding no write lock; the difference is written
    in one database call at the end (`_apply`) and committed. The caller's transaction must not
    have written yet (it would hold the write lock while this reads): commit first. A user's
    plans run one at a time, so one that reads after another's changes also writes after it;
    what is asked while one runs is merged into a single next run (twenty to-dos checked off
    during a plan replan once more, not twenty times). A request that a later run covered
    returns at once; a run that fails leaves what it was asked for to the next one."""
    if ctx.db in ctx.state.db_threads.writing:
        raise RuntimeError(
            "reminders.plan in a transaction that has written: it would hold the write lock "
            "while planning, and commit the caller's work. Commit first."
        )
    turns = _turns(ctx.state)
    turn = turns.setdefault(ctx.user_id, _Turn())
    if program_ids is None or turn.wanted is None:
        turn.wanted = None
    else:
        turn.wanted.update(program_ids)
    turn.asked = True
    turn.users += 1
    try:
        async with turn.lock:
            if not turn.asked:
                return  # a run that began after this was asked has planned it
            taken = turn.wanted
            scope = None if taken is None else sorted(taken)
            turn.wanted, turn.asked = set(), False
            try:
                rows = await _planned(ctx, scope)
                await ctx.run(_apply, scope, rows)
                # Within the turn: the next run's `_apply` reads what this one wrote.
                await ctx.commit()
            except BaseException:
                # Requests merged into this run are waiting: the next of them plans it all.
                if taken is None or turn.wanted is None:
                    turn.wanted = None
                else:
                    turn.wanted |= taken
                turn.asked = True
                raise
    finally:
        turn.users -= 1
        if turn.users == 0:
            turns.pop(ctx.user_id, None)


async def _planned(ctx: Ctx, program_ids: list[str] | None) -> list[dict[str, object]]:
    """The reminders the Programs should have now. Reads only."""
    started = await ctx.run(_start, program_ids)
    if started is None:
        return []
    cfg, programs = started
    leads = {
        kind: lead for kind, setting in _LEADS.items() if (lead := _lead(cfg, setting)) is not None
    }
    # Sent rows keep their key, so a reminder a little late is still planned but never repeated.
    since = ctx.now - STALE
    end = ctx.now + HORIZON
    rows: list[dict[str, object]] = []
    for program in programs:
        items: list[_Item] = []
        # An LMS calendar event that is the copy of a class or to-do stays named once (`once`)
        # whether or not those are reminded: turning their reminders off must not bring the same
        # thing back as an event. So with event reminders on, the others are read too.
        calendar_kinds: list[str] = (
            list(_CALENDAR_KINDS)
            if "event" in leads
            else [kind for kind in leads if kind in _CALENDAR_KINDS]
        )
        if calendar_kinds:
            items += await _calendar_items(ctx, program.id, since, end, calendar_kinds)
        if "task" in leads or "event" in leads:
            items += await ctx.run(_open_tasks, program, since, end)
        for item in once(items):
            if (lead := leads.get(item.kind)) is None:
                continue
            fire_at = item.start_at - timedelta(minutes=lead)
            if fire_at < since:
                continue
            rows.append(
                {
                    "program_id": program.id,
                    # The start is part of the key: a class moved to another time is
                    # reminded again at the new one.
                    "key": f"{item.id}:{item.start_at.isoformat()}:{lead}",
                    "kind": item.kind,
                    "fire_at": fire_at,
                    "expires_at": item.start_at,
                    "params": {
                        "title": item.title,
                        "start_at": item.start_at.isoformat(),
                        "location": item.location,
                        "lead": lead,
                    },
                }
            )
        digest = _digest_row(ctx, program, cfg)
        if digest is not None:
            rows.append({"program_id": program.id, **digest})
    for kind, source in _EXTRA.items():
        rows += [
            {
                "program_id": p.program_id,
                "key": p.key,
                "kind": kind,
                "fire_at": p.fire_at,
                "expires_at": p.expires_at,
                "params": p.params,
            }
            for p in await ctx.call(source.plan, programs, since, end)
            if p.fire_at >= since
        ]
    return rows


def _digest_row(
    ctx: AnyCtx, program: AcademicsProgram, cfg: NotificationsSettings
) -> dict[str, object] | None:
    if cfg.daily_digest == "off":
        return None
    zone = ZoneInfo(program.timezone)
    local = ctx.now.astimezone(zone)
    at = datetime.combine(local.date(), time(int(cfg.daily_digest)), tzinfo=zone)
    # Just after the hour, before the tick: today's summary is still due, as other reminders.
    if at < local - STALE:
        at += timedelta(days=1)
    if at - local > HORIZON:
        return None
    day = at.date()
    return {
        "key": f"digest:{program.id}:{day.isoformat()}",
        "kind": "digest",
        "fire_at": at.astimezone(ctx.now.tzinfo),
        "expires_at": datetime.combine(day + timedelta(days=1), time(), tzinfo=zone),
        "params": {"day": day.isoformat()},
    }


# --- sending --------------------------------------------------------------------------------


def _program_and_preferences(
    ctx: SyncCtx, program_id: str
) -> tuple[AcademicsProgram, Preferences] | None:
    program = ctx.db.get(AcademicsProgram, program_id)
    if program is None:
        return None
    return program, settings_service.get_preferences(ctx)


async def _message(ctx: Ctx, row: NotificationsReminder) -> service.Message | None:
    """What to send for a due row; None when there is nothing worth saying."""
    found = await ctx.run(_program_and_preferences, row.program_id)
    if found is None:
        return None
    program, prefs = found
    zone = ZoneInfo(program.timezone)
    locale = ctx.user.locale if ctx.user and ctx.user.locale else ctx.locale
    if row.kind == "digest":
        return await digest.message(ctx, program, locale, prefs.time_format)
    if row.kind in _EXTRA:
        return await ctx.call(_EXTRA[row.kind].message, row)
    p = row.params
    start = datetime.fromisoformat(p["start_at"]).astimezone(zone)
    lead = int(p["lead"])
    when = texts.clock(start, locale, prefs.time_format)
    page = "tasks" if row.kind == "task" else "today"
    note = None
    if row.kind == "task":
        # A platform assignment handed in needs no reminder; one still to hand in says so.
        task_id = row.key.split(":", 2)[1]
        state = await _hand_in(ctx, program.id, task_id)
        if state == "done":
            return None
        if state == "pending":
            note = texts.word(locale, "not_submitted")
    return service.Message(
        kind=f"{row.kind}_{'now' if lead == 0 else 'soon'}",
        params={
            "title": p["title"],
            "lead": texts.lead(locale, lead),
            "details": texts.details(locale, note, when, p.get("location")),
        },
        url=f"/p/{program.id}/{page}",
        hidden_only=False,
        tag=row.key,
        urgency="high",
    )


def _task(ctx: SyncCtx, task_id: str) -> TasksItem | None:
    return ctx.db.get(TasksItem, task_id)


async def _hand_in(ctx: Ctx, program_id: str, task_id: str) -> str | None:
    task = await ctx.run(_task, task_id)
    if task is None:
        return None
    # Imported here: the LMS sync sends notifications, so the modules import each other.
    from semestra.modules.lms import assignment as lms_assignment

    states = await ctx.run(lms_assignment.hand_in, program_id)
    return states.get(task.id) or (states.get(task.assessment_id) if task.assessment_id else None)


def _claim_due(ctx: SyncCtx) -> list[tuple[str, str]]:
    now = ctx.now
    ctx.db.execute(
        update(NotificationsReminder)
        .where(
            NotificationsReminder.status == "pending",
            NotificationsReminder.fire_at < now - STALE,
        )
        .values(status="skipped")
    )
    due = ctx.db.execute(
        select(NotificationsReminder.user_id, NotificationsReminder.id)
        .where(
            NotificationsReminder.status == "pending",
            NotificationsReminder.fire_at <= now,
        )
        .order_by(NotificationsReminder.fire_at)
    ).all()
    ctx.db.commit()
    return [(user_id, row_id) for user_id, row_id in due]


async def send_due(state: State) -> None:
    """The minute tick: sends what is due, user by user, each in its own transaction."""
    async with system_ctx(state) as ctx:
        due = await ctx.run(_claim_due)
    by_user = defaultdict[str, list[str]](list)
    for user_id, row_id in due:
        by_user[user_id].append(row_id)
    for user_id, ids in by_user.items():
        try:
            await _send_for(state, user_id, ids)
        except Exception:
            log.exception("reminders_failed", user_id=user_id)


def _claim(ctx: SyncCtx, ids: list[str]) -> list[NotificationsReminder]:
    """Marks the rows sent (skipped in quiet hours) before anything is pushed; the rows to push."""
    cfg = service.settings_of(ctx)
    quiet = service.in_quiet_hours(cfg, ctx.now.astimezone(home_zone(ctx)))
    # Claimed in one statement before the push: another process running the same tick, or
    # a slow push service holding this one past the next tick, cannot send them again.
    claimed = ctx.db.scalars(
        update(NotificationsReminder)
        .where(NotificationsReminder.id.in_(ids), NotificationsReminder.status == "pending")
        .values(status="skipped" if quiet else "sent")
        .returning(NotificationsReminder.id)
    ).all()
    ctx.db.commit()
    if quiet or not claimed:
        return []
    return list(
        ctx.db.scalars(
            select(NotificationsReminder)
            .where(NotificationsReminder.id.in_(claimed))
            .order_by(NotificationsReminder.fire_at)
        ).all()
    )


async def _send_for(state: State, user_id: str, ids: list[str]) -> None:
    async with system_ctx(state, user_id) as ctx:
        if ctx.user is None:
            return
        for row in await ctx.run(_claim, ids):
            message = await _message(ctx, row)
            if message is not None:
                await service.deliver(ctx, message)
            # Each push's cleanup (gone devices) is committed before the next push waits on a
            # push service, so no write is held meanwhile.
            await ctx.commit()


@periodic("notifications.reminders.send", every=timedelta(minutes=1))
async def _tick(ctx: Ctx) -> None:
    await send_due(ctx.state)


async def replan_user(state: State, user_id: str, program_ids: list[str] | None = None) -> None:
    async with system_ctx(state, user_id) as ctx:
        if ctx.user is None:
            return
        await plan(ctx, program_ids)


def _users_with_live_devices(ctx: SyncCtx) -> list[str]:
    return list(
        ctx.db.scalars(
            service.live(ctx).with_only_columns(NotificationsDevice.user_id).distinct()
        ).all()
    )


@periodic("notifications.reminders.plan", every=REPLAN_EVERY, first_after=timedelta(minutes=2))
async def replan_all(ctx: Ctx) -> None:
    """Moves every horizon on. A reminder is planned at least `HORIZON - REPLAN_EVERY` (30 h)
    before its occurrence, which covers the longest lead (1 day)."""
    # Only users with a device that can still receive: the others would be planned for nothing.
    for user_id in await ctx.run(_users_with_live_devices):
        try:
            await replan_user(ctx.state, user_id)
        except Exception:
            log.exception("reminders_plan_failed", user_id=user_id)
