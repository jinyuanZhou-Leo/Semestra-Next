"""The server-sent events of a turn (M12 §4), one model each: what the chat reads off the stream.

Every event a turn sends is one of these. They are published in the OpenAPI schema as
`AgentStreamEvent` (a union on `event`), so the front end reads the generated type instead of
keeping a copy of its own. `sse` is the one place an event becomes the stream's text."""

import json
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel

from semestra.core.openapi_models import publish_schema
from semestra.modules.agent.schemas import AgentCallOut

PauseReason = Literal["loop"]
"""Why a turn paused: the same call over and over."""


def _all_required(schema: dict[str, Any]) -> None:
    """Fields with a default have one only so it need not be written out: every event is sent
    with all of them, so the schema calls each one required."""
    schema["required"] = list(schema["properties"])


class _Data(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=_all_required)


class TurnStartData(_Data):
    """First of every turn: the last row stored before it (what following from the start
    rebuilds)."""

    after: str | None


class TurnMessageStartData(_Data):
    message_id: str


class TurnDeltaData(_Data):
    message_id: str
    text: str


class TurnMessageEndData(_Data):
    """`stopped` when the user stopped the answer while it streamed; the token counts are the
    model's, for a response it finished."""

    message_id: str
    stopped: bool = False
    input_tokens: int | None = None
    output_tokens: int | None = None


class TurnTitleData(_Data):
    title: str


class TurnCompactionData(_Data):
    """Older turns being made smaller (M12 §3.4): `done` up to row `until`, `skipped` when there
    was nothing to make smaller."""

    status: Literal["running", "done", "skipped"]
    until: str | None = None


class TurnPausedData(_Data):
    """The turn stopped at a limit (M12 §3.2); `:continue` picks it up again."""

    message_id: str
    reason: PauseReason


class TurnStoppedData(_Data):
    """The answer was stopped by the user."""

    message_id: str
    by: Literal["stop"]


class TurnFailedData(_Data):
    """The answer was ended by an error, stored on it."""

    message_id: str
    by: Literal["error"]
    code: str
    params: dict[str, Any]


class TurnErrorData(_Data):
    code: str
    params: dict[str, Any]


class _Event(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_extra=_all_required)


class TurnStart(_Event):
    event: Literal["start"] = "start"
    data: TurnStartData


class TurnMessageStart(_Event):
    event: Literal["message_start"] = "message_start"
    data: TurnMessageStartData


class TurnTextDelta(_Event):
    event: Literal["text_delta"] = "text_delta"
    data: TurnDeltaData


class TurnReasoningDelta(_Event):
    event: Literal["reasoning_delta"] = "reasoning_delta"
    data: TurnDeltaData


class TurnMessageEnd(_Event):
    event: Literal["message_end"] = "message_end"
    data: TurnMessageEndData


class TurnCall(_Event):
    """A tool call was made or changed (ran, became a card, was decided): its whole record."""

    event: Literal["call"] = "call"
    data: AgentCallOut


class TurnTitle(_Event):
    event: Literal["title"] = "title"
    data: TurnTitleData


class TurnCompaction(_Event):
    event: Literal["compaction"] = "compaction"
    data: TurnCompactionData


class TurnPaused(_Event):
    event: Literal["paused"] = "paused"
    data: TurnPausedData


class TurnInterrupted(_Event):
    """The answer was cut short: stopped by the user, or ended by an error."""

    event: Literal["interrupted"] = "interrupted"
    data: Annotated[TurnStoppedData | TurnFailedData, Field(discriminator="by")]


class TurnError(_Event):
    event: Literal["error"] = "error"
    data: TurnErrorData


StreamEvent = Annotated[
    TurnStart
    | TurnMessageStart
    | TurnTextDelta
    | TurnReasoningDelta
    | TurnMessageEnd
    | TurnCall
    | TurnTitle
    | TurnCompaction
    | TurnPaused
    | TurnInterrupted
    | TurnError,
    Field(discriminator="event"),
]


class AgentStreamEvent(RootModel[StreamEvent]):
    """Any one event of a turn's stream."""


publish_schema("AgentStreamEvent", AgentStreamEvent)


def sse(item: StreamEvent) -> dict[str, str]:
    """The event as the stream sends it: its name, and its data as JSON."""
    return {
        "event": item.event,
        "data": json.dumps(item.data.model_dump(mode="json"), ensure_ascii=False, default=str),
    }
