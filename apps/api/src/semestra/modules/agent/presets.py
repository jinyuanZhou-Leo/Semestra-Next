"""Presets of routines (M12 自动任务 · 预设): ready-made ones the user adds from the routines
page or by asking Sem. Adding one copies its name and prompt, in the user's language, into a
routine of their own that they can change; a preset that changes later never changes it.

The texts are in `preset_texts/<locale>.json` (both locales have the same keys, tested): they
become the user's own routine, like a notification's text (M18) they are rendered here."""

import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from semestra.core.context import DEFAULT_LOCALE, SUPPORTED_LOCALES
from semestra.modules.agent.routine_rules import EventTrigger, Schedule

_DIR = Path(__file__).resolve().parent / "preset_texts"

PresetId = Literal[
    "announcement_changes",
    "daily_plan",
    "weekly_review",
    "grade_insight",
    "assignment_brief",
    "due_check",
]


@dataclass(frozen=True)
class Preset:
    id: PresetId
    schedule: Schedule | None = None
    event: EventTrigger | None = None


PRESETS: tuple[Preset, ...] = (
    Preset("announcement_changes", event=EventTrigger(kind="announcement")),
    Preset(
        "daily_plan",
        schedule=Schedule(kind="weekly", time="08:00", weekdays=["mo", "tu", "we", "th", "fr"]),
    ),
    Preset("weekly_review", schedule=Schedule(kind="weekly", time="20:00", weekdays=["su"])),
    Preset("grade_insight", event=EventTrigger(kind="grade")),
    Preset("assignment_brief", event=EventTrigger(kind="assignment")),
    Preset("due_check", event=EventTrigger(kind="due_soon", lead="1d")),
)
BY_ID = {p.id: p for p in PRESETS}


@cache
def texts(locale: str) -> dict[str, dict[str, str]]:
    if locale not in SUPPORTED_LOCALES:
        locale = DEFAULT_LOCALE
    return json.loads((_DIR / f"{locale}.json").read_text(encoding="utf-8"))


class PresetOut(BaseModel):
    id: PresetId
    title: str = Field(description="The name a routine added from it gets")
    prompt: str = Field(description="The prompt a routine added from it gets")
    schedule: Schedule | None
    event: EventTrigger | None


def preset_out(preset: Preset, locale: str) -> PresetOut:
    text = texts(locale)[preset.id]
    return PresetOut(
        id=preset.id,
        title=text["title"],
        prompt=text["prompt"],
        schedule=preset.schedule,
        event=preset.event,
    )
