"""The CalDAV server (RFC 4791) for to-do lists, and the setup profile for Apple devices.

Layout, all under one device's sign-in (the device's own password; HTTP Basic, and on a server
without https also HTTP Digest, since Apple devices send no Basic password over plain http):
  /caldav/                    root: points to the principal
  /caldav/principal/          the user: points to the calendar home
  /caldav/lists/              the home: one calendar per list (`store.Store.collections`)
  /caldav/lists/<list>/       a list: VTODOs, `<name>.ics`
Discovery starts at `/.well-known/caldav` (RFC 6764). Devices can make, rename, recolor and remove
lists (`lists`); the inbox is always there. Without `sync-collection`, devices compare
`getctag` and the members' ETags, which is plenty for lists this size.
"""

import base64
import binascii
import xml.etree.ElementTree as ET
from collections.abc import Callable
from typing import Annotated
from urllib.parse import unquote

from cachetools import TTLCache
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import RedirectResponse

from semestra.core.context import Ctx, SyncCtx, get_anonymous_ctx, run_after_commit
from semestra.core.errors import AppError, not_found
from semestra.core.urls import split_url
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.auth import service as auth
from semestra.modules.caldav import connections, dav, digest, lists, vtodo
from semestra.modules.caldav.connections import HOME, PRINCIPAL, ROOT
from semestra.modules.caldav.dav import CALDAV, CS, DAV, ICAL, Resource, tag
from semestra.modules.caldav.models import CaldavConnection
from semestra.modules.caldav.store import (
    Collection,
    Forbidden,
    Item,
    PreconditionFailed,
    Store,
    ctag,
)

router = APIRouter(tags=["caldav"])

# A sync is a handful of requests and devices sync every 15 minutes or on opening the app; this
# leaves plenty for many devices' worth of edits while stopping a runaway client.
# Counted in this process, not in the database: a read-only sync must not wait for SQLite's one
# writer (`connections.SEEN_EVERY`). A restart forgets the counts, which is fine for this.
REQUESTS_PER_HOUR = 1200
_requests = TTLCache[str, list[int], float](maxsize=10_000, ttl=3600)


# The Digest requests each device has signed with each nonce, as (cnonce, nc): one seen again is
# a replay (someone who overheard a request on plain http). Apple devices start every request
# at nc=1 with a new cnonce, so the counter alone would refuse them. Kept as long as a nonce is
# good.
_signed = TTLCache[tuple[str, str], set[tuple[str, str]], float](
    maxsize=10_000, ttl=digest.NONCE_SECONDS
)


def _replayed(connection_id: str, credentials: digest.Credentials) -> bool:
    seen = _signed.setdefault((connection_id, credentials.nonce), set())
    request = (credentials.cnonce, credentials.nc)
    if request in seen:
        return True
    seen.add(request)
    return False


def _over_limit(connection_id: str) -> bool:
    # The entry is made once and then only mutated, so it expires an hour after the first request.
    count = _requests.setdefault(connection_id, [0])
    count[0] += 1
    return count[0] > REQUESTS_PER_HOUR


ALLOWED = ["OPTIONS", "PROPFIND", "PROPPATCH", "MKCALENDAR", "REPORT", "GET", "HEAD", "PUT"]
ALLOWED += ["DELETE", "MOVE"]
# Answered 403: lists are made with MKCALENDAR, and nothing is copied.
METHODS = [*ALLOWED, "MKCOL", "COPY"]
ALLOW = ", ".join(ALLOWED)
XML = "application/xml; charset=utf-8"
ICS = "text/calendar; charset=utf-8; component=VTODO"
BASIC = f'Basic realm="{digest.REALM}", charset="UTF-8"'
DAV_HEADERS = {"DAV": "1, 3, calendar-access", "Allow": ALLOW}
PRIVILEGES = (
    "read",
    "write",
    "write-content",
    "bind",
    "unbind",
    "read-current-user-privilege-set",
)
# The home: lists are made in it and removed from it, but it has no properties to change.
HOME_PRIVILEGES = ("read", "bind", "unbind", "read-current-user-privilege-set")


@router.api_route("/.well-known/caldav", methods=["GET", "PROPFIND"], include_in_schema=False)
async def well_known(ctx: Annotated[Ctx, Depends(get_anonymous_ctx)]) -> Response:
    if not ctx.settings.caldav:
        raise not_found()
    return RedirectResponse(ROOT, status_code=301)


@router.get("/caldav-setup/{code}.mobileconfig", include_in_schema=False)
async def setup_profile(code: str, ctx: Annotated[Ctx, Depends(get_anonymous_ctx)]) -> Response:
    """Public: the code is short-lived and encrypted (`connections.setup_link`)."""
    row, password = await ctx.run(connections.connection_by_setup_code, code)
    user = await ctx.run(lambda c: auth.user_by_id(c.db, row.user_id))
    if user is None:
        raise not_found()
    ctx.user = user
    program = await ctx.run(academics.get_program_row, row.program_id)
    body = connections.profile(ctx, row, password, auth.own_email(user), program.name)
    return Response(
        body,
        media_type="application/x-apple-aspen-config",
        headers={
            "Content-Disposition": 'attachment; filename="semestra.mobileconfig"',
            "Cache-Control": "no-store",
        },
    )


@router.api_route("/caldav/{path:path}", methods=METHODS, include_in_schema=False)
async def caldav(
    path: str, request: Request, ctx: Annotated[Ctx, Depends(get_anonymous_ctx)]
) -> Response:
    if request.method.upper() == "OPTIONS" and "authorization" not in request.headers:
        if not ctx.settings.caldav:
            raise not_found()
        # What the server supports is no secret (RFC 4791 §5.1); clients ask before signing in.
        return Response(status_code=200, headers={**DAV_HEADERS, "Content-Length": "0"})
    connection, stale = await _sign_in(ctx, request)
    if connection is None:
        return _unauthorized(ctx, stale=stale)
    if _over_limit(connection.id):
        return Response(status_code=429, headers={"Retry-After": "600"})
    program = await ctx.run(academics.get_program_row, connection.program_id)
    body = await request.body() if request.method.upper() in _READS_BODY else b""
    try:
        response = await ctx.run(_handle, program, request, f"{ROOT}{path}", body)
    except dav.BadRequest, vtodo.InvalidTodo:
        await ctx.rollback()
        return Response(status_code=400)
    except lists.Conflict:
        await ctx.rollback()
        return Response(status_code=409)
    except PreconditionFailed:
        await ctx.rollback()
        return Response(status_code=412)
    except Forbidden:
        await ctx.rollback()
        return Response(status_code=403)
    except AppError as e:
        await ctx.rollback()
        return Response(status_code=e.status if e.status in (404, 409, 422) else 400)
    if connections.mark_seen(ctx, connection, request.headers.get("user-agent", "")):
        connections.announce_seen(ctx, connection)
    await ctx.commit()
    await run_after_commit(ctx)
    return response


async def _sign_in(ctx: Ctx, request: Request) -> tuple[CaldavConnection | None, bool]:
    """The connection signed in with, and whether a Digest nonce was only too old."""
    scheme, _, value = request.headers.get("authorization", "").partition(" ")
    connection: CaldavConnection | None = None
    match scheme.lower():
        case "basic":
            try:
                _, _, password = base64.b64decode(value, validate=True).decode().partition(":")
            except binascii.Error, UnicodeDecodeError:
                return None, False
            connection = await ctx.run(connections.authenticate, password)
        case "digest":
            credentials = digest.parse(value)
            if credentials is None or not _same_target(credentials.uri, request):
                return None, False
            state = digest.nonce_state(ctx.settings.secret_key, credentials.nonce, ctx.now)
            if state == "invalid":
                return None, False
            connection = await ctx.run(
                connections.authenticate_digest, credentials, request.method.upper()
            )
            if connection is not None and (
                state == "stale" or _replayed(connection.id, credentials)
            ):
                return None, True
        case _:
            return None, False
    if connection is None:
        return None, False
    user = await ctx.run(lambda c: auth.user_by_id(c.db, connection.user_id))
    if user is None or user.deleted_at is not None:
        return None, False
    ctx.user = user
    ctx.locale = user.locale or ctx.locale
    return connection, False


def _same_target(uri: str, request: Request) -> bool:
    """The Digest `uri` names this request (else a response could be replayed elsewhere)."""
    parts = split_url(uri)
    return parts is not None and unquote(parts.path) == request.url.path


def _unauthorized(ctx: Ctx, *, stale: bool = False) -> Response:
    response = Response(status_code=401)
    if not ctx.settings.public_api_origin.startswith("https://"):
        # The stronger scheme first.
        response.headers.append(
            "WWW-Authenticate", digest.challenge(ctx.settings.secret_key, ctx.now, stale=stale)
        )
    response.headers.append("WWW-Authenticate", BASIC)
    return response


# What a request's body is read for: the other methods have none to read.
_READS_BODY = frozenset({"PROPFIND", "PROPPATCH", "MKCALENDAR", "REPORT", "PUT"})


def _handle(
    ctx: SyncCtx, program: AcademicsProgram, request: Request, path: str, body: bytes
) -> Response:
    return _Handler(ctx, Store(ctx, program), request, path, body).handle()


class _Handler:
    def __init__(
        self, ctx: SyncCtx, store: Store, request: Request, path: str, body: bytes
    ) -> None:
        self.ctx = ctx
        self.store = store
        self.request = request
        self.body = body
        self.path = path if path.endswith((".ics", "/")) else f"{path}/"
        self.user = ctx.user
        assert self.user is not None

    def handle(self) -> Response:
        method = self.request.method.upper()
        handlers: dict[str, Callable[[], Response]] = {
            "OPTIONS": self.options,
            "PROPFIND": self.propfind,
            "PROPPATCH": self.proppatch,
            "MKCALENDAR": self.mkcalendar,
            "REPORT": self.report,
            "GET": self.get,
            "HEAD": self.get,
            "PUT": self.put,
            "DELETE": self.delete,
            "MOVE": self.move,
        }
        handler = handlers.get(method)
        if handler is None:
            return Response(status_code=403)
        return handler()

    # --- addressing -----------------------------------------------------------------------

    def _target(self) -> tuple[Collection | None, str | None]:
        """The collection and item name a path under the home names (404 if none)."""
        rest = self.path.removeprefix(HOME)
        key, _, name = rest.partition("/")
        collection = self.store.collection(key)
        if collection is None:
            raise not_found()
        return collection, name or None

    # --- methods --------------------------------------------------------------------------

    def options(self) -> Response:
        return Response(status_code=200, headers={**DAV_HEADERS, "Content-Length": "0"})

    def propfind(self) -> Response:
        request = dav.prop_request(dav.parse(self.body))
        depth = self.request.headers.get("depth", "1")
        deep = depth != "0"
        resources: list[Resource]
        if self.path == ROOT:
            resources = [self._root()]
        elif self.path == PRINCIPAL:
            resources = [self._principal()]
        elif self.path == HOME:
            resources = [self._home()]
            if deep:
                for collection in self.store.collections():
                    resources.append(self._collection(collection))
        elif self.path.startswith(HOME):
            collection, name = self._target()
            assert collection is not None
            if name is None:
                items = self.store.items(collection)
                resources = [self._collection(collection, items)]
                if deep:
                    resources += [self._item(collection, i, with_data=False) for i in items]
            else:
                item = self.store.item(collection, name)
                if item is None:
                    raise not_found()
                resources = [self._item(collection, item, with_data=_wants_data(request))]
        else:
            raise not_found()
        return _multistatus(dav.multistatus(resources, request))

    def report(self) -> Response:
        root = dav.parse(self.body)
        if root is None:
            raise dav.BadRequest("empty report")
        if not self.path.startswith(HOME) or self.path == HOME:
            return _error(403, DAV, "supported-report")
        collection, name = self._target()
        assert collection is not None
        request = dav.prop_request(root)
        if root.tag == tag(CALDAV, "calendar-multiget"):
            wanted = dav.hrefs(root)
            by_href = {self._href(collection, i.name): i for i in self.store.items(collection)}
            found = [
                self._item(collection, by_href[h], with_data=_wants_data(request))
                for h in wanted
                if h in by_href
            ]
            missing = [h for h in wanted if h not in by_href]
            body = dav.multistatus(found, request, missing=missing)
            return _multistatus(body)
        if root.tag == tag(CALDAV, "calendar-query"):
            items = [] if name is not None or _asks_for_events(root) else None
            if items is None:
                items = self.store.items(collection)
            return _multistatus(
                dav.multistatus(
                    [self._item(collection, i, with_data=_wants_data(request)) for i in items],
                    request,
                )
            )
        if root.tag == tag(DAV, "sync-collection"):
            return _error(403, DAV, "valid-sync-token")
        return _error(403, DAV, "supported-report")

    def get(self) -> Response:
        collection, name = self._target() if self.path.startswith(HOME) else (None, None)
        if collection is None or name is None:
            return Response(status_code=405, headers={"Allow": ALLOW})
        item = self.store.item(collection, name)
        if item is None:
            raise not_found()
        body = b"" if self.request.method.upper() == "HEAD" else item.body
        return Response(body, media_type=ICS, headers={"ETag": item.etag})

    def put(self) -> Response:
        collection, name = self._target() if self.path.startswith(HOME) else (None, None)
        if collection is None or name is None or not name.endswith(".ics") or "/" in name:
            return Response(status_code=403)
        created = self.store.put(
            collection,
            name,
            self.body,
            if_match=self.request.headers.get("if-match"),
            if_none_match=self.request.headers.get("if-none-match"),
        )
        # No ETag: what is stored differs from what was sent, so the device reads it back.
        return Response(status_code=201 if created else 204)

    def delete(self) -> Response:
        collection, name = self._target() if self.path.startswith(HOME) else (None, None)
        if collection is None:
            return Response(status_code=403)
        if name is None:
            lists.remove(self.store, collection)
            return Response(status_code=204)
        deleted = self.store.delete(collection, name, if_match=self.request.headers.get("if-match"))
        if not deleted:
            raise not_found()
        return Response(status_code=204)

    def proppatch(self) -> Response:
        """Sets and removes properties of a list (`lists.update`); nothing else has any to set."""
        root = dav.parse(self.body)
        updates = dav.prop_updates(root, container=tag(DAV, "propertyupdate"))
        if not self.path.startswith(HOME) or self.path == HOME:
            if self.path not in (ROOT, PRINCIPAL, HOME):
                raise not_found()
            body = dav.propstat(self.path, dict.fromkeys((u.name for u in updates), 403))
            return _multistatus(body)
        collection, name = self._target()
        if collection is None or name is not None:
            return Response(status_code=403)
        statuses = lists.update(self.store, collection, updates)
        return _multistatus(dav.propstat(self._href(collection), statuses))

    def mkcalendar(self) -> Response:
        """Makes a list at `<home>/<key>/`, the path the device chose."""
        key, _, rest = self.path.removeprefix(HOME).partition("/")
        if not self.path.startswith(HOME) or not key or rest:
            return Response(status_code=403)
        if lists.taken(self.store, key):
            return Response(status_code=405, headers={"Allow": ALLOW})
        root = dav.parse(self.body)
        updates = dav.prop_updates(root, container=tag(CALDAV, "mkcalendar"))
        lists.make(self.store, key, updates)
        return Response(status_code=201, headers={"Content-Length": "0"})

    def move(self) -> Response:
        """Moves a task to another list; collections themselves do not move."""
        source, name = self._target() if self.path.startswith(HOME) else (None, None)
        target_url = split_url(self.request.headers.get("destination", ""))
        destination = unquote(target_url.path) if target_url else ""
        if source is None or name is None or not destination.startswith(HOME):
            return Response(status_code=403)
        key, _, new_name = destination.removeprefix(HOME).partition("/")
        target = self.store.collection(key)
        if target is None or not new_name.endswith(".ics") or "/" in new_name:
            return Response(status_code=403 if target else 409)
        moved = self.store.move(
            source,
            name,
            target,
            new_name,
            if_match=self.request.headers.get("if-match"),
            overwrite=self.request.headers.get("overwrite", "T").upper() != "F",
        )
        if not moved:
            raise not_found()
        return Response(status_code=201)

    # --- properties -----------------------------------------------------------------------

    def _common(self) -> dict[str, dav.PropValue]:
        return {
            tag(DAV, "current-user-principal"): dav.href_value(PRINCIPAL),
            tag(DAV, "principal-URL"): dav.href_value(PRINCIPAL),
            tag(DAV, "owner"): dav.href_value(PRINCIPAL),
        }

    def _root(self) -> Resource:
        return Resource(
            ROOT,
            {
                **self._common(),
                tag(DAV, "resourcetype"): dav.elements(tag(DAV, "collection")),
                tag(CALDAV, "calendar-home-set"): dav.href_value(HOME),
            },
        )

    def _principal(self) -> Resource:
        assert self.user is not None
        return Resource(
            PRINCIPAL,
            {
                **self._common(),
                tag(DAV, "resourcetype"): dav.elements(
                    tag(DAV, "collection"), tag(DAV, "principal")
                ),
                tag(DAV, "displayname"): self.user.display_name,
                tag(CALDAV, "calendar-home-set"): dav.href_value(HOME),
                tag(CALDAV, "calendar-user-address-set"): dav.href_value(
                    f"mailto:{auth.own_email(self.user)}"
                ),
            },
        )

    def _home(self) -> Resource:
        return Resource(
            HOME,
            {
                **self._common(),
                tag(DAV, "resourcetype"): dav.elements(tag(DAV, "collection")),
                tag(DAV, "current-user-privilege-set"): dav.privileges(*HOME_PRIVILEGES),
            },
        )

    def _href(self, collection: Collection, name: str | None = None) -> str:
        return f"{HOME}{collection.key}/{name or ''}"

    def _collection(self, collection: Collection, items: list[Item] | None = None) -> Resource:
        if items is None:
            items = self.store.items(collection)
        props: dict[str, dav.PropValue] = {
            **self._common(),
            tag(DAV, "resourcetype"): dav.elements(tag(DAV, "collection"), tag(CALDAV, "calendar")),
            tag(DAV, "displayname"): collection.name,
            tag(DAV, "current-user-privilege-set"): dav.privileges(*PRIVILEGES),
            tag(DAV, "supported-report-set"): dav.reports(
                (CALDAV, "calendar-multiget"), (CALDAV, "calendar-query")
            ),
            tag(CALDAV, "supported-calendar-component-set"): dav.components("VTODO"),
            tag(CS, "getctag"): ctag(collection, items),
            tag(ICAL, "calendar-order"): str(collection.order),
            tag(ICAL, "calendar-color"): collection.color,
        }
        # What devices set and Semestra keeps for them (`lists`): the inbox's color, their own
        # order of lists, ...
        props.update({n: dav.restored(xml) for n, xml in collection.properties.items()})
        return Resource(self._href(collection), props)

    def _item(self, collection: Collection, item: Item, *, with_data: bool) -> Resource:
        props: dict[str, dav.PropValue] = {
            tag(DAV, "getetag"): item.etag,
            tag(DAV, "getcontenttype"): ICS,
            tag(DAV, "resourcetype"): dav.elements(),
        }
        # Sent when asked for (a multiget, a query, a PROPFIND naming it); not in `allprop`. Only
        # then is the text made.
        props[tag(CALDAV, "calendar-data")] = item.body.decode() if with_data else None
        return Resource(self._href(collection, item.name), props)


def _wants_data(request: dav.PropRequest) -> bool:
    """Whether the response shows `calendar-data` (asked for by name, or `allprop` of a single
    member or a report): only then is a member's text made."""
    if request.names_only:
        return False
    return request.all or tag(CALDAV, "calendar-data") in request.names


def _asks_for_events(root: ET.Element) -> bool:
    """A calendar-query for VEVENTs: these calendars hold to-dos only."""
    names = {c.get("name") for c in root.iter(tag(CALDAV, "comp-filter"))}
    return "VEVENT" in names and "VTODO" not in names


def _multistatus(body: bytes) -> Response:
    return Response(body, status_code=207, media_type=XML)


def _error(status: int, ns: str, condition: str) -> Response:
    return Response(dav.error(ns, condition), status_code=status, media_type=XML)
