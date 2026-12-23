"""The desktop app's private way in (M19 §3).

The app starts this server on a random loopback port with a key made for that start, and sends
the key with every request it forwards from its window. Without the key a request gets nothing,
whatever it asks for: another program on the computer can reach the port, but not the data. A
request with it comes from the app's own window and is signed in as the app's account
(`modules/auth/identity.py`).

This is the only place that knows how the window reaches the server: everything behind it works
from who is signed in, as for any other request."""

import hmac
import threading
from dataclasses import dataclass, field

from starlette.datastructures import Headers
from starlette.responses import Response
from starlette.types import ASGIApp, Receive, Scope, Send

HEADER = "x-semestra-channel"


@dataclass(frozen=True)
class AppChannel:
    key: str = field(repr=False)
    # What the account is called when it is made: the name of the computer's user.
    user_name: str
    account_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)


class AppChannelOnly:
    """Refuses every request that does not carry the channel's key."""

    def __init__(self, app: ASGIApp, channel: AppChannel) -> None:
        self.app = app
        self.channel = channel

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        given = Headers(scope=scope).get(HEADER, "")
        if not hmac.compare_digest(given.encode(), self.channel.key.encode()):
            return await Response(status_code=403)(scope, receive, send)
        scope.setdefault("state", {})["app_channel"] = self.channel
        await self.app(scope, receive, send)
