"""What the routines' capabilities take and give (M12 自动任务)."""

from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator

from semestra.modules.agent.routines.presets import PresetId, PresetOut
from semestra.modules.agent.routines.rules import EventTrigger, Permission, Schedule
from semestra.modules.agent.routines.states import RunStatus
from semestra.modules.agent.schemas import MessageReference

TITLE_MAX = 80
PROMPT_MAX = 4000

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)]
# An update may leave the name empty: it is then made from the prompt as on creation.
NewTitle = Annotated[str, StringConstraints(strip_whitespace=True, max_length=TITLE_MAX)]
Prompt = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PROMPT_MAX)
]


def title_from(prompt: str, references: Sequence[MessageReference] = ()) -> str:
    """A routine made without a name takes the start of its prompt: the first line, as long as a
    name can be. Skills picked at its start (`/<label>`) are left out and things picked with `@`
    keep only their name, so a prompt that starts with a skill is named after what it asks."""
    text = prompt.strip()
    skills = sorted((f"/{r.label}" for r in references if r.kind == "skill"), key=len, reverse=True)
    first_skill = ""
    while lead := next((s for s in skills if text.startswith(s)), None):
        first_skill = first_skill or lead[1:]
        text = text[len(lead) :].lstrip()
    for label in sorted({r.label for r in references if r.kind != "skill"}, key=len, reverse=True):
        text = text.replace(f"@{label}", label)
    line = next((ln.strip() for ln in text.splitlines() if ln.strip()), first_skill)
    return line if len(line) <= TITLE_MAX else line[: TITLE_MAX - 1].rstrip() + "…"


def named(title: str | None, prompt: str, references: Sequence[MessageReference | dict]) -> str:
    """The name a routine gets: the given one, or the start of its prompt when there is none (on
    creation and when an update leaves it empty). `references` may be stored ones."""
    return title or title_from(prompt, [MessageReference.model_validate(r) for r in references])


_PERMISSION_HELP = (
    "What its runs may do on their own: `read` only reads; `draft` also prepares imports the "
    "user reviews; `write` also changes data, never deletes; `all` may also delete. A run never "
    "asks: what this does not allow is not run, and the run lists it."
)

_PROMPT_HELP = (
    "What Sem should do each time, written so it stands on its own: it runs later in a new "
    "conversation without this one, so name courses and things instead of saying 'that course'."
)


class TriggerItem(BaseModel):
    """Something that happened, for an event's run."""

    event: str = Field(description="The routine's event kind (`EventTrigger.kind`)")
    course_id: str | None
    course: str | None = Field(description="The course's short name when it happened")
    ref: str = Field(
        description="What it is: an LMS ref (`announcement:…`, `assignment:…`), a course file's "
        "item id, or a to-do's id"
    )
    title: str
    url: str = Field(description="Where it opens in the app")
    at: datetime


class RoutineRunOut(BaseModel):
    id: str
    routine_id: str
    scheduled_for: datetime
    manual: bool
    status: RunStatus = Field(
        description="`queued`: an event's run gathering what else happens before it starts; "
        "`quiet`: Sem found nothing to tell"
    )
    trigger: list[TriggerItem] | None = Field(description="What an event's run is about")
    reason: str | None = Field(description="Error code of a failed or skipped run")
    skipped: list[str] = Field(
        description="Capabilities the run wanted but the routine's permission does not allow"
    )
    session_id: str | None
    unread: bool
    summary: str = Field(description="The start of Sem's answer")


class RoutineOut(BaseModel):
    id: str
    program_id: str
    title: str
    prompt: str
    references: list[MessageReference]
    schedule: Schedule | None = Field(description="When it runs; null for an event's routine")
    event: EventTrigger | None = Field(description="What it runs on; null for a scheduled one")
    preset: PresetId | None = Field(description="The preset it was added from")
    permission: Permission = Field(description=_PERMISSION_HELP)
    enabled: bool
    next_run_at: datetime | None
    last_run: RoutineRunOut | None
    unread: int = Field(description="Runs whose conversation the user has not opened")
    conversations: int = Field(
        description="Its runs' conversations not archived yet: what deleting it moves to Archived"
    )
    created_at: datetime
    updated_at: datetime


class RoutineList(BaseModel):
    items: list[RoutineOut]
    enabled_count: int = Field(
        description="Routines that are on across all the user's Programs, whatever `program_id` "
        "filters `items` to"
    )
    enabled_limit: int = Field(
        description="At most this many routines can be on across all Programs"
    )
    enabled_elsewhere: int = Field(
        description="Of `enabled_count`, those in Programs other than `program_id` (0 without it)"
    )


class RoutineRunList(BaseModel):
    items: list[RoutineRunOut]


class RoutineCreateInput(BaseModel):
    program_id: str = Field(min_length=1, max_length=64, description="Program it runs in")
    title: Title | None = Field(
        default=None,
        description="A short name, e.g. 'Weekday morning plan'; the start of the prompt when left "
        "out",
    )
    prompt: Prompt = Field(description=_PROMPT_HELP)
    references: list[MessageReference] = Field(
        default_factory=list,
        max_length=20,
        description="Skills, courses, terms and files picked in the input box (UI only)",
    )
    schedule: Schedule | None = Field(
        default=None, description="When it runs, in the Program's time zone (or `event`)"
    )
    event: EventTrigger | None = Field(
        default=None, description="Or what it runs on: something that happens"
    )
    preset: PresetId | None = Field(
        default=None, description="The preset it is added from (agent.preset.list)"
    )
    permission: Permission = Field(default="draft", description=_PERMISSION_HELP)
    enabled: bool | None = Field(
        default=None,
        description="Whether it runs. Leave it out to have it on while fewer than the most "
        "routines are on, and off once that many are; `true` at the limit is refused",
    )

    @model_validator(mode="after")
    def _one_trigger(self) -> RoutineCreateInput:
        if (self.schedule is None) == (self.event is None):
            raise ValueError("give either schedule or event")
        return self


class RoutineUpdateInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    title: NewTitle | None = Field(
        default=None,
        description="New name; empty names it from the start of the prompt, as when created "
        "without one. Leave it out to keep the name",
    )
    prompt: Prompt | None = Field(default=None, description=_PROMPT_HELP)
    references: list[MessageReference] | None = Field(
        default=None, max_length=20, description="Replaces the references (UI only)"
    )
    schedule: Schedule | None = Field(
        default=None, description="New schedule (an event's routine becomes a scheduled one)"
    )
    event: EventTrigger | None = Field(
        default=None, description="New event (a scheduled routine becomes an event's one)"
    )
    permission: Permission | None = Field(default=None, description=_PERMISSION_HELP)
    enabled: bool | None = Field(default=None, description="Turn it on or off")

    @model_validator(mode="after")
    def _one_trigger(self) -> RoutineUpdateInput:
        if self.schedule is not None and self.event is not None:
            raise ValueError("give schedule or event, not both")
        return self


class RoutineRef(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")


class RoutineListInput(BaseModel):
    program_id: str | None = Field(
        default=None, max_length=64, description="Only this Program's routines"
    )


class RoutineRunListInput(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Routine id")
    limit: int = Field(default=50, ge=1, le=100, description="How many, newest first")


class RunRef(BaseModel):
    id: str = Field(min_length=1, max_length=64, description="Run id")


class QuietInput(BaseModel):
    pass


class Quiet(BaseModel):
    quiet: bool


class PresetList(BaseModel):
    items: list[PresetOut]


class PresetListInput(BaseModel):
    locale: Literal["en", "zh-CN"] | None = Field(
        default=None, description="The language to write them in; the user's own by default"
    )


class Deleted(BaseModel):
    deleted: bool


class RunStarted(BaseModel):
    run_id: str
