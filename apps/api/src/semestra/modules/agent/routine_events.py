"""What starts a routine on an event (M12 自动任务 · 事件触发).

Only what Semestra already learns: what a background course sync found new (M09
`lms.course.synced`: announcements, assignments, grades or feedback, changed due dates, course
materials), files the user uploads (M07 `files.item.created` from an upload) and open to-dos
coming due (looked at every few minutes). The sync never tells what a course brings in when it
is first linked, a restored backup tells nothing, and what Sem saves itself is no upload, so
none of these start a routine.

What happens is offered to the Program's routines on that kind of event (`offer`): those whose
courses it is about gather it in a `queued` run that starts `GATHER` after its first event, so
what one sync finds in several courses is one run (`routines._start`).
"""

from datetime import UTC, datetime, time, timedelta
from typing import Any
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import select

from semestra.core.context import Ctx, run_as_system
from semestra.core.events import Event, events
from semestra.core.jobs import periodic
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun
from semestra.modules.agent.routine_rules import GATHER, LEADS, EventKind, EventTrigger
from semestra.modules.agent.routines import UPDATED

log = structlog.get_logger()

# A to-do with a day but no time is due when that day ends.
END_OF_DAY = time(23, 59)
DUE_SOON_EVERY = timedelta(minutes=5)

# What a sync's notice (M09 `sync.Notice.kind`) is as an event.
_NOTICES: dict[str, EventKind] = {
    "announcement": "announcement",
    "assignment": "assignment",
    "grade": "grade",
    "due_changed": "due_changed",
    "material": "file",
}


def item(
    kind: EventKind,
    course_id: str | None,
    course: str | None,
    ref: str,
    title: str,
    url: str,
    at: datetime,
) -> dict[str, Any]:
    return {
        "event": kind,
        "course_id": course_id,
        "course": course,
        "ref": ref,
        "title": title,
        "url": url,
        "at": at.isoformat(),
    }


async def offer(ctx: Ctx, program_id: str, kind: EventKind, items: list[dict[str, Any]]) -> None:
    """Gives what happened to the Program's routines on this kind of event that are on: each
    adds what is about its courses to its gathering run, or starts one."""
    if not items:
        return
    rows = await ctx.db.scalars(
        select(AgentRoutine).where(
            AgentRoutine.user_id == ctx.user_id,
            AgentRoutine.program_id == program_id,
            AgentRoutine.enabled.is_(True),
            AgentRoutine.event.is_not(None),
        )
    )
    for row in rows:
        assert row.event is not None
        event = EventTrigger.model_validate(row.event)
        if event.kind != kind:
            continue
        mine = [i for i in items if event.wants(i["course_id"])]
        if mine:
            await _gather(ctx, row, mine)


async def _gather(ctx: Ctx, row: AgentRoutine, items: list[dict[str, Any]]) -> None:
    run = await ctx.db.scalar(
        select(AgentRoutineRun).where(
            AgentRoutineRun.routine_id == row.id, AgentRoutineRun.status == "queued"
        )
    )
    if run is None:
        ctx.db.add(
            AgentRoutineRun(
                user_id=row.user_id,
                routine_id=row.id,
                scheduled_for=ctx.now + GATHER,
                manual=False,
                status="queued",
                trigger=items,
                created_at=ctx.now,
            )
        )
    else:
        known = {(i["event"], i["ref"]) for i in run.trigger or []}
        new = [i for i in items if (i["event"], i["ref"]) not in known]
        if not new:
            return
        run.trigger = [*(run.trigger or []), *new]
    await ctx.db.flush()
    await events.publish(ctx, UPDATED, {"routine_id": row.id})


async def _course_name(ctx: Ctx, course_id: str) -> str:
    from semestra.modules.academics import service as academics

    course = await academics.get_course_row(ctx, course_id)
    return course.alias or course.code or course.title


# --- the learning platform's sync -----------------------------------------------------------


@events.subscribe("lms.course.synced")
async def on_course_synced(ctx: Ctx, event: Event) -> None:
    from semestra.modules.lms import pages as lms_pages

    data = event.data
    notices = data.get("notices") or []
    if not notices or ctx.user is None:
        return
    course_id, program_id = str(data["course_id"]), str(data["program_id"])
    page = f"/p/{program_id}/c/{course_id}"
    name = await _course_name(ctx, course_id)
    by_kind: dict[EventKind, list[dict[str, Any]]] = {}
    for n in notices:
        kind = _NOTICES.get(str(n.get("kind")))
        if kind is None:
            continue
        ext, title = str(n["external_id"]), str(n.get("title") or "")
        if kind == "announcement":
            ref = f"announcement:{ext}"
            url = f"{page}/{lms_pages.announcements_path(course_id, ext)}"
        elif kind == "file":
            if not n.get("item_id"):
                continue
            ref = str(n["item_id"])
            url = f"{page}/files?{urlencode({'file': ref})}"
        else:
            ref = f"assignment:{ext}"
            query = {"assignment": f"{course_id}:{ext}"}
            if kind == "grade":
                query["view"] = "feedback"
            url = f"{page}/grades?{urlencode(query)}"
        by_kind.setdefault(kind, []).append(item(kind, course_id, name, ref, title, url, ctx.now))
    for kind, items in by_kind.items():
        await offer(ctx, program_id, kind, items)


# --- files the user uploads -------------------------------------------------------------------


@events.subscribe("files.item.created")
async def on_file_created(ctx: Ctx, event: Event) -> None:
    data = event.data
    if not data.get("uploaded") or ctx.user is None:
        return
    from semestra.modules.academics import service as academics

    course_id, item_id = str(data["course_id"]), str(data["item_id"])
    course = await academics.get_course_row(ctx, course_id)
    url = f"/p/{course.program_id}/c/{course_id}/files?{urlencode({'file': item_id})}"
    name = course.alias or course.code or course.title
    found = item("file", course_id, name, item_id, str(data.get("name") or ""), url, ctx.now)
    await offer(ctx, course.program_id, "file", [found])


# --- to-dos coming due ----------------------------------------------------------------------


def _due_at(due_date: Any, due_time: time | None, zone: ZoneInfo) -> datetime:
    return datetime.combine(due_date, due_time or END_OF_DAY, tzinfo=zone).astimezone(UTC)


async def _due_soon(ctx: Ctx, routine_id: str) -> None:
    """The open to-dos of the routine's courses whose `lead` before they are due began since it
    last looked (never before it was turned on)."""
    from semestra.modules.academics import service as academics
    from semestra.modules.tasks import service as tasks

    row = await ctx.db.get(AgentRoutine, routine_id)
    if row is None or not row.enabled or row.event is None:
        return
    event = EventTrigger.model_validate(row.event)
    if event.kind != "due_soon" or event.lead is None:
        return
    lead = LEADS[event.lead]
    since = max(x for x in (row.checked_until, row.armed_at, row.created_at) if x is not None)
    row.checked_until = ctx.now
    program = await academics.get_program_row(ctx, row.program_id)
    zone = ZoneInfo(program.timezone)
    start, end = since + lead, ctx.now + lead
    tasks_rows = await tasks.program_rows(
        ctx,
        row.program_id,
        open_only=True,
        due_from=start.astimezone(zone).date(),
        due_to=end.astimezone(zone).date(),
    )
    names: dict[str, str] = {}
    found: list[dict[str, Any]] = []
    for t in tasks_rows:
        if t.due_date is None or not event.wants(t.course_id):
            continue
        if not start < _due_at(t.due_date, t.due_time, zone) <= end:
            continue
        course = None
        if t.course_id is not None:
            if t.course_id not in names:
                names[t.course_id] = await _course_name(ctx, t.course_id)
            course = names[t.course_id]
        page = f"/p/{row.program_id}" + (f"/c/{t.course_id}" if t.course_id else "")
        url = f"{page}/tasks?{urlencode({'task': t.id})}"
        found.append(item("due_soon", t.course_id, course, t.id, t.title, url, ctx.now))
    if found:
        await _gather(ctx, row, found)


@periodic("agent.routines.due_soon", every=DUE_SOON_EVERY, first_after=timedelta(seconds=30))
async def due_soon(ctx: Ctx) -> None:
    rows = (
        await ctx.db.execute(
            select(AgentRoutine.id, AgentRoutine.user_id, AgentRoutine.event).where(
                AgentRoutine.enabled.is_(True), AgentRoutine.event.is_not(None)
            )
        )
    ).all()
    await ctx.db.rollback()
    for routine_id, user_id, event in rows:
        if (event or {}).get("kind") != "due_soon":
            continue
        try:
            await run_as_system(ctx.state, user_id, lambda c, r=routine_id: _due_soon(c, r))
        except Exception:
            log.exception("agent.routine.due_soon_failed", routine_id=routine_id)
