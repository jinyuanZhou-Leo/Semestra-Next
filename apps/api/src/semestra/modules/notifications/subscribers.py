"""What other modules' events mean for notifications (M18 §4, §6). Those modules do not know
about notifications: everything a push says is decided here."""

from semestra.core.context import Ctx, SyncCtx
from semestra.core.events import Event, events
from semestra.modules.notifications import reminders, service, texts
from semestra.modules.notifications.service import Message

JOB_FINISHED = "core.job.finished"

_MODELS = "/?settings=account/ai-models#local-models"

# Background jobs worth a notification: kind → (on success, on failure, page to open).
_JOBS: dict[str, tuple[str | None, str | None, str]] = {
    "portability.export": ("export_ready", "export_failed", "/?settings=account/data"),
    "portability.import": ("restore_done", "restore_failed", "/?settings=account/data"),
    "ai.local_ocr.download": ("model_ready", "model_failed", _MODELS),
    "ai.local_embedding.download": ("model_ready", "model_failed", _MODELS),
}


@events.subscribe("calendar.changed")
async def on_calendar_changed(ctx: Ctx, event: Event) -> None:
    program_id = event.data.get("program_id")
    if ctx.user is not None and isinstance(program_id, str) and await ctx.run(service.has_devices):
        await reminders.plan(ctx, [program_id])


@events.subscribe("settings.values.updated")
async def on_settings_updated(ctx: Ctx, event: Event) -> None:
    if ctx.user is not None and event.data.get("namespace") == "notifications":
        await reminders.plan(ctx)


@events.subscribe(JOB_FINISHED)
def on_job_finished(ctx: SyncCtx, event: Event) -> None:
    rule = _JOBS.get(str(event.data.get("kind")))
    if rule is None or event.user_id is None:
        return
    success, failure, url = rule
    status = event.data.get("status")
    kind = success if status == "succeeded" else failure if status == "failed" else None
    if kind is not None:
        message = Message(kind=kind, url=url, tag=f"job:{event.data.get('job_id')}")
        service.notify_after_commit(ctx, message, user_id=event.user_id)


# An import read in the background (a syllabus, a screenshot, pasted text), once it has been read
# or could not be; the notification opens it where it stands. One read at once (an ICS file, the
# assistant's own) is in front of the user already, and one the app starts itself (the changes an
# announcement makes, M09 §4.7) is shown by the LMS sync's status line, not pushed.
_IMPORTS = {"ready": "import_ready", "failed": "import_failed"}


@events.subscribe("imports.session.ready")
@events.subscribe("imports.session.failed")
def on_import_read(ctx: SyncCtx, event: Event) -> None:
    kind = _IMPORTS.get(str(event.data.get("status")))
    if event.user_id is None or kind is None or not event.data.get("background"):
        return
    session_id, program_id = event.data.get("session_id"), event.data.get("program_id")
    message = Message(
        kind=kind,
        url=f"/p/{program_id}?import={session_id}" if program_id else "/",
        tag=f"import:{session_id}",
    )
    service.notify_after_commit(ctx, message, user_id=event.user_id)


@events.subscribe("agent.proposals.created")
def on_proposals(ctx: SyncCtx, event: Event) -> None:
    if event.user_id is None:
        return
    session_id, program_id = event.data.get("session_id"), event.data.get("program_id")
    message = Message(
        kind="approval",
        url=f"/p/{program_id}/assistant/{session_id}" if program_id else "/",
        tag=f"approval:{session_id}",
    )
    service.notify_after_commit(ctx, message, user_id=event.user_id)


@events.subscribe("agent.routine.finished")
def on_routine_finished(ctx: SyncCtx, event: Event) -> None:
    """A routine ran on its own and did not finish, or skipped what its permission does not
    allow: told, held through quiet hours like other news. What a run found is Sem's to tell
    (`agent.notification.send`). "Run now" is watched by the user."""
    status = event.data.get("status")
    if event.user_id is None or event.data.get("manual") or status not in ("done", "failed"):
        return
    if status == "done" and not event.data.get("skipped"):
        return
    session_id, program_id = event.data.get("session_id"), event.data.get("program_id")
    routine_id = event.data.get("routine_id")
    kind = "routine_blocked" if status == "done" else "routine_failed"
    url = f"/p/{program_id}/assistant/{session_id}"
    if session_id is None:
        # It failed before its conversation was opened: the reason is in the routine's runs.
        kind, url = "routine_not_started", f"/p/{program_id}/assistant/routines/{routine_id}"
    elif status == "failed" and event.data.get("reason") == "ai.usage_limit_reached":
        kind = "routine_usage_limit"  # said as everywhere (M06 §7.1)
    message = Message(
        kind=kind,
        params={"title": event.data.get("title", "")},
        url=url,
        tag=f"routine:{routine_id}",
        held=True,
    )
    service.notify_after_commit(ctx, message, user_id=event.user_id)


@events.subscribe("auth.session.created")
def on_sign_in(ctx: SyncCtx, event: Event) -> None:
    """Told on the account's other devices; shown even when a Semestra tab is in front there."""
    if event.user_id is None:
        return
    locale = ctx.user.locale if ctx.user and ctx.user.locale else ctx.locale
    device = texts.device_label(event.data.get("user_agent")) or texts.word(
        locale, "unknown_device"
    )
    message = Message(
        kind="sign_in",
        params={"device": device},
        url="/?settings=account/account#sessions",
        hidden_only=False,
        tag=f"sign_in:{event.data.get('session_id')}",
    )
    service.notify_after_commit(
        ctx, message, user_id=event.user_id, exclude_session=event.data.get("session_id")
    )
