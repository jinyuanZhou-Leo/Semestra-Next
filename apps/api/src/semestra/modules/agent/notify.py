"""Sem sends the user a notification (M12 通知 · M18): in a routine's run, where nobody is
watching, it is how what the run found reaches the user; in a conversation the user may ask for
one ("tell me when you're done").

It goes through M18 like every other notification: the user's settings (a routine's under
"Routines", Sem's own under "Notifications from Sem"), quiet hours (held until they end) and their
devices. Sem writes only the text: the title is the routine's name, or "Sem", so what a run reads
(announcements, feedback, files) cannot pass for another sender, and clicking it opens the
conversation it came from. One routine's notifications replace each other on the device, as its
failure notice does (`subscribers.on_routine_finished`): the latest says how its last run went."""

from typing import Literal

from pydantic import BaseModel, Field

from semestra.core.capability import capability
from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.agent import current
from semestra.modules.agent.models import AgentRoutine, AgentSession
from semestra.modules.agent.routines import states
from semestra.modules.notifications import service as notifications
from semestra.modules.notifications import texts
from semestra.modules.notifications.service import Message

BODY_CHARS = 200


class NotifyInput(BaseModel):
    text: str = Field(
        min_length=1,
        max_length=BODY_CHARS,
        description="One or two plain sentences in the user's language: what they need to know "
        "or do. The title is set for you (the routine's name, or Sem)",
    )


class Notified(BaseModel):
    title: str = Field(description="The notification's title")
    status: notifications.Outlook = Field(
        description="sending: sent to the user's devices (a device where Semestra is open in "
        "front does not show it); held: in the user's quiet hours, sent when they end; off: the "
        "user turned these notifications off in the settings; no_device: no device of the "
        "user's has notifications on"
    )


@capability(
    name="agent.notification.send",
    summary="Send the user a notification on their devices.",
    description="""Shown as a system notification on the user's computer and phone when they are
not looking at Semestra; clicking it opens this conversation. In a routine's run, follow what the
routine's message says about notifying. Plain text, no Markdown or links. Runs without a
confirmation card and in every routine. Returns whether it was sent; tell the user if it was not,
when it matters.""",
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
    run = states.running_in(ctx, session_id)
    routine = ctx.db.get(AgentRoutine, run.routine_id) if run is not None else None
    kind: Kind = "routine_message" if routine is not None else "sem_message"
    where = f"/p/{session.program_id}/assistant/{session_id}" if session.program_id else "/"
    message = Message(
        kind=kind,
        params={
            "title": routine.title if routine else "",
            "body": texts.plain(inp.text, BODY_CHARS),
        },
        url=where,
        tag=f"routine:{routine.id}" if routine else f"sem:{session_id}",
        held=True,
    )
    status = notifications.outlook(ctx, message)
    if status in ("sending", "held"):
        notifications.notify_after_commit(ctx, message, user_id=ctx.user_id)
    locale = ctx.user.locale if ctx.user and ctx.user.locale else ctx.locale
    title, _ = texts.render(kind, locale, **message.params)
    return Notified(title=title, status=status)
