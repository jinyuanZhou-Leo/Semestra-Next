"""Lists made, changed and removed from a device (RFC 4791 §5.3.1 MKCALENDAR, RFC 4918 §9.2
PROPPATCH, DELETE of a collection).

A list made on a device is a Program-wide list (no term), so it stays on the device whichever
term is current. Its name and color are the list's; the inbox has neither in Semestra, so it
cannot be renamed and its color is kept like any other property Semestra has no field for:
as a dead property (`CaldavCollection.properties`), sent back as it was set, the same on every
device. `calendar-order` is the lists' order in the app: a list moves to the place asked for
within its group (a term's lists, then the Program-wide ones, as in the app; the inbox stays
first), so moving a list on a device moves it in the app and the other way round. Removing a
list removes its tasks, as on the device; tasks of assessments go to the inbox, as when a list
is deleted in the app.
"""

import xml.etree.ElementTree as ET

from pydantic import TypeAdapter, ValidationError

from semestra.core import bridge
from semestra.core.errors import AppError
from semestra.modules.caldav import dav, palette
from semestra.modules.caldav.dav import CALDAV, CS, DAV, ICAL, PropUpdate, tag
from semestra.modules.caldav.models import CaldavCollection
from semestra.modules.caldav.store import INBOX, Collection, Forbidden, Store
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.schemas import Name, TaskListCreateInput, TaskListUpdateInput

NEW_LIST_NAMES = {"en": "New list", "zh-CN": "新列表"}
DISPLAYNAME = tag(DAV, "displayname")
COLOR = tag(ICAL, "calendar-color")
ORDER = tag(ICAL, "calendar-order")
COMPONENTS = tag(CALDAV, "supported-calendar-component-set")
# Properties the server computes: a device cannot set them.
PROTECTED = frozenset(
    {
        tag(DAV, "resourcetype"),
        tag(DAV, "getetag"),
        tag(DAV, "getcontenttype"),
        tag(DAV, "current-user-privilege-set"),
        tag(DAV, "current-user-principal"),
        tag(DAV, "principal-URL"),
        tag(DAV, "owner"),
        tag(DAV, "supported-report-set"),
        tag(DAV, "sync-token"),
        tag(CS, "getctag"),
        COMPONENTS,
    }
)
# Bounds on what one calendar keeps for devices (a time zone is a few kB).
MAX_PROPERTIES = 50
MAX_PROPERTY_BYTES = 16_000

_name = TypeAdapter(Name)


class Conflict(Exception):
    """A list of that name is already there."""


def _order(element: ET.Element | None) -> int | None:
    if element is None:
        return None
    try:
        return int(dav.text_of(element))
    except ValueError:
        return None


def _list_name(text: str) -> str | None:
    try:
        return _name.validate_python(text)
    except ValidationError:
        return None


class _Changes:
    """What a set of property updates does to a calendar, and each property's status."""

    def __init__(self, collection: Collection | None) -> None:
        self.is_list = collection is None or collection.list_id is not None
        self.name: str | None = None
        self.color: tuple[str | None] | None = None
        self.order: int | None = None
        self.order_now = collection.order if collection else None
        self.dead = dict(collection.properties if collection else {})
        self.statuses: dict[str, int] = {}

    def read(self, updates: list[PropUpdate], *, making: bool = False) -> None:
        for update in updates:
            self.statuses[update.name] = self._status(update, making=making)

    @property
    def ok(self) -> bool:
        return all(s == 200 for s in self.statuses.values())

    def failed(self, name: str, status: int) -> dict[str, int]:
        """Statuses when `name` fails: the rest were not done (RFC 4918 §9.2: all or none)."""
        return {n: status if n == name else 424 for n in self.statuses}

    def answer(self) -> dict[str, int]:
        if self.ok:
            return self.statuses
        return {n: 424 if s == 200 else s for n, s in self.statuses.items()}

    def _status(self, update: PropUpdate, *, making: bool) -> int:
        name, element = update.name, update.element
        if name in PROTECTED:
            # MKCALENDAR names the components; these calendars hold VTODOs, whatever is asked
            # (`make` refuses a calendar without them).
            return 200 if making else 403
        if name == DISPLAYNAME and self.is_list:
            if element is None or (new := _list_name(dav.text_of(element))) is None:
                return 403
            self.name = new
            return 200
        if name == DISPLAYNAME:
            return 403  # the inbox is named by Semestra
        if name == COLOR and self.is_list:
            if element is None:
                self.color = (None,)
                return 200
            color = palette.from_device(dav.text_of(element))
            if color is None:
                return 403
            self.color = (color,)
            return 200
        if name == ORDER:
            # Where the calendar goes; it has a place whatever is asked, so it can't be removed.
            order = _order(element)
            if order is None or (not self.is_list and order != self.order_now):
                return 403
            self.order = order if self.is_list else None
            return 200
        if element is None:
            self.dead.pop(name, None)
            return 200
        value = dav.stored(element)
        if len(value.encode()) > MAX_PROPERTY_BYTES:
            return 403
        if name not in self.dead and len(self.dead) >= MAX_PROPERTIES:
            return 403
        self.dead[name] = value
        return 200


def _record(store: Store, collection: Collection) -> CaldavCollection | None:
    return next((r for r in store.records() if r.list_id == collection.list_id), None)


def _keep(store: Store, collection: Collection, dead: dict[str, str]) -> None:
    if dead == collection.properties:
        return
    record = _record(store, collection)
    if record is None:
        record = CaldavCollection(
            user_id=store.ctx.user_id,
            program_id=store.program.id,
            list_id=collection.list_id,
            key=collection.key,
        )
        store.ctx.db.add(record)
    record.properties = dead  # a new dict: JSON columns see reassignment, not mutation
    store.ctx.db.flush()


def update(store: Store, collection: Collection, updates: list[PropUpdate]) -> dict[str, int]:
    """PROPPATCH of a calendar: every property is set or none is. Each property's status."""
    changes = _Changes(collection)
    changes.read(updates)
    if not changes.ok:
        return changes.answer()
    if collection.list_id is not None and (changes.name is not None or changes.color is not None):
        fields: dict[str, object] = {"list_id": collection.list_id}
        if changes.name is not None:
            fields["name"] = changes.name
        if changes.color is not None:
            fields["color"] = changes.color[0]
        try:
            bridge.call_async(
                store.ctx, tasks.update_list, TaskListUpdateInput.model_validate(fields)
            )
        except AppError as e:
            if e.code != "tasks.list_name_conflict":
                raise
            return changes.failed(DISPLAYNAME, 409)
    if changes.order is not None:
        _move(store, collection, changes.order)
    _keep(store, collection, changes.dead)
    return changes.statuses


def _move(store: Store, collection: Collection, order: int) -> None:
    """Puts a list at `order` among the calendars, kept within its group (a term's lists come
    before the Program-wide ones and the inbox is 0, `Store.collections`)."""
    lists = [c for c in store.collections() if c.list_id is not None]
    group = [c.list_id for c in lists if c.term_id == collection.term_id]
    others = [i for i in group if i != collection.list_id]
    start = 0 if collection.term_id is not None else len(lists) - len(group)
    at = min(max(order - 1 - start, 0), len(others))
    wanted = [*others[:at], collection.list_id, *others[at:]]
    if wanted != group:
        bridge.call_async(
            store.ctx, tasks.reorder_lists, store.program.id, [i for i in wanted if i]
        )


def make(store: Store, key: str, updates: list[PropUpdate]) -> None:
    """MKCALENDAR of `<home>/<key>/`: a Program-wide list named and colored as asked."""
    components = next((u.element for u in updates if u.name == COMPONENTS), None)
    if components is not None and not any(
        c.get("name") == "VTODO" for c in components.iter(tag(CALDAV, "comp"))
    ):
        raise Forbidden
    changes = _Changes(None)
    changes.read(updates, making=True)
    if not changes.ok:
        raise Forbidden
    name = changes.name or NEW_LIST_NAMES.get(store.ctx.locale, "New list")
    try:
        made = bridge.call_async(
            store.ctx,
            tasks.create_list,
            TaskListCreateInput(
                program_id=store.program.id,
                name=name,
                color=changes.color[0] if changes.color else None,
            ),
        )
    except AppError as e:
        if e.code == "tasks.list_name_conflict":
            raise Conflict from e
        raise
    store.ctx.db.add(
        CaldavCollection(
            user_id=store.ctx.user_id,
            program_id=store.program.id,
            list_id=made.id,
            key=key,
            properties=changes.dead,
        )
    )
    store.ctx.db.flush()
    if changes.order is not None and (collection := store.collection(key)) is not None:
        _move(store, collection, changes.order)


def taken(store: Store, key: str) -> bool:
    """Whether `key` names a calendar already."""
    return key == INBOX or store.collection(key) is not None


def remove(store: Store, collection: Collection) -> None:
    """DELETE of a calendar: the list and the tasks the device showed in it (the inbox stays).
    The list's other tasks, which the device never had (another term's, finished more than 30
    days ago), move to the inbox, as when the list is deleted in the app."""
    if collection.list_id is None:
        raise Forbidden
    shown = {item.task.id for item in store.items(collection)}
    bridge.call_async(
        store.ctx, tasks.delete_list, collection.list_id, delete_tasks=True, only=shown
    )
