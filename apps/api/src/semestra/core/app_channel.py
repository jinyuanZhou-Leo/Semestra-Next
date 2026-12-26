"""The ways into the desktop app's server (M19 §3): the app's private one, and one for other
programs while the user allows it.

The app starts this server on a random loopback port with a key made for that start, and sends
the key with every request it forwards from its window. Without the key a request gets nothing,
whatever it asks for: another program on the computer can reach the port, but not the data. A
request with it comes from the app's own window and is signed in as the app's account
(`modules/auth/identity.py`).

Other programs (AI clients, scripts) come in through a listener of their own (`desktop.py`), with
an API token of the user's on every request and nothing without one.

This is the only place that knows how a request reached the server: everything behind it works
from who is signed in, as for any other request."""

import hmac
import ipaddress
import socket
import threading
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal
from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

if TYPE_CHECKING:
    from fastapi import FastAPI

HEADER = "x-semestra-channel"
# Set on the scope by `TokensOnly`, never by anything a request can send.
_LET_IN = "let_in_by_token"

Access = Literal["computer", "network"]


@dataclass
class AppChannel:
    key: str = field(repr=False)
    # Where other programs can connect from, and the port, while they can (`desktop.py`).
    open_to: tuple[Access, int] | None = None
    account_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def connect_origin(self) -> str | None:
        """The address to give other programs. Worked out anew each time: the computer's own
        changes with the network it is in."""
        if self.open_to is None:
            return None
        access, port = self.open_to
        return f"http://{_network_address() if access == 'network' else '127.0.0.1'}:{port}"


def _network_address() -> str:
    """This computer's address in its network; its own to itself while it is in none."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            # Sends nothing: it only picks the way out (the address is one for documentation).
            probe.connect(("192.0.2.1", 9))
            return probe.getsockname()[0]
        except OSError:
            return "127.0.0.1"


class AppChannelOnly:
    """Refuses every request that neither carries the channel's key nor came in with a token."""

    def __init__(self, app: ASGIApp, channel: AppChannel) -> None:
        self.app = app
        self.channel = channel

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        if scope.get(_LET_IN) is True:
            return await self.app(scope, receive, send)
        given = Headers(scope=scope).get(HEADER, "")
        if not hmac.compare_digest(given.encode(), self.channel.key.encode()):
            return await Response(status_code=403)(scope, receive, send)
        scope.setdefault("state", {})["app_channel"] = self.channel
        await self.app(scope, receive, send)


class TokensOnly:
    """The listener for other programs: every request needs a valid API token of the user's, also
    where the API asks for none (signing up, the schema), and never comes from a web page."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return  # no WebSockets here, and the app's own listener runs the lifespan
        request = Request(scope)
        headers = request.headers
        # A page can have the browser send requests here, or point a name of its own at this
        # address. Browsers say where a request comes from; no AI client or script does.
        if "origin" in headers or not _is_own_name(headers.get("host", "")):
            return await Response(status_code=403)(scope, receive, send)
        if not await self._has_token(request):
            return await JSONResponse(
                {"error": {"code": "common.unauthenticated", "params": {}, "request_id": None}},
                status_code=401,
                headers={"WWW-Authenticate": 'Bearer realm="semestra"'},
            )(scope, receive, send)
        await self.app({**scope, _LET_IN: True}, receive, send)

    async def _has_token(self, request: Request) -> bool:
        from semestra.core.context import own_session

        if not request.headers.get("authorization", "").lower().startswith("bearer "):
            return False
        state = self.app.state
        identity = await own_session(
            state,
            lambda db: state.authenticator(
                Request({**request.scope, "app": self.app}), Response(), db, state.now()
            ),
        )
        return identity is not None and identity.auth.kind == "pat"


def _is_own_name(host: str) -> bool:
    """Whether a `Host` can only mean this computer: an address, or a name no DNS server gives."""
    try:
        name = urlsplit(f"//{host}").hostname or ""
    except ValueError:
        return False
    if name == "localhost" or name.endswith(".local"):
        return True
    try:
        ipaddress.ip_address(name)
    except ValueError:
        return False
    return True
