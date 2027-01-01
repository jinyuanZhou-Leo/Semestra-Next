"""A Program's to-do lists as CalDAV calendars of VTODOs (M05 §11).

Collections: the inbox (tasks without a list) and every list of the current term or of no term.
Each holds its open tasks and those finished in the last 30 days, the way a reminders app shows
them; inbox and Program-wide lists leave out tasks of other terms, as the app does.

Changes from a device go through the tasks service like any other edit, so events, the calendar
and auto tasks follow. A device cannot represent everything a task has, so:
- a task made from an assessment takes its title and course from it: a new title is ignored and
  a new due date moves the assessment's deadline (clearing it is ignored);
- a new task gets the course its title names (a code of a course this term), as typed tasks do;
- fields Semestra has and the device lacks (course, flag) are kept, and what the device has and
  Semestra lacks is kept in `CaldavItem.ical`.
A write answers without an ETag, so the device reads the task back and shows what was stored.
"""

import hashlib
import json
import re
import threading
from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from datetime import timedelta
from functools import cached_property
from zoneinfo import ZoneInfo

from sqlalchemy import Select, and_, or_, select
from sqlalchemy.orm import aliased

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import rules as academic_rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.academics.schemas import Course
from semestra.modules.caldav import palette, vtodo
from semestra.modules.caldav.models import CaldavCollection, CaldavItem
from semestra.modules.grading.schemas import AssessmentUpdateInput
from semestra.modules.grading.service import assessments as grading
from semestra.modules.tasks import rules
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.models import TasksItem, TasksList
from semestra.modules.tasks.schemas import Repeat, TaskFields, TaskUpdateInput

INBOX = "inbox"
INBOX_NAMES = {"en": "Inbox", "zh-CN": "未归类"}
FINISHED_KEPT = timedelta(days=30)


class PreconditionFailed(Exception):
    pass


class Forbidden(Exception):
    pass


@dataclass(frozen=True)
class Collection:
    """A calendar: the inbox (`list_id` empty) or a list. `color` is how the device sees it
    (`#rrggbb`); `order` its place among the calendars (`calendar-order`, the inbox 0, a term's
    lists before the Program-wide ones, as in the app); `term_id` the term of a term's list;
    `properties` the dead properties devices set on it (`CaldavCollection`)."""

    key: str
    name: str
    list_id: str | None
    color: str | None
    order: int
    properties: dict[str, str] = field(default_factory=lambda: {})
    term_id: str | None = None


class _Etags:
    """ETag of the text a set of `vtodo.render` inputs makes, by a digest of those inputs.
    `render` is pure and this process's code does not change, so the text is made once per
    change of a task, not on every listing (about 0.6 ms a task: 300 ms for a 500-task list on
    every poll, against about 30 µs for the digest); a new release starts a new process with this
    empty, and ETags stay the same unless the release writes the text differently. Bounded, least
    recently used first out; keeps only digests, not the inputs. Shared by the database threads
    that serve CalDAV requests at the same time, so every read and write holds the lock (M00
    §3.4); the text is made outside it."""

    def __init__(self, kept: int = 50_000) -> None:
        self._kept = kept
        self._lock = threading.Lock()
        self._tags: OrderedDict[str, str] = OrderedDict()

    def get(self, key: str, make: Callable[[], str]) -> str:
        with self._lock:
            found = self._tags.get(key)
            if found is not None:
                self._tags.move_to_end(key)
                return found
        found = make()
        with self._lock:
            self._tags[key] = found
            self._tags.move_to_end(key)
            while len(self._tags) > self._kept:
                self._tags.popitem(last=False)
        return found


_ETAGS = _Etags()


@dataclass(frozen=True)
class Item:
    """A task as a member of a list. Its ETag is a hash of its text (`body`), so it changes
    exactly when what the device gets does; the text is remembered by its inputs (`_ETAGS`), so
    listing ETags and ctags makes no text for a task that has not changed since last time."""

    name: str
    task: TasksItem
    uid: str
    kept: str | None
    zone: ZoneInfo

    @property
    def state(self) -> vtodo.TaskState:
        task = self.task
        return vtodo.TaskState(
            title=task.title,
            notes=task.notes,
            location=task.location,
            due_date=task.due_date,
            due_time=task.due_time,
            priority=task.priority,
            repeat_rule=task.repeat_rule,
            completed_at=task.completed_at,
            updated_at=task.updated_at,
            created_at=task.created_at,
        )

    @cached_property
    def body(self) -> bytes:
        return vtodo.render(self.state, self.uid, self.kept, self.zone)

    @cached_property
    def etag(self) -> str:
        # Exactly the arguments of `vtodo.render`: the same inputs, the same text.
        inputs = [asdict(self.state), self.uid, self.kept, self.zone.key]
        key = hashlib.sha256(json.dumps(inputs, sort_keys=True, default=str).encode()).hexdigest()
        return _ETAGS.get(key, lambda: f'"{hashlib.sha256(self.body).hexdigest()[:32]}"')


def ctag(collection: Collection, items: list[Item]) -> str:
    """Changes whenever a member is added, removed or changed (CalendarServer `getctag`). From
    the members' names and ETags (no release: they change when a release writes members
    differently, and only then); and from what PROPFIND shows of the calendar itself (name,
    color, order, the properties devices set)."""
    props = sorted(collection.properties.items())
    calendar = [collection.name, collection.color, collection.order, props]
    digest = hashlib.sha256(json.dumps(calendar).encode())
    for item in sorted(items, key=lambda i: i.name):
        digest.update(f"\0{item.name}\0{item.etag}".encode())
    return digest.hexdigest()[:32]


class Store:
    def __init__(self, ctx: SyncCtx, program: AcademicsProgram) -> None:
        self.ctx = ctx
        self.program = program
        self.zone = ZoneInfo(program.timezone)

    @cached_property
    def _current_term(self) -> AcademicsTerm | None:
        terms = academics.program_terms(self.ctx, self.program.id)
        return academic_rules.current_term(terms, academics.program_today(self.ctx, self.program))

    def term_id(self) -> str | None:
        return self._current_term.id if self._current_term else None

    @cached_property
    def _past_courses(self) -> list[str]:
        """Courses whose terms all started before the current term: their tasks (unfinished
        assessments of years ago) stay off the inbox and the Program-wide lists. Nothing else is
        held back: a device writes tasks without a course or with one of the current term
        (`_course_named`), so whatever it writes reads back (else it deletes its own copy)."""
        current = self._current_term
        if current is None:
            return []
        plan = tasks.term_plan(self.ctx, self.program.id)
        return sorted(
            course_id
            for course_id, spans in plan.course_terms.items()
            if spans and all(span.start < current.start_date for span in spans)
        )

    # --- collections ----------------------------------------------------------------------

    def records(self) -> list[CaldavCollection]:
        """What devices stored about this Program's calendars (`CaldavCollection`)."""
        rows = self.ctx.db.scalars(
            select(CaldavCollection).where(
                CaldavCollection.user_id == self.ctx.user_id,
                CaldavCollection.program_id == self.program.id,
            )
        )
        return list(rows)

    def collections(self) -> list[Collection]:
        term_id = self.term_id()
        records = {r.list_id: r for r in self.records()}
        inbox = Collection(
            INBOX,
            INBOX_NAMES.get(self.ctx.locale, "Inbox"),
            None,
            None,
            0,
            records[None].properties if None in records else {},
        )
        rows = self.ctx.db.scalars(
            select(TasksList)
            .where(
                TasksList.user_id == self.ctx.user_id,
                TasksList.program_id == self.program.id,
                or_(TasksList.term_id.is_(None), TasksList.term_id == term_id),
            )
            .order_by(TasksList.term_id.is_(None), TasksList.position, TasksList.created_at)
        )
        lists = [
            Collection(
                record.key if (record := records.get(r.id)) else r.id,
                r.name,
                r.id,
                palette.to_device(r.color),
                n,
                record.properties if record else {},
                r.term_id,
            )
            for n, r in enumerate(rows, start=1)
        ]
        return [inbox, *lists]

    def collection(self, key: str) -> Collection | None:
        return next((c for c in self.collections() if c.key == key), None)

    # --- items ----------------------------------------------------------------------------

    def _members(self, collection: Collection) -> Select[TasksItem]:
        """The tasks of a list: its open ones and those finished in the last 30 days."""
        stmt = select(TasksItem).where(
            TasksItem.user_id == self.ctx.user_id,
            TasksItem.program_id == self.program.id,
            or_(
                TasksItem.completed_at.is_(None),
                TasksItem.completed_at >= self.ctx.now - FINISHED_KEPT,
            ),
        )
        if collection.list_id is None:
            stmt = stmt.where(TasksItem.list_id.is_(None))
        else:
            stmt = stmt.where(TasksItem.list_id == collection.list_id)
        if collection.term_id is None and self._past_courses:
            # The current term's own list shows all it holds, like in the app.
            stmt = stmt.where(
                or_(TasksItem.course_id.is_(None), TasksItem.course_id.not_in(self._past_courses))
            )
        return stmt

    def _rows(self, collection: Collection) -> list[TasksItem]:
        stmt = self._members(collection)
        return list(self.ctx.db.scalars(stmt.order_by(TasksItem.position)))

    def _item(self, task: TasksItem, mapping: CaldavItem | None) -> Item:
        if mapping is None:
            return Item(f"{task.id}.ics", task, task.id, None, self.zone)
        return Item(mapping.name, task, mapping.uid, mapping.ical, self.zone)

    def items(self, collection: Collection) -> list[Item]:
        members = (self._members(collection)).subquery()
        task = aliased(TasksItem, members)
        rows = self.ctx.db.execute(
            select(task, CaldavItem)
            .outerjoin(
                CaldavItem,
                and_(CaldavItem.task_id == task.id, CaldavItem.user_id == self.ctx.user_id),
            )
            .order_by(task.position)
        )
        return [self._item(t, m) for t, m in rows]

    def item(self, collection: Collection, name: str) -> Item | None:
        """The member stored under `name`: a name a device gave it, or `<task id>.ics` when it
        has none. One row, without reading the rest of the list."""
        stmt = (self._members(collection)).add_columns(CaldavItem)
        stmt = stmt.outerjoin(
            CaldavItem,
            and_(CaldavItem.task_id == TasksItem.id, CaldavItem.user_id == self.ctx.user_id),
        ).where(
            or_(
                CaldavItem.name == name,
                and_(CaldavItem.task_id.is_(None), TasksItem.id == name.removesuffix(".ics")),
            )
        )
        found = (self.ctx.db.execute(stmt)).first()
        return self._item(*found) if found is not None else None

    def _by_name_or_uid(self, name: str, uid: str) -> tuple[TasksItem, CaldavItem | None] | None:
        """The task a write names, wherever it is now (a device moves a task to another list by
        writing it there under the same UID)."""
        mapping = self.ctx.db.scalar(
            select(CaldavItem).where(
                CaldavItem.user_id == self.ctx.user_id,
                CaldavItem.program_id == self.program.id,
                or_(CaldavItem.name == name, CaldavItem.uid == uid),
            )
        )
        # A task the device has not written yet has its id as name and UID.
        candidates = [mapping.task_id] if mapping else [name.removesuffix(".ics"), uid]
        for task_id in candidates:
            task = self.ctx.db.get(TasksItem, task_id)
            if (
                task is not None
                and task.user_id == self.ctx.user_id
                and task.program_id == self.program.id
            ):
                return task, mapping
        return None

    # --- writes ---------------------------------------------------------------------------

    def put(
        self,
        collection: Collection,
        name: str,
        body: bytes,
        *,
        if_match: str | None,
        if_none_match: str | None,
    ) -> bool:
        """Stores a device's VTODO; True when it made a new task."""
        fields, kept = vtodo.parse(body, self.zone)
        if not fields.title:
            raise vtodo.InvalidTodo("empty title")
        found = self._by_name_or_uid(name, fields.uid)
        here = self.item(collection, name)
        if if_none_match == "*" and here is not None:
            raise PreconditionFailed
        if if_match and if_match != "*" and (here is None or here.etag not in _tags(if_match)):
            raise PreconditionFailed
        if if_match == "*" and here is None:
            raise PreconditionFailed
        if found is None:
            task = self._create(collection, fields)
            created = True
        else:
            task = found[0]
            self._update(task, collection, fields)
            created = False
        self._remember(task.id, fields.uid, name, kept)
        return created

    def _create(self, collection: Collection, fields: vtodo.TodoFields) -> TasksItem:
        course_id = self._course_named(fields.title)
        flagged = False
        repeating = self._repeating(collection, fields) if fields.completed else None
        if repeating is not None:
            # Reminders completes a repeat by writing a finished copy under a new UID and moving
            # the original on: the copy is that occurrence, with its course and flag.
            course_id, flagged = repeating.course_id, repeating.flagged
        created = tasks.create_task(
            self.ctx,
            self.program.id,
            TaskFields(
                title=fields.title,
                notes=fields.notes,
                location=fields.location,
                due_date=fields.due_date,
                due_time=fields.due_time,
                priority=fields.priority,  # pyright: ignore[reportArgumentType]
                # A finished reminder is done with its repeat (M05 §3.4).
                repeat=None if fields.completed else _repeat(fields),
                list_id=collection.list_id,
                course_id=course_id,
                flagged=flagged,
            ),
        )
        if fields.completed:
            tasks.set_completed(self.ctx, created.id, True)
        return tasks.get_item_row(self.ctx, created.id)

    def _update(self, task: TasksItem, collection: Collection, fields: vtodo.TodoFields) -> None:
        changes: dict[str, object] = {}
        if fields.notes != task.notes:
            changes["notes"] = fields.notes
        if fields.location != task.location:
            changes["location"] = fields.location
        if fields.priority != task.priority:
            changes["priority"] = fields.priority
        if task.list_id != collection.list_id:
            changes["list_id"] = collection.list_id
        due = (fields.due_date, fields.due_time)
        repeat: Repeat | None = None
        repeat_changed = False
        if task.assessment_id is None:
            if fields.title != task.title:
                changes["title"] = fields.title
            if due != (task.due_date, task.due_time):
                changes["due_date"], changes["due_time"] = due
            repeat = _repeat(fields)
            # Completing it hands the repeat on as it is; what the device says comes after.
            repeat_changed = not fields.completed and repeat != tasks.repeat_out(task.repeat_rule)
        elif fields.due_date is not None and due != (task.due_date, task.due_time):
            # The assessment's deadline is the task's due date (auto.py brings the task along).
            grading.update_assessment(
                self.ctx,
                AssessmentUpdateInput.model_validate(
                    {
                        "assessment_id": task.assessment_id,
                        "due_date": fields.due_date,
                        "due_time": fields.due_time,
                    }
                ),
            )
        reopened = task.completed_at is not None and not fields.completed
        if reopened:
            # Open first: only an open task takes a repeat.
            tasks.set_completed(self.ctx, task.id, False)
        if repeat_changed:
            # With the date, so a date moved past the old end date arrives with its new end.
            changes["repeat"] = repeat
        if changes:
            self._apply(task, changes)
        if fields.completed and task.completed_at is None:
            tasks.set_completed(self.ctx, task.id, True)

    def _apply(self, task: TasksItem, changes: dict[str, object]) -> None:
        """The device's changes; its repeat only if Semestra does not hold it elsewhere: an older
        copy of a task that already made its next one does not start the repeat over (M05 §11)."""
        try:
            tasks.update_task(
                self.ctx,
                TaskUpdateInput.model_validate({"task_id": task.id, **changes}),
            )
        except AppError as e:
            if e.code != "tasks.repeat_continues":
                raise
            rest = {k: v for k, v in changes.items() if k != "repeat"}
            if rest:
                tasks.update_task(
                    self.ctx,
                    TaskUpdateInput.model_validate({"task_id": task.id, **rest}),
                )

    def _remember(self, task_id: str, uid: str, name: str, kept: str) -> None:
        """Keeps the device's name, UID and text for the task (another task that had this name
        or UID in this Program gave it up: the device replaced it)."""
        stale = self.ctx.db.scalars(
            select(CaldavItem).where(
                CaldavItem.user_id == self.ctx.user_id,
                CaldavItem.program_id == self.program.id,
                CaldavItem.task_id != task_id,
                or_(CaldavItem.name == name, CaldavItem.uid == uid),
            )
        )
        for row in stale:
            self.ctx.db.delete(row)
        self.ctx.db.flush()
        row = self.ctx.db.get(CaldavItem, task_id)
        if row is None:
            row = CaldavItem(
                task_id=task_id,
                user_id=self.ctx.user_id,
                program_id=self.program.id,
                uid=uid,
                name=name,
                ical="",
            )
            self.ctx.db.add(row)
        row.uid, row.name, row.ical = uid, name, kept
        self.ctx.db.flush()

    def move(
        self,
        source: Collection,
        name: str,
        target: Collection,
        new_name: str,
        *,
        if_match: str | None,
        overwrite: bool,
    ) -> bool:
        """A device moving a task to another list (MOVE, RFC 4918 §9.9): only its list changes,
        so its course, links and the device's text stay. False when there is no such task."""
        item = self.item(source, name)
        if item is None:
            return False
        if if_match and if_match != "*" and item.etag not in _tags(if_match):
            raise PreconditionFailed
        there = self.item(target, new_name)
        if there is not None and there.task.id != item.task.id:
            # Replacing another task by moving onto it is not something lists do.
            raise PreconditionFailed if not overwrite else Forbidden
        if item.task.list_id != target.list_id:
            tasks.update_task(
                self.ctx,
                TaskUpdateInput.model_validate(
                    {"task_id": item.task.id, "list_id": target.list_id}
                ),
            )
        mapping = self.ctx.db.get(CaldavItem, item.task.id)
        if mapping is not None:
            mapping.name = new_name
        elif new_name != name:
            uid = item.task.id
            self._remember(item.task.id, uid, new_name, "")
        self.ctx.db.flush()
        return True

    def delete(self, collection: Collection, name: str, *, if_match: str | None) -> bool:
        """False when there is no such task here."""
        item = self.item(collection, name)
        if item is None:
            return False
        if if_match and if_match != "*" and item.etag not in _tags(if_match):
            raise PreconditionFailed
        try:
            tasks.delete_task(self.ctx, item.task.id)
        except AppError as e:
            # A task made from an assessment goes with the assessment.
            raise Forbidden from e
        return True

    def _repeating(self, collection: Collection, fields: vtodo.TodoFields) -> TasksItem | None:
        """The open repeating task in this list with the same title, which a finished copy
        written by the device belongs to."""
        rows = self._rows(collection)
        return next(
            (
                r
                for r in rows
                if r.repeat_rule is not None
                and r.completed_at is None
                and r.assessment_id is None
                and r.title == fields.title
            ),
            None,
        )

    def _course_named(self, title: str) -> str | None:
        """The course whose code the title names, like a task typed in the app (M05 §5)."""
        settings = tasks.program_settings(self.ctx, self.program.id)
        term_id = self.term_id()
        if not settings.smart_parsing or term_id is None:
            return None
        courses = academics.program_courses(self.ctx, self.program.id, term_id)
        return course_for_title(title, courses)


# A course code as typed: letters then digits, maybe a space between and a suffix ("APS105H1",
# "aps 105"), not inside a longer word (the same rule as the app's `parse.ts`).
_CODE = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]{2,}\s?\d{2,}[A-Za-z0-9]*(?![A-Za-z0-9])")


def _key(text: str) -> str:
    return "".join(ch for ch in text.lower() if ch.isalnum())


def course_for_title(title: str, courses: Sequence[Course]) -> str | None:
    """The first code in the title that is a course's whole code, or the start of exactly one
    course's code ("MAT135" names nothing when there are MAT135H1 and MAT135H5)."""
    coded = [(c.id, _key(c.code)) for c in courses if c.code and _key(c.code)]
    for found in _CODE.finditer(title):
        typed = _key(found.group())
        exact = [i for i, k in coded if k == typed]
        if exact:
            return exact[0]
        started = [i for i, k in coded if k.startswith(typed)]
        if len(started) == 1:
            return started[0]
    return None


def _tags(header: str) -> set[str]:
    return {t.strip().removeprefix("W/") for t in header.split(",")}


def _repeat(fields: vtodo.TodoFields) -> Repeat | None:
    """The reminder's repeat; none once its end date is past the due date (the repeat is over)."""
    if fields.repeat is None:
        return None
    until, due = fields.repeat.until, fields.due_date
    if until is not None and due is not None and until < due:
        return None
    rule = rules.rule_text(fields.repeat)
    return tasks.repeat_out(rule)
