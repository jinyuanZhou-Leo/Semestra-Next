"""Devices and delivery (M18 §3, §5).

Every notification goes through `send`: it checks the account's settings and quiet hours,
renders the text in the user's language and pushes it to each device whose sign-in session is
still valid. Nothing is sent for a user without devices."""

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from typing import Any, Literal

import structlog
from pydantic import BaseModel
from sqlalchemy import Select, delete, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from starlette.datastructures import State

from semestra.core.context import AnyCtx, Ctx, SyncCtx, system_ctx
from semestra.core.errors import AppError
from semestra.core.events import spawn
from semestra.core.jobs import JobCtx, enqueue, job_handler
from semestra.modules.academics.zone import home_zone
from semestra.modules.auth.models import AuthSession
from semestra.modules.notifications import texts, webpush
from semestra.modules.notifications.models import NotificationsDevice
from semestra.modules.notifications.schemas import DeviceIn, DeviceRef
from semestra.modules.notifications.settings import NotificationsSettings
from semestra.modules.settings import service as settings_service

log = structlog.get_logger()

# Which setting turns a kind of notification off (reminders are planned per setting instead).
CATEGORY: dict[str, str] = {
    "import_ready": "jobs",
    "import_failed": "jobs",
    "export_ready": "jobs",
    "export_failed": "jobs",
    "restore_done": "jobs",
    "restore_failed": "jobs",
    "model_ready": "jobs",
    "model_failed": "jobs",
    "lms_grades_one": "lms",
    "lms_grades_other": "lms",
    "lms_feedback_one": "lms",
    "lms_feedback_other": "lms",
    "lms_changes_one": "lms",
    "lms_changes_other": "lms",
    "lms_announcements_one": "lms",
    "lms_announcements_other": "lms",
    "lms_materials_one": "lms",
    "lms_materials_other": "lms",
    "approval": "assistant",
    "sem_message": "sem_messages",
    "routine_message": "routines",
    "routine_blocked": "routines",
    "routine_failed": "routines",
    "routine_usage_limit": "routines",
    "routine_not_started": "routines",
    "sign_in": "sign_in",
}


# The live message a desktop app's window shows as a system notification.
APP_MESSAGE = "notifications.message"


def settings_of(ctx: SyncCtx) -> NotificationsSettings:
    resolved = settings_service.get_values(ctx, "notifications", "account", None)
    return NotificationsSettings.model_validate(resolved.values)


# --- devices --------------------------------------------------------------------------------


def _session_id(ctx: AnyCtx) -> str:
    session_id = ctx.auth.session_id if ctx.auth else None
    if session_id is None:  # an API token has no session to tie the device to
        raise AppError("notifications.session_required", 403)
    return session_id


def live(ctx: AnyCtx) -> Select[NotificationsDevice]:
    """Devices whose sign-in session is still valid: the only ones that get anything."""
    return (
        select(NotificationsDevice)
        .join(AuthSession, AuthSession.id == NotificationsDevice.session_id)
        .where(AuthSession.revoked_at.is_(None), AuthSession.expires_at > ctx.now)
    )


def has_devices(ctx: SyncCtx) -> bool:
    query = live(ctx).where(NotificationsDevice.user_id == ctx.user_id).limit(1)
    return ctx.db.scalar(query) is not None


def users_with_devices(ctx: SyncCtx, user_ids: list[str]) -> set[str]:
    """Of these users, the ones with a live device: they hear of things while away."""
    if not user_ids:
        return set()
    query = (
        live(ctx)
        .with_only_columns(NotificationsDevice.user_id)
        .where(NotificationsDevice.user_id.in_(user_ids))
        .distinct()
    )
    return set(ctx.db.scalars(query).all())


def _check_subscription(inp: DeviceIn) -> None:
    if not webpush.is_push_endpoint(inp.endpoint):
        raise AppError("notifications.unsupported_push_service", 422)
    try:
        webpush.encrypt(webpush.Subscription(inp.endpoint, inp.p256dh, inp.auth), b"check")
    except Exception:
        raise AppError("notifications.invalid_subscription", 422) from None


def replace_subscription(ctx: SyncCtx, row: NotificationsDevice, inp: DeviceIn) -> None:
    """The browser's push service replaced the device's subscription: the row (its account and
    sign-in session) moves to the new one; a row the new endpoint already has gives way."""
    _check_subscription(inp)
    if inp.endpoint != row.endpoint:
        ctx.db.execute(
            delete(NotificationsDevice).where(NotificationsDevice.endpoint == inp.endpoint)
        )
    row.endpoint, row.p256dh, row.auth = inp.endpoint, inp.p256dh, inp.auth
    row.last_seen_at = ctx.now


def register_device(ctx: SyncCtx, inp: DeviceIn) -> bool:
    """Adds or refreshes this browser's subscription. True when it is the account's first."""
    _check_subscription(inp)
    first = not has_devices(ctx)
    values = {
        "user_id": ctx.user_id,
        "session_id": _session_id(ctx),
        "kind": "push",
        "endpoint": inp.endpoint,
        "p256dh": inp.p256dh,
        "auth": inp.auth,
        "last_seen_at": ctx.now,
    }
    # The same browser profile signed in as someone else takes the subscription over.
    ctx.db.execute(
        sqlite_insert(NotificationsDevice)
        .values(**values, created_at=ctx.now)
        .on_conflict_do_update(index_elements=["endpoint"], set_=values)
    )
    return first


def unregister_device(ctx: SyncCtx, inp: DeviceRef) -> None:
    ctx.db.execute(
        delete(NotificationsDevice).where(
            NotificationsDevice.user_id == ctx.user_id,
            NotificationsDevice.endpoint == inp.endpoint,
        )
    )


def _app_endpoint(ctx: AnyCtx) -> str:
    if ctx.auth is None or ctx.auth.kind != "app":
        raise AppError("notifications.app_only", 403)
    return f"app:{ctx.auth.session_id}"


def app_device_on(ctx: SyncCtx) -> bool:
    """Whether the desktop app this request comes from gets notifications."""
    if ctx.auth is None or ctx.auth.kind != "app":
        return False
    query = select(NotificationsDevice.id).where(NotificationsDevice.endpoint == _app_endpoint(ctx))
    return ctx.db.scalar(query) is not None


def set_app_device(ctx: SyncCtx, on: bool) -> bool:
    """Turns the desktop app's notifications on or off. True when it became the account's first
    device."""
    endpoint = _app_endpoint(ctx)
    if not on:
        ctx.db.execute(delete(NotificationsDevice).where(NotificationsDevice.endpoint == endpoint))
        return False
    first = not has_devices(ctx)
    ctx.db.execute(
        sqlite_insert(NotificationsDevice)
        .values(
            user_id=ctx.user_id,
            session_id=_session_id(ctx),
            kind="app",
            endpoint=endpoint,
            created_at=ctx.now,
            last_seen_at=ctx.now,
        )
        .on_conflict_do_nothing(index_elements=["endpoint"])
    )
    return first


def _live_devices(
    ctx: SyncCtx, user_id: str, exclude_session: str | None
) -> list[NotificationsDevice]:
    query = live(ctx).where(NotificationsDevice.user_id == user_id)
    if exclude_session is not None:
        query = query.where(NotificationsDevice.session_id != exclude_session)
    return list(ctx.db.scalars(query).all())


# --- delivery -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Message:
    kind: str
    params: dict[str, Any] = field(default_factory=lambda: {})
    url: str = "/"
    # Shown only when no Semestra tab is in front (the app already shows it there).
    hidden_only: bool = True
    # A later message with the same tag replaces the earlier one on the device.
    tag: str | None = None
    urgency: Literal["normal", "high"] = "normal"
    # News that stays news (a grade, an announcement): held through quiet hours and sent when
    # they end, instead of dropped.
    held: bool = False


def in_quiet_hours(cfg: NotificationsSettings, local: datetime) -> bool:
    if not cfg.quiet_hours:
        return False
    start, end = time.fromisoformat(cfg.quiet_start), time.fromisoformat(cfg.quiet_end)
    now = local.time().replace(second=0, microsecond=0, tzinfo=None)
    if start == end:
        return False
    return start <= now < end if start < end else (now >= start or now < end)


def quiet_until(cfg: NotificationsSettings, local: datetime) -> datetime | None:
    """When the quiet hours `local` falls in end; None outside them."""
    if not in_quiet_hours(cfg, local):
        return None
    end = datetime.combine(local.date(), time.fromisoformat(cfg.quiet_end), tzinfo=local.tzinfo)
    return end if end > local else end + timedelta(days=1)


def _wanted(cfg: NotificationsSettings, message: Message) -> bool:
    setting = CATEGORY.get(message.kind)
    return setting is None or getattr(cfg, setting) not in (False, "off")


Decision = Literal["sending", "held", "off"]


def _decide(ctx: SyncCtx, message: Message, cfg: NotificationsSettings) -> Decision:
    """The one rule for a message now: pushed, held until the quiet hours end (news that stays
    news), or not sent (its kind is turned off, or quiet hours drop it)."""
    if not _wanted(cfg, message):
        return "off"
    if in_quiet_hours(cfg, ctx.now.astimezone(home_zone(ctx))):
        return "held" if message.held else "off"
    return "sending"


def allowed(ctx: SyncCtx, message: Message, cfg: NotificationsSettings | None = None) -> bool:
    return _decide(ctx, message, cfg or settings_of(ctx)) == "sending"


async def deliver(ctx: Ctx, message: Message, *, exclude_session: str | None = None) -> int:
    """Sends to every live device of the ctx user now; returns how many accepted it. Devices the
    push service no longer knows are deleted (the caller commits). The desktop app's window
    listens on the live connection (`core/realtime.py`), so its message goes there."""
    devices = await ctx.run(_live_devices, ctx.user_id, exclude_session)
    if not devices:
        return 0
    locale = ctx.user.locale if ctx.user and ctx.user.locale else ctx.locale
    title, body = texts.render(message.kind, locale, **message.params)
    payload = {
        "title": title,
        "body": body,
        "url": message.url,
        "tag": message.tag or message.kind,
        "hidden_only": message.hidden_only,
    }

    async def send(d: NotificationsDevice) -> str:
        if d.p256dh is None or d.auth is None:
            ctx.state.realtime.send(ctx.user_id, {"type": APP_MESSAGE, "data": payload})
            return "sent"
        return await webpush.send(
            ctx.settings,
            webpush.Subscription(d.endpoint, d.p256dh, d.auth),
            payload,
            now=ctx.now,
            urgency=message.urgency,
        )

    outcomes = await asyncio.gather(*(send(d) for d in devices))
    gone = [d.id for d, outcome in zip(devices, outcomes, strict=True) if outcome == "gone"]
    if gone:
        await ctx.run(_forget, gone)
    return sum(outcome == "sent" for outcome in outcomes)


def _forget(ctx: SyncCtx, ids: list[str]) -> None:
    ctx.db.execute(delete(NotificationsDevice).where(NotificationsDevice.id.in_(ids)))


Outlook = Literal["sending", "held", "off", "no_device"]


def outlook(ctx: SyncCtx, message: Message) -> Outlook:
    """What `notify_after_commit` will do with a message sent now (`_decide`), or `no_device`
    when no device of the user's has notifications on. A `hidden_only` message that is sent is
    still not shown on a device where Semestra is open in front."""
    decision = _decide(ctx, message, settings_of(ctx))
    if decision != "off" and not has_devices(ctx):
        return "no_device"
    return decision


def _route(ctx: SyncCtx, message: Message, exclude_session: str | None) -> bool:
    """Holds a message that is news through quiet hours, else says whether to push it now."""
    cfg = settings_of(ctx)
    decision = _decide(ctx, message, cfg)
    if decision == "held":
        until = quiet_until(cfg, ctx.now.astimezone(home_zone(ctx)))
        assert until is not None  # held only in quiet hours
        later = Later(message=_dump(message), exclude_session=exclude_session)
        enqueue(ctx, LATER, later, run_after=until)
    return decision == "sending"


def notify_after_commit(
    ctx: AnyCtx, message: Message, *, user_id: str, exclude_session: str | None = None
) -> None:
    """Sends once the caller's transaction has committed, in its own transaction and in the
    background: an event subscriber never holds the database while push services answer, and
    the events after it (and their SSE messages) do not wait for them either."""
    state: State = ctx.state

    async def send() -> None:
        try:
            async with system_ctx(state, user_id) as own:
                if own.user is None:
                    return
                if await own.run(_route, message, exclude_session):
                    await deliver(own, message, exclude_session=exclude_session)
                await own.commit()
        except Exception:
            log.exception("notification_failed", kind=message.kind)

    async def start() -> None:
        spawn(state, send())

    ctx.after_commit.append(start)


# --- held through quiet hours ---------------------------------------------------------------

LATER = "notifications.later"


class Later(BaseModel):
    message: dict[str, Any]
    exclude_session: str | None = None


class Sent(BaseModel):
    devices: int


def _dump(message: Message) -> dict[str, Any]:
    return {
        "kind": message.kind,
        "params": message.params,
        "url": message.url,
        "hidden_only": message.hidden_only,
        "tag": message.tag,
        "urgency": message.urgency,
    }


# Not in the status bar's job list: the user never started it.
@job_handler(LATER, max_attempts=1, listed=False)
async def send_later(ctx: JobCtx, payload: Later) -> Sent:
    """A held message, once the quiet hours are over: sent if still wanted (the settings may
    have changed meanwhile)."""
    message = Message(**payload.message)
    if ctx.user is None or not await ctx.run(allowed, message):
        return Sent(devices=0)
    return Sent(devices=await deliver(ctx, message, exclude_session=payload.exclude_session))
