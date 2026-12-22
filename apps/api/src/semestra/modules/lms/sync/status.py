"""What the app shows about a Program's sync (M09 §4.4): the status line, its panel and the
reminders. Read from the database only, so it answers at once while courses sync."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, func, select, update

from semestra.core.context import SyncCtx
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsCourse
from semestra.modules.files import sources
from semestra.modules.files.models import FilesItem
from semestra.modules.lms import announcement_changes, rules
from semestra.modules.lms.assignment_answers import toggleable
from semestra.modules.lms.assignment_fields import FIELDS, differences, local_values
from semestra.modules.lms.connection import calls, link_rows
from semestra.modules.lms.models import (
    LmsAssignment,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsMaterial,
    LmsSyncChange,
    MaterialChange,
)
from semestra.modules.lms.providers.base import get_provider
from semestra.modules.lms.schemas.sync import (
    SyncAnnouncement,
    SyncChange,
    SyncConflict,
    SyncDifference,
    SyncField,
    SyncItem,
    SyncItemKind,
    SyncMaterialChange,
    SyncProblem,
    SyncProblemItem,
    SyncRemovedMaterial,
    SyncRound,
    SyncStatus,
    SyncSummary,
    SyncUnreadable,
)
from semestra.modules.lms.settings import account, materials_of
from semestra.modules.lms.sync import schedule
from semestra.modules.lms.sync import state as sync_state
from semestra.modules.lms.sync.courses import syncable_links
from semestra.modules.lms.sync.stages import assignments as assignments_stage

# How long the panel lists what the sync changed (and the user can put it back).
CHANGES_KEPT = timedelta(days=14)
RECENT_MAX = 50


def _due(raw: str | None) -> datetime | None:
    return datetime.fromisoformat(raw) if raw else None


@dataclass
class _Program:
    """The Program's bound connection and its links, read once for the status or its summary."""

    connection: LmsConnection
    error: str | None
    # The links the sync visits (`courses.syncable_links`), and all of them by id.
    links: list[LmsCourseLink]
    by_link: dict[str, LmsCourseLink]
    courses: dict[str, AcademicsCourse]

    @property
    def paused(self) -> set[str]:
        return {li.id for li in self.by_link.values() if not li.sync_enabled}

    @property
    def active(self) -> list[LmsCourseLink]:
        return [li for li in self.by_link.values() if li.sync_enabled]

    def label(self, course_id: str) -> str:
        return _course_label(self.courses.get(course_id))


def _program(ctx: SyncCtx, program_id: str) -> _Program | None:
    """None when the Program has no connection."""
    binding = link_rows.binding_row(ctx, program_id)
    if binding is None:
        return None
    connection = calls.get_connection_row(ctx, binding.connection_id)
    error = None
    if not connection.credentials_encrypted:
        error = "lms.credentials_missing"
    elif connection.status == "error":
        error = connection.last_error_code
    by_link = {li.id: li for li in link_rows.program_links(ctx, program_id)}
    courses = {
        c.id: c for c in academics.courses_by_id(ctx, [li.course_id for li in by_link.values()])
    }
    return _Program(connection, error, syncable_links(ctx, program_id), by_link, courses)


def _head(ctx: SyncCtx, p: _Program) -> dict[str, Any]:
    """What the status and its summary both tell: the connection, how far the sync is."""
    synced = [li.synced_at for li in p.links]
    busy = schedule.syncing_courses(ctx, [li.course_id for li in p.links])
    round_ = schedule.sync_round(ctx, [li.course_id for li in p.links])
    return {
        "provider": p.connection.provider,
        "connection_error": p.error,
        "courses": len(p.links),
        "synced_at": None if not synced or None in synced else min(s for s in synced if s),
        "syncing": bool(busy),
        "round": SyncRound(done=round_[0], total=round_[1]) if round_ else None,
        **_calendars(list(p.by_link.values()), p.connection.provider, p.error),
    }


def _refs(ctx: SyncCtx, p: _Program) -> list[LmsImportedRef]:
    """The imported refs of the courses that sync."""
    paused = p.paused
    refs = ctx.db.scalars(
        select(LmsImportedRef).where(
            LmsImportedRef.user_id == ctx.user_id,
            LmsImportedRef.link_id.in_(list(p.by_link)),
        )
    )
    return [r for r in refs if r.link_id not in paused]


def _new(
    ctx: SyncCtx, p: _Program, refs: Sequence[LmsImportedRef]
) -> list[tuple[LmsAssignment, bool]]:
    """The new assignments (table 3e), from the mirror: each with whether the user ignored it
    (it would be new otherwise)."""
    by_ext = {(r.link_id, r.external_id): r for r in refs}
    out: list[tuple[LmsAssignment, bool]] = []
    for row in _mirror(ctx, [li.id for li in p.active]):
        assert row.link_id is not None
        ref = by_ext.get((row.link_id, row.external_id))
        if ref is not None and ref.target_id is not None:
            continue
        if not rules.is_new(
            row.assignment, row.submission, imported=False, dismissed=False, now=ctx.now
        ):
            continue
        out.append((row, ref is not None and ref.dismissed_at is not None))
    return out


def _asked(ref: LmsImportedRef) -> list[SyncField]:
    """The fields of an imported item the sync asks about, in the order the panel lists them."""
    return [name for name in FIELDS[ref.target_kind or "task"] if name in ref.conflicts]


def summary(ctx: SyncCtx, program_id: str) -> SyncSummary:
    """The status line's part of `status`: counts, without the lists."""
    academics.get_program_row(ctx, program_id)  # owned, or not found
    p = _program(ctx, program_id)
    if p is None:
        return SyncSummary(
            program_id=program_id,
            provider=None,
            connection_error=None,
            courses=0,
            synced_at=None,
            syncing=False,
            waiting=0,
            problem_courses=[],
            stale_courses=0,
            calendar_waiting=0,
            calendar_unreadable=0,
        )
    refs = _refs(ctx, p)
    waiting = sum(1 for _, ignored in _new(ctx, p, refs) if not ignored)
    for ref in refs:
        if ref.target_id is None:
            continue
        if ref.removed_at is not None:
            waiting += 1
        elif ref.conflicts:
            waiting += len(_asked(ref))
    waiting += len(announcement_changes.waiting(ctx, program_id))
    syncs = sync_state.course_syncs(ctx, p.active, {li.id for li in p.links}).values()
    return SyncSummary(
        program_id=program_id,
        **_head(ctx, p),
        waiting=waiting,
        problem_courses=sorted({p.label(c.link.course_id) for c in syncs if c.problems}),
        stale_courses=sum(1 for c in syncs if c.parts or c.items),
    )


def status(ctx: SyncCtx, program_id: str) -> SyncStatus:
    program = academics.get_program_row(ctx, program_id)
    cfg = account(ctx)
    empty = SyncStatus(
        program_id=program_id,
        provider=None,
        connection_name=None,
        connection_error=None,
        every=cfg.sync_every,
        courses=0,
        synced_at=None,
        syncing=False,
        pending=[],
        announcements=[],
        ignored=[],
        recent=[],
        different=[],
        materials=[],
        removed_materials=[],
        removed_count=0,
        unreadable=[],
        problems=[],
        calendar_waiting=0,
        calendar_unreadable=0,
    )
    p = _program(ctx, program_id)
    if p is None:
        return empty
    by_link, label = p.by_link, p.label
    refs = _refs(ctx, p)
    tz = ZoneInfo(program.timezone)
    imported = [r for r in refs if r.target_id is not None and r.removed_at is None]
    local = local_values(ctx, imported)
    pending: list[SyncItem] = []
    ignored: list[SyncItem] = []
    # New assignments (table 3e) come from the mirror, by mirror row id; so do the ignored ones.
    for row, dismissed in _new(ctx, p, refs):
        assert row.link_id is not None
        course_id = by_link[row.link_id].course_id
        (ignored if dismissed else pending).append(
            SyncItem(
                id=row.id,
                course_id=course_id,
                course=label(course_id),
                kind="new",
                external_id=row.external_id,
                title=str(row.assignment.get("name") or ""),
                due_at=_due(row.assignment.get("due_at")),
            )
        )
    for ref in refs:
        course_id = by_link[ref.link_id].course_id

        def item(
            kind: SyncItemKind, ref: LmsImportedRef = ref, course_id: str = course_id
        ) -> SyncItem:
            return SyncItem(
                id=ref.id,
                course_id=course_id,
                course=label(course_id),
                kind=kind,
                external_id=ref.external_id,
                title=str(ref.snapshot.get("title") or ""),
                due_at=_due(ref.snapshot.get("due_at")),
            )

        if ref.target_id is None:
            continue
        if ref.removed_at is not None:
            pending.append(item("removed"))
        elif ref.conflicts:
            mine = local.get(ref.id, {})
            asked = item("conflict")
            asked.conflicts = [
                SyncConflict(
                    field=name,
                    mine=mine.get(name),
                    platform=ref.conflicts[name]["value"],
                    edited=ref.conflicts[name].get("edited", True),
                    refused=ref.conflicts[name].get("refused"),
                )
                for name in _asked(ref)
            ]
            pending.append(asked)
    order = {"conflict": 0, "removed": 1, "new": 2}
    pending.sort(
        key=lambda i: (order[i.kind], i.due_at or datetime.max.replace(tzinfo=ctx.now.tzinfo))
    )
    rows = (
        ctx.db.execute(
            select(LmsSyncChange, LmsImportedRef)
            .join(LmsImportedRef, LmsImportedRef.id == LmsSyncChange.ref_id)
            .where(
                LmsSyncChange.user_id == ctx.user_id,
                LmsImportedRef.link_id.in_(list(by_link)),
                LmsSyncChange.at >= ctx.now - CHANGES_KEPT,
            )
            .order_by(LmsSyncChange.at.desc())
            .limit(RECENT_MAX)
        )
    ).all()
    can_toggle = toggleable(ctx, [(change, ref) for change, ref in rows])
    # A field whose change was put back is offered there ("redo"), not again as different.
    put_back = {
        (ref.id, change.field)
        for change, ref in rows
        if change.reverted_at is not None and change.id in can_toggle
    }
    different = sorted(
        (
            SyncDifference(
                id=ref.id,
                course_id=by_link[ref.link_id].course_id,
                course=label(by_link[ref.link_id].course_id),
                title=str(ref.snapshot.get("title") or ""),
                field=d.field,
                mine=d.mine,
                platform=d.platform,
                out_of_range=d.out_of_range,
                target_kind="assessment" if ref.target_kind == "assessment" else "task",
                target_id=str(ref.target_id),
            )
            for ref in imported
            if ref.id in local
            for d in differences(ref, local[ref.id], tz)
            if (ref.id, d.field) not in put_back
        ),
        key=lambda d: (d.course, d.title.casefold(), d.field),
    )
    recent = [
        SyncChange(
            id=change.id,
            kind="feedback" if change.field == assignments_stage.FEEDBACK else "field",
            course_id=by_link[ref.link_id].course_id,
            course=label(by_link[ref.link_id].course_id),
            title=str(ref.snapshot.get("title") or ""),
            field=change.field,
            old=change.old,
            new=change.new,
            at=change.at,
            reverted=change.reverted_at is not None,
            toggleable=change.id in can_toggle,
            target_kind="assessment" if ref.target_kind == "assessment" else "task",
            target_id=str(ref.target_id),
            external_id=ref.external_id,
        )
        for change, ref in rows
        if ref.target_id is not None
    ]
    materials, removed, removed_count = _materials(ctx, p.active, label)
    unreadable, problems = _not_updated(ctx, p.active, {li.id for li in p.links}, label)
    return empty.model_copy(
        update={
            **_head(ctx, p),
            "connection_name": p.connection.display_name,
            "pending": pending,
            "announcements": _announcements(ctx, program_id),
            "ignored": ignored,
            "recent": recent,
            "different": different,
            "materials": materials,
            "removed_materials": removed,
            "removed_count": removed_count,
            "unreadable": unreadable,
            "problems": problems,
        }
    )


def _course_label(course: AcademicsCourse | None) -> str:
    return (course.alias or course.code or course.title) if course is not None else ""


def _announcements(ctx: SyncCtx, program_id: str) -> list[SyncAnnouncement]:
    """The imports of announcements' changes waiting for review (M09 §4.7): each stays until the
    user goes through it (or it is 30 days old, as any import, M08), also once its course no
    longer syncs (they change the user's own objects, not the platform's); unbinding the Program
    discards them."""
    rows = announcement_changes.waiting(ctx, program_id)
    # Named by their course itself: one no longer linked is not among the links' courses.
    ids = [str(row.target.get("course_id") or "") for row in rows]
    courses = {c.id: c for c in academics.courses_by_id(ctx, ids)}
    out: list[SyncAnnouncement] = []
    for row, course_id in zip(rows, ids, strict=True):
        meta = row.meta.get("announcement") or {}
        out.append(
            SyncAnnouncement(
                session_id=row.id,
                course_id=course_id,
                course=_course_label(courses.get(course_id)),
                title=str(meta.get("title") or ""),
                posted_at=_due(meta.get("posted_at")),
                changes=row.items,
            )
        )
    return out


def _calendars(links: list[LmsCourseLink], provider: str, error: str | None) -> dict[str, int]:
    """How many courses' calendars were never read yet, or never could be (M09 §4.8): courses
    that sync, on a platform with calendars and a connection that works (the status line tells
    of a broken one)."""
    if error is not None or "calendar" not in get_provider(provider).features:
        return {"calendar_waiting": 0, "calendar_unreadable": 0}
    states = [rules.calendar_read(li.area_reads.get("calendar")) for li in links if li.sync_enabled]
    return {
        "calendar_waiting": states.count("waiting"),
        "calendar_unreadable": states.count("unreadable"),
    }


@dataclass(frozen=True)
class MaterialNews:
    """What the sync lately did to a course material (`LmsMaterial.change`), with the course
    file it is now (none when it is gone, or the user deleted it since)."""

    material: LmsMaterial
    change: MaterialChange
    course_id: str
    item: FilesItem | None


def material_changes(
    ctx: SyncCtx, links: Sequence[LmsCourseLink], since: datetime, limit: int | None = None
) -> list[MaterialNews]:
    """The materials of these linked courses the sync changed since then, newest first: the
    sync panel's recent updates and the assistant's activity read this."""
    course_of = {li.id: li.course_id for li in links}
    if not course_of:
        return []
    changed = list(
        ctx.db.scalars(
            select(LmsMaterial)
            .where(
                LmsMaterial.user_id == ctx.user_id,
                LmsMaterial.link_id.in_(list(course_of)),
                LmsMaterial.change.is_not(None),
                LmsMaterial.changed_at >= since,
            )
            .order_by(LmsMaterial.changed_at.desc())
            .limit(limit)
        )
    )
    items = {
        r.id: r
        for r in sources.find_items(
            ctx, [m.item_id for m in changed if m.item_id and m.change != "gone"]
        )
    }
    return [
        MaterialNews(
            material=m,
            change=m.change,
            course_id=course_of[m.link_id],
            item=items.get(m.item_id or "") if m.change != "gone" else None,
        )
        for m in changed
        if m.change is not None
    ]


def _materials(
    ctx: SyncCtx, links: list[LmsCourseLink], label: Callable[[str], str]
) -> tuple[list[SyncMaterialChange], list[SyncRemovedMaterial], int]:
    """What the platform did lately to the courses' materials, and those the user deleted (the
    newest `RECENT_MAX`, and how many) where the course's materials sync, so they can come back."""
    course_of = {li.id: li.course_id for li in links}
    changed = material_changes(ctx, links, ctx.now - CHANGES_KEPT, RECENT_MAX)
    settings = materials_of(ctx, [li.course_id for li in links])
    syncing = [li.id for li in links if settings[li.course_id].sync]
    dismissed = (
        LmsMaterial.user_id == ctx.user_id,
        LmsMaterial.link_id.in_(syncing),
        LmsMaterial.state == "dismissed",
    )
    removed_count = ctx.db.scalar(select(func.count()).where(*dismissed)) or 0
    removed_rows = ctx.db.scalars(
        select(LmsMaterial)
        .where(*dismissed)
        .order_by(LmsMaterial.state_at.desc())
        .limit(RECENT_MAX)
    )
    folders = sources.folder_names(
        ctx, list({c.item.folder_id for c in changed if c.item and c.item.folder_id})
    )
    recent: list[SyncMaterialChange] = []
    for c in changed:
        m, row, course_id = c.material, c.item, c.course_id
        recent.append(
            SyncMaterialChange(
                id=m.id,
                course_id=course_id,
                course=label(course_id),
                title=m.title or "",
                change=c.change,
                at=m.changed_at or ctx.now,
                item_id=row.id if row is not None else None,
                folder_id=row.folder_id if row is not None else None,
                folder=folders.get(row.folder_id or "") if row is not None else None,
            )
        )
    removed = [
        SyncRemovedMaterial(
            id=m.id,
            course_id=course_of[m.link_id],
            course=label(course_of[m.link_id]),
            title=m.title or m.name or "",
            at=m.state_at or ctx.now,
        )
        for m in removed_rows
    ]
    return recent, removed, removed_count


def _mirror(ctx: SyncCtx, link_ids: Sequence[str]) -> list[LmsAssignment]:
    if not link_ids:
        return []
    return list(
        ctx.db.scalars(
            select(LmsAssignment).where(
                LmsAssignment.user_id == ctx.user_id, LmsAssignment.link_id.in_(list(link_ids))
            )
        )
    )


def _not_updated(
    ctx: SyncCtx, links: list[LmsCourseLink], visited: set[str], label: Callable[[str], str]
) -> tuple[list[SyncUnreadable], list[SyncProblem]]:
    """What the courses' last sync left not updated (M09 表 5c, `state.py`): the platform's
    side ("Not syncing for now", rows 5-9) and Semestra's own problems (rows 2-4), by course."""
    unreadable: list[SyncUnreadable] = []
    problems: list[SyncProblem] = []
    for c in (sync_state.course_syncs(ctx, links, visited)).values():
        course_id = c.link.course_id
        course = label(course_id)
        problems += [
            SyncProblem(
                course_id=course_id,
                course=course,
                stage=p.stage,
                ended=p.ended,
                code=p.code,
                request_id=p.request_id,
                items=[
                    SyncProblemItem(
                        kind=str(i.get("kind") or ""),
                        external_id=str(i.get("external_id") or ""),
                        title=i.get("title"),
                    )
                    for i in p.items
                ],
                reads=p.reads,
            )
            for p in c.problems
        ]
        unreadable += [
            SyncUnreadable(
                kind="parts",
                course_id=course_id,
                course=course,
                parts=g.parts,
                code=g.code,
                params=g.params,
                since=g.since,
            )
            for g in c.parts
        ]
        unreadable += [
            SyncUnreadable(
                kind="area",
                course_id=course_id,
                course=course,
                area=a.area,
                count=a.count,
                since=a.since,
            )
            for a in c.areas
        ]
        for i in c.items:
            if i.material is not None:
                m, row = i.material, i.file
                unreadable.append(
                    SyncUnreadable(
                        kind="material",
                        id=m.id,
                        course_id=course_id,
                        course=course,
                        area=i.area,
                        title=m.title or m.name or "",
                        code=i.code,
                        params=i.params,
                        since=i.since,
                        item_id=row.id if row is not None else None,
                        removable=i.removable,
                    )
                )
            elif i.ref is not None:
                ref = i.ref
                unreadable.append(
                    SyncUnreadable(
                        kind="assignment",
                        id=ref.id,
                        course_id=course_id,
                        course=course,
                        area=i.area,
                        title=str(ref.snapshot.get("title") or ""),
                        code=i.code,
                        params=i.params,
                        since=i.since,
                        item_id=ref.target_id,
                        external_id=ref.external_id,
                    )
                )
    order = {k: n for n, k in enumerate(("parts", "area", "assignment", "material"))}
    unreadable.sort(key=lambda u: (u.course, order[u.kind], (u.title or "").casefold()))
    problems.sort(key=lambda p: (p.course, not p.ended, p.stage))
    return unreadable, problems


def forget_old_changes(ctx: SyncCtx) -> None:
    """The change log keeps `CHANGES_KEPT`; so do the materials' last changes."""
    old = ctx.now - CHANGES_KEPT
    ctx.db.execute(delete(LmsSyncChange).where(LmsSyncChange.at < old))
    ctx.db.execute(
        update(LmsMaterial).where(LmsMaterial.changed_at < old).values(change=None, changed_at=None)
    )
