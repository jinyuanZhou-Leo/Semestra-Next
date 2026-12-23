"""Device capabilities (M18 §3). HTTP only: a browser subscribes itself; agents have no say."""

from semestra.core.capability import Http, NoInput, capability
from semestra.core.context import Ctx, SyncCtx
from semestra.modules.notifications import reminders, service, webpush
from semestra.modules.notifications.schemas import (
    AppDeviceIn,
    DeviceIn,
    DeviceRef,
    DeviceRegistered,
    PushConfig,
    TestSent,
)
from semestra.modules.notifications.service import Message

HTTP_ONLY = ("http",)
TAGS = ("notifications",)


@capability(
    name="notifications.config.get",
    summary="What a device needs to turn notifications on.",
    description="The VAPID public key a browser subscribes with, and whether the desktop app has "
    "notifications on. Not for agents.",
    effect="read",
    http=Http("GET", "/me/notifications/config"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def config_get(ctx: SyncCtx, inp: NoInput) -> PushConfig:
    return PushConfig(
        public_key=webpush.public_key(ctx.settings), app_on=service.app_device_on(ctx)
    )


@capability(
    name="notifications.device.register",
    summary="Turn on notifications for this browser.",
    description="""Saves this browser's push subscription for the current sign-in session (sent
again on every visit to keep it current). Not for agents.""",
    effect="write",
    http=Http("POST", "/me/notifications/devices"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def device_register(ctx: Ctx, inp: DeviceIn) -> DeviceRegistered:
    if await ctx.run(service.register_device, inp):
        # Saved first: planning reads for a while and must not hold the write lock meanwhile.
        await ctx.commit()
        await reminders.plan(ctx)
    return DeviceRegistered()


@capability(
    name="notifications.device.unregister",
    summary="Turn off notifications for this browser.",
    description="Not for agents.",
    effect="write",
    http=Http("POST", "/me/notifications/devices/remove"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
def device_unregister(ctx: SyncCtx, inp: DeviceRef) -> DeviceRegistered:
    service.unregister_device(ctx, inp)
    return DeviceRegistered()


@capability(
    name="notifications.app.set",
    summary="Turn notifications in the desktop app on or off.",
    description="Only for the desktop app's own window. Not for agents.",
    effect="write",
    http=Http("PUT", "/me/notifications/app"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def app_set(ctx: Ctx, inp: AppDeviceIn) -> DeviceRegistered:
    if await ctx.run(service.set_app_device, inp.on):
        await ctx.commit()  # saved first, like `device_register`
        await reminders.plan(ctx)
    return DeviceRegistered()


@capability(
    name="notifications.test.send",
    summary="Send a test notification to the account's devices.",
    description="Ignores quiet hours. Not for agents.",
    effect="write",
    http=Http("POST", "/me/notifications/test"),
    expose=HTTP_ONLY,
    tags=TAGS,
)
async def test_send(ctx: Ctx, inp: NoInput) -> TestSent:
    delivered = await service.deliver(ctx, Message(kind="test", hidden_only=False, tag="test"))
    return TestSent(delivered=delivered)
