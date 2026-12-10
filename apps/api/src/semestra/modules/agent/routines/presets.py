"""Presets of routines (M12 自动任务 · 预设): ready-made ones the user adds from the routines
page or by asking Sem. Adding one copies its name and prompt, in the user's language, into a
routine of their own that they can change; a preset that changes later never changes it.

The texts are in `preset_texts/<locale>.json` (both locales have the same keys, tested): they
become the user's own routine, like a notification's text (M18) they are rendered here. A preset
that reads the learning platform picks its skill (`/Use the LMS`), as the user would with `/`: the
run then has the skill's tools and workflow loaded, such as finding what an announcement changes,
rather than leaving the model to look for them."""

import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from semestra.core.context import DEFAULT_LOCALE, SUPPORTED_LOCALES
from semestra.modules.agent import skills
from semestra.modules.agent.routines.rules import EventTrigger, Permission, Schedule
from semestra.modules.agent.schemas import MessageReference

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
    # The skill its prompt starts with.
    skill: str | None = None
    # What its runs may do (`rules.Permission`): only what the prompt needs.
    permission: Permission = "read"


LMS_SKILL = "use-lms"
# Added on its own when a Program is bound to a learning platform (`offers.on_program_bound`).
ANNOUNCEMENT_PRESET: PresetId = "announcement_changes"

PRESETS: tuple[Preset, ...] = (
    Preset(
        ANNOUNCEMENT_PRESET,
        event=EventTrigger(kind="announcement"),
        skill=LMS_SKILL,
        permission="draft",  # it prepares an import the user reviews
    ),
    Preset(
        "daily_plan",
        schedule=Schedule(kind="weekly", time="08:00", weekdays=["mo", "tu", "we", "th", "fr"]),
    ),
    Preset("weekly_review", schedule=Schedule(kind="weekly", time="20:00", weekdays=["su"])),
    Preset("grade_insight", event=EventTrigger(kind="grade"), skill=LMS_SKILL),
    Preset(
        "assignment_brief",
        event=EventTrigger(kind="assignment"),
        skill=LMS_SKILL,
        permission="draft",  # it prepares the missing ones as an import to review
    ),
    Preset("due_check", event=EventTrigger(kind="due_soon", lead="1d"), skill=LMS_SKILL),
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
    description: str = Field(description="What it does, in a sentence (for the user)")
    prompt: str = Field(description="The prompt a routine added from it gets")
    references: list[MessageReference] = Field(
        description="The skill its prompt starts with (`/<label>`), as a routine's `references`"
    )
    schedule: Schedule | None
    event: EventTrigger | None
    permission: Permission = Field(description="What a routine added from it may do")


def shown_title(preset: str | None, title: str, locale: str) -> str:
    """A routine's name as shown: one still named as its preset was (in any language) follows
    the interface language; a name the user changed is theirs and shown as written."""
    if preset is None or preset not in BY_ID:
        return title
    if title not in {texts(loc)[preset]["title"] for loc in SUPPORTED_LOCALES}:
        return title
    return texts(locale)[preset]["title"]


def _skill_title(name: str, locale: str) -> str:
    skill = next(s for s in skills.all_skills() if s.name == name)
    return skill.title.get(locale) or skill.title.get(DEFAULT_LOCALE) or name


def preset_out(preset: Preset, locale: str) -> PresetOut:
    if locale not in SUPPORTED_LOCALES:
        locale = DEFAULT_LOCALE
    text = texts(locale)[preset.id]
    prompt, references = text["prompt"], []
    if preset.skill is not None:
        label = _skill_title(preset.skill, locale)
        prompt = f"/{label} {prompt}"
        references = [MessageReference(kind="skill", id=preset.skill, label=label)]
    return PresetOut(
        id=preset.id,
        title=text["title"],
        description=text["description"],
        prompt=prompt,
        references=references,
        schedule=preset.schedule,
        event=preset.event,
        permission=preset.permission,
    )
