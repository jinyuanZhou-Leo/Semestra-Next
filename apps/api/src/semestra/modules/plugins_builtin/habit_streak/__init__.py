"""Habit streak plugin (M14 §2): check-ins per habit card and streak statistics."""

from semestra.core.events import events
from semestra.modules.plugins_builtin.habit_streak import (  # noqa: F401  (registers on import)
    capabilities,
    models,
    reminders,
    subscribers,
)
from semestra.modules.plugins_builtin.habit_streak.service import CHECKIN_UPDATED

events.declare(CHECKIN_UPDATED)
