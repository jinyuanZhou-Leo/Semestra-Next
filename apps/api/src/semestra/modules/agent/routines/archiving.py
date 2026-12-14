"""Where a routine's run conversations go when their runs do (M12 自动任务 · 归档).

A run's conversation is opened from the routine's runs, not from the conversation list. When the
run record goes (the routine is deleted, or the run is past its 90 days), the conversation would
join the list, so it moves to Archived instead, every one of them whatever the run's outcome.
Without its run, the list no longer shows the day it ran, so the day is written into its title,
in the user's language: "Morning plan · Dec 14, 2026" (the title is the user's own data, like the
routine's name it starts from).

`archived_at` itself only ever means the user archived a conversation, or it moved here."""

from datetime import date

from sqlalchemy import ColumnElement, Select, func, select, update

from semestra.core.context import DEFAULT_LOCALE, SyncCtx, pick_locale, system_sync_ctx
from semestra.modules.agent.models import AgentRoutine, AgentRoutineRun, AgentSession
from semestra.modules.agent.routines import views

# The run's day as the app shows a date (`formatDate` in the web app, medium style).
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
_SEPARATOR = " · "


def _day(day: date, locale: str) -> str:
    if locale == "zh-CN":
        return f"{day.year}年{day.month}月{day.day}日"
    return f"{_MONTHS[day.month - 1]} {day.day}, {day.year}"


def moving(*runs: ColumnElement[bool]) -> Select[str, str]:
    """(routine id, conversation id) of the conversations of these runs that move to Archived
    when the runs go: those not archived yet. What the delete confirmation counts
    (`RoutineOut.conversations`, the card's `archived_conversations`) and what `archive` moves."""
    return (
        select(AgentRoutineRun.routine_id, AgentSession.id)
        .join(AgentSession, AgentSession.id == AgentRoutineRun.session_id)
        .where(*runs, AgentSession.archived_at.is_(None))
    )


def count(ctx: SyncCtx, *runs: ColumnElement[bool]) -> int:
    """How many conversations `archive` would move for these runs."""
    rows = moving(*runs).subquery()
    return ctx.db.scalar(select(func.count(func.distinct(rows.c.id)))) or 0


def archive(ctx: SyncCtx, *runs: ColumnElement[bool]) -> None:
    """Before the runs matching `runs` are deleted: their conversations move to Archived, each
    named with the day its run was due in the Program's time zone."""
    ids = list(ctx.db.scalars(select(moving(*runs).subquery().c.id).distinct()).all())
    rows = ctx.db.execute(
        select(
            AgentRoutineRun.user_id,
            AgentRoutineRun.session_id,
            AgentRoutineRun.scheduled_for,
            AgentRoutine.program_id,
            AgentRoutine.title,
        )
        .join(AgentRoutine, AgentRoutine.id == AgentRoutineRun.routine_id)
        .where(*runs, AgentRoutineRun.session_id.is_not(None))
        .order_by(AgentRoutineRun.scheduled_for)
    ).all()
    named: set[str] = set()
    for user_id, session_id, scheduled_for, program_id, routine_title in rows:
        if session_id is None or session_id in named:
            continue  # several runs in one conversation: the first one's day
        named.add(session_id)
        session = ctx.db.get(AgentSession, session_id)
        if session is None:
            continue
        owner = _as(ctx, user_id)
        day = scheduled_for.astimezone(views.zone_of(owner, program_id)).date()
        label = _day(day, _locale(owner))
        session.title = f"{session.title or routine_title}{_SEPARATOR}{label}"
    if ids:
        ctx.db.execute(
            update(AgentSession).where(AgentSession.id.in_(ids)).values(archived_at=ctx.now)
        )
    ctx.db.flush()


def _as(ctx: SyncCtx, user_id: str) -> SyncCtx:
    """The ctx of the runs' user: the caller's, or (for the daily cleanup) one of their own."""
    if ctx.user is not None and ctx.user.id == user_id:
        return ctx
    return system_sync_ctx(ctx.state, ctx.db, user_id)


def _locale(ctx: SyncCtx) -> str:
    # As the routines are listed (`views.routines_out`): the account's language first.
    if ctx.user is not None and ctx.user.locale:
        return pick_locale(None, ctx.user.locale)
    return ctx.locale or DEFAULT_LOCALE
