from datetime import date, timedelta
from typing import Any

from sqlalchemy import delete, func, select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.plugins_builtin import instances
from semestra.modules.plugins_builtin.habit_streak import streak
from semestra.modules.plugins_builtin.habit_streak.models import HabitCheckin
from semestra.modules.plugins_builtin.habit_streak.schemas import (
    BACKFILL_DAYS,
    CARD_IDS,
    DEFAULT_COLOR,
    DEFAULT_GOAL,
    DEFAULT_ICON,
    DEFAULT_NAME,
    DEFAULT_SHOW_TOAST,
    DEFAULT_WEEKLY_TARGET,
    MAX_LIST_DAYS,
    CheckinList,
    CheckinToggleResult,
    HabitList,
    HabitStreakGet,
    HabitSummary,
)

CHECKIN_UPDATED = "habit.checkin.updated"
"""A day was checked or unchecked, from the card or by Sem: the habit's stats changed."""


def _habit(ctx: SyncCtx, instance_id: str) -> tuple[instances.CardInstance, date]:
    """The habit card and today in its Program's time zone."""
    instance = instances.get_card_instance(ctx, instance_id, card_ids=CARD_IDS)
    program = instances.instance_program(ctx, instance)
    return instance, academics.program_today(ctx, program)


def _days(ctx: SyncCtx, instance_id: str) -> set[date]:
    rows = ctx.db.scalars(
        select(HabitCheckin.day).where(
            HabitCheckin.user_id == ctx.user_id, HabitCheckin.instance_id == instance_id
        )
    )
    return set(rows)


def goal_of(settings: dict[str, Any]) -> tuple[str, int]:
    goal = "weekly" if settings.get("goal", DEFAULT_GOAL) == "weekly" else "daily"
    target = settings.get("weekly_target", DEFAULT_WEEKLY_TARGET)
    if not isinstance(target, int) or isinstance(target, bool) or not 1 <= target <= 7:
        target = DEFAULT_WEEKLY_TARGET
    return goal, target


def _stats(
    ctx: SyncCtx, instance: instances.CardInstance, today: date, days: set[date]
) -> HabitStreakGet:
    goal, target = goal_of(instance.settings)
    week_start = academics.week_start(ctx)
    if goal == "weekly":
        current, longest = streak.weekly_streaks(days, today, target, week_start)
        done = streak.week_count(days, today, week_start)
    else:
        current, longest = streak.daily_streaks(days, today)
        done = 1 if today in days else 0
    return HabitStreakGet(
        goal="weekly" if goal == "weekly" else "daily",
        weekly_target=target,
        current_streak=current,
        longest_streak=longest,
        total=len(days),
        period_done=done,
        period_target=target if goal == "weekly" else 1,
        today=today,
        week_start=week_start,
        checked_today=today in days,
    )


def left_today(ctx: SyncCtx, instance: instances.CardInstance, today: date) -> int:
    """Check-ins still due for the running period, 0 when nothing is due today: today is
    checked, or the week already reached its target (the daily reminder, M18)."""
    days = _days(ctx, instance.instance_id)
    if today in days:
        return 0
    goal, target = goal_of(instance.settings)
    if goal != "weekly":
        return 1
    week_start = academics.week_start(ctx)
    return max(target - streak.week_count(days, today, week_start), 0)


def stats(ctx: SyncCtx, instance_id: str) -> HabitStreakGet:
    instance, today = _habit(ctx, instance_id)
    return _stats(ctx, instance, today, _days(ctx, instance_id))


def list_for_program(ctx: SyncCtx, program_id: str) -> HabitList:
    """The Program's habit cards (on any of its boards), each with its stats: what the phone's
    Today lists to check in (M17 §4.3)."""
    program = academics.get_program_row(ctx, program_id)
    today = academics.program_today(ctx, program)
    items: list[HabitSummary] = []
    for instance in instances.all_card_instances(ctx, card_ids=CARD_IDS):
        if (instances.instance_program(ctx, instance)).id != program.id:
            continue
        settings = instance.settings
        items.append(
            HabitSummary(
                instance_id=instance.instance_id,
                name=str(settings.get("name") or DEFAULT_NAME),
                icon=str(settings.get("icon") or DEFAULT_ICON),
                color=str(settings.get("color") or DEFAULT_COLOR),
                show_toast=bool(settings.get("show_toast", DEFAULT_SHOW_TOAST)),
                stats=_stats(ctx, instance, today, _days(ctx, instance.instance_id)),
            )
        )
    return HabitList(items=items, today=today, week_start=academics.week_start(ctx))


def list_checkins(ctx: SyncCtx, instance_id: str, from_date: date, to_date: date) -> CheckinList:
    _habit(ctx, instance_id)
    if to_date < from_date or (to_date - from_date).days >= MAX_LIST_DAYS:
        raise AppError("habit.range_invalid", 422, max_days=MAX_LIST_DAYS)
    rows = ctx.db.scalars(
        select(HabitCheckin.day)
        .where(
            HabitCheckin.user_id == ctx.user_id,
            HabitCheckin.instance_id == instance_id,
            HabitCheckin.day >= from_date,
            HabitCheckin.day <= to_date,
        )
        .order_by(HabitCheckin.day)
    )
    return CheckinList(items=list(rows))


def toggle(ctx: SyncCtx, instance_id: str, day: date) -> CheckinToggleResult:
    return set_checkin(ctx, instance_id, day, None)


def set_checkin(
    ctx: SyncCtx, instance_id: str, day: date, checked: bool | None
) -> CheckinToggleResult:
    """Checks or unchecks a day; `checked=None` flips it (the card's click). Setting the state
    it already has changes nothing, so a repeated call is safe."""
    instance, today = _habit(ctx, instance_id)
    earliest = today - timedelta(days=BACKFILL_DAYS)
    if not earliest <= day <= today:
        raise AppError("habit.date_out_of_range", 422, earliest=earliest.isoformat())
    existing = ctx.db.scalar(
        select(HabitCheckin).where(
            HabitCheckin.user_id == ctx.user_id,
            HabitCheckin.instance_id == instance_id,
            HabitCheckin.day == day,
        )
    )
    want = existing is None if checked is None else checked
    if existing is not None and not want:
        ctx.db.delete(existing)
    elif existing is None and want:
        ctx.db.add(HabitCheckin(user_id=ctx.user_id, instance_id=instance_id, day=day))
    if (existing is None) == want:
        events.publish(ctx, CHECKIN_UPDATED, {"instance_id": instance_id})
    ctx.db.flush()
    return CheckinToggleResult(
        date=day,
        checked=want,
        stats=_stats(ctx, instance, today, _days(ctx, instance_id)),
    )


def delete_for_instance(ctx: SyncCtx, user_id: str, instance_id: str) -> None:
    ctx.db.execute(
        delete(HabitCheckin).where(
            HabitCheckin.user_id == user_id, HabitCheckin.instance_id == instance_id
        )
    )


def purge(ctx: SyncCtx, user_id: str) -> None:
    """All of the user's check-ins (plugin uninstalled with its data, or account deletion)."""
    ctx.db.execute(delete(HabitCheckin).where(HabitCheckin.user_id == user_id))


def count(ctx: SyncCtx, user_id: str) -> int:
    return (
        ctx.db.scalar(
            select(func.count()).select_from(HabitCheckin).where(HabitCheckin.user_id == user_id)
        )
    ) or 0
