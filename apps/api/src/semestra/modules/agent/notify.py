"""Sem sends the user a notification (M12 通知 · M18): in a routine's run, where nobody is
watching, it is how what the run found reaches the user, and Sem decides whether it is worth it;
in a conversation the user may ask for one ("tell me when you're done").

It goes through M18 like every other notification: the user's settings (Sem's under "Sem", a
routine's under "Routines"), quiet hours (held until they end) and their devices. Clicking it
opens the conversation it came from; Sem cannot point it anywhere else."""

from typing import Literal

from pydantic import BaseModel, Field

from semestra.core.capability import capability
from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.agent import current
from semestra.modules.agent.models import AgentSession
from semestra.modules.agent.routines import states
from semestra.modules.notifications import service as notifications
from semestra.modules.notifications import texts
from semestra.modules.notifications.service import Message

TITLE_CHARS = 60
BODY_CHARS = 200


class NotifyInput(BaseModel):
    title: str = Field(
        min_length=1,
        max_length=TITLE_CHARS,
        description="A few words saying what it is about, in the user's language",
    )
    body: str = Field(
        min_length=1,
        max_length=BODY_CHARS,
        description="One or two plain sentences: what the user needs to know or do",
    )


class Notified(BaseModel):
    title: str = Field(description="The notification's title, as sent")
    status: notifications.Outlook = Field(
        description="sending: on its way to the user's devices; held: in the user's quiet hours, "
        "sent when they end; off: the user turned these notifications off in the settings; "
        "no_device: no device of the user's has notifications on"
    )


@capability(
    name="agent.notification.send",
    summary="Send the user a notification on their devices.",
    description="""Shown as a system notification on the user's computer and phone when they are
not looking at Semestra; clicking it opens this conversation. In a routine's run, it is the only
way the user hears of what the run found: send one when the result needs their attention soon,
and follow what the routine's prompt says about when to notify. Not for things that can wait
until the user next opens Semestra. At most one per run or answer, written as a finished message
(no Markdown, no links). Runs without a confirmation card and in every routine. Returns whether it
was sent; tell the user if it was not, when it matters.""",
    effect="write",
    changes_data=False,
    expose=("agent",),
    tags=("agent",),
    agent_core=True,
)
async def notification_send(ctx: Ctx, inp: NotifyInput) -> Notified:
    session_id = current.conversation.get()
    if session_id is None:
        raise AppError("common.not_found", 404)
    return await ctx.run(_send, session_id, inp)


Kind = Literal["routine_message", "sem_message"]


def _send(ctx: SyncCtx, session_id: str, inp: NotifyInput) -> Notified:
    session = ctx.db.get(AgentSession, session_id)
    if session is None or session.user_id != ctx.user_id:
        raise AppError("common.not_found", 404)
    kind: Kind = "routine_message" if states.running_in(ctx, session_id) else "sem_message"
    where = f"/p/{session.program_id}/assistant/{session_id}" if session.program_id else "/"
    message = Message(
        kind=kind,
        params={
            "title": texts.plain(inp.title, TITLE_CHARS),
            "body": texts.plain(inp.body, BODY_CHARS),
        },
        url=where,
        # A later one from the same conversation replaces it on the device.
        tag=f"sem:{session_id}",
        held=True,
    )
    status = notifications.outlook(ctx, message)
    if status in ("sending", "held"):
        notifications.notify_after_commit(ctx, message, user_id=ctx.user_id)
    return Notified(title=message.params["title"], status=status)
