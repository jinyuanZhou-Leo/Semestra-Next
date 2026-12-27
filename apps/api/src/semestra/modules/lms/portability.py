"""Export/import adapter for M13 (M09 §10), in the shape of `plugins_builtin/portability.py`.

Credentials are only in a backup the user asked to hold them (`_credentials`). A connection
that comes back without them needs the token entered again (`has_credentials` false, status
`error` with `lms.credentials_missing`); one that comes back with them counts as connected, and the
first sync finds out whether they still work. Bindings, links,
imported assignments (refs), the assignments mirror with the user's submissions and the
teacher's feedback (and what is held for assessments and to-dos, §3.2), materials,
announcements (with whether each was read) and the flags on them, calendar events, how each
area's list last read (`area_reads`: a backup without it reads the calendar again) and the
course total follow the id
map of Programs, courses, assessments, tasks and course files (the items the sync brought in).
Not exported is what the background sync keeps for itself (its change log, its conflicts, what
each area and single read last answered, the pages that only list others): the first sync after
an import finds them again; only the assignments the user ignored and the materials they deleted
are kept. Registered at the bottom with M13's `register_portability`.

Version 2 imports a platform item once (one ref per item); `_v1_to_v2` keeps the assessment's ref
where a version 1 backup (up to 1.15) has both an assessment and a to-do for the same item, as
migration 0035 did. Later changes kept version 2 (owner 2026-11-18): backups made before them are
read as their migrations changed the tables (`older_backups.py`).
"""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Protocol

from pydantic import BaseModel, ValidationError
from sqlalchemy import delete, select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError
from semestra.modules.lms.connection import calls
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAnnouncementFlag,
    LmsAssignment,
    LmsCalendarEvent,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsItemCheck,
    LmsMaterial,
    LmsProgramBinding,
    LmsSyncChange,
)
from semestra.modules.lms.providers import get_provider, sign_in_support
from semestra.modules.portability import ImportOptions, register_portability
from semestra.modules.portability.registry import OlderArchive, Secret

SCHEMA_VERSION = 2


def _v1_to_v2(payload: dict[str, Any], archive: OlderArchive) -> dict[str, Any]:
    del archive
    refs = [r for r in payload.get("refs") or [] if isinstance(r, dict)]

    def item(r: dict[str, Any]) -> tuple[Any, ...]:
        return (r.get("link_id"), r.get("external_kind"), r.get("external_id"))

    graded = {item(r) for r in refs if r.get("target_kind") == "assessment"}
    kept = [r for r in refs if r.get("target_kind") == "assessment" or item(r) not in graded]
    return {**payload, "refs": kept}


class Writer(Protocol):
    def write_json(self, obj: Any) -> None: ...


class ConnectionRow(BaseModel):
    id: str
    provider: str
    display_name: str
    config: dict[str, Any]
    account_name: str | None = None


class BindingRow(BaseModel):
    program_id: str
    connection_id: str


class LinkRow(BaseModel):
    id: str
    course_id: str
    program_id: str
    connection_id: str
    external_course_id: str
    external_code: str | None = None
    external_name: str | None = None
    external_term: str | None = None
    web_url: str | None = None
    sync_enabled: bool = True
    area_reads: dict[str, dict[str, str]] = {}
    total_score: float | None = None
    total_grade: str | None = None


class AssignmentRow(BaseModel):
    """A row of `lms_assignments`: a mirror row of a link, or held for an assessment or to-do.
    Backups made before the mirror (up to 2.4) had the imported ones' feedback only (`feedback`,
    read in by `older_backups._0072` as migration 0072 moved it)."""

    link_id: str | None = None
    held_for_kind: str | None = None
    held_for_id: str | None = None
    course_id: str
    provider: str
    external_id: str
    assignment: dict[str, Any]
    submission: dict[str, Any] | None = None
    quiz: dict[str, Any] | None = None
    seen_at: datetime | None = None


class RefRow(BaseModel):
    link_id: str
    external_id: str
    # None: a new item the user ignored (`dismissed_at`).
    target_kind: str | None = None
    target_id: str | None = None
    snapshot: dict[str, Any] = {}
    imported_at: datetime | None = None
    submitted_at: datetime | None = None
    dismissed_at: datetime | None = None


class MaterialRow(BaseModel):
    link_id: str
    kind: str
    external_id: str
    # `synced` or `dismissed` (the user deleted its item).
    state: str = "synced"
    state_at: datetime | None = None
    item_id: str | None = None
    title: str | None = None
    version: str | None = None
    name: str | None = None
    path: list[list[str]] | None = None
    # The folder the sync put its item in (M07's folder id).
    placed_folder_id: str | None = None
    links: list[list[str]] = []
    # Older backups have none: not seen only as an attachment.
    attached: bool = False
    imported_at: datetime | None = None


def _without_url(attachment: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in attachment.items() if k != "download_url"}


def _comment_without_urls(comment: dict[str, Any]) -> dict[str, Any]:
    files = comment.get("attachments") or []
    return comment | {"attachments": [{k: v for k, v in f.items() if k != "url"} for f in files]}


def _submission_without_urls(submission: dict[str, Any] | None) -> dict[str, Any] | None:
    """Download addresses open a file without signing in: not in a backup (the next sync
    brings them back)."""
    if submission is None:
        return None
    return submission | {
        "files": [_without_url(f) for f in submission.get("files") or []],
        "comments": [_comment_without_urls(c) for c in submission.get("comments") or []],
    }


class AnnouncementRow(BaseModel):
    link_id: str
    external_id: str
    title: str
    html: str | None = None
    author: str | None = None
    web_url: str | None = None
    posted_at: datetime | None = None
    updated_at: datetime | None = None
    attachments: list[dict[str, Any]] = []
    read_at: datetime | None = None
    # A 2.9.0 backup also has `changes_state`/`changes_error` (whether reading its date changes
    # failed): dropped, as that reading became a routine (M12 自动任务).


class AnnouncementFlagRow(BaseModel):
    course_id: str
    external_id: str
    flagged_at: datetime


class CalendarEventRow(BaseModel):
    link_id: str
    external_id: str
    title: str
    html: str | None = None
    location: str | None = None
    web_url: str | None = None
    start_at: datetime
    end_at: datetime | None = None
    all_day: bool = False
    all_day_date: date | None = None


class LmsPayload(BaseModel):
    schema_version: int = SCHEMA_VERSION
    connections: list[ConnectionRow] = []
    bindings: list[BindingRow] = []
    links: list[LinkRow] = []
    refs: list[RefRow] = []
    materials: list[MaterialRow] = []
    announcements: list[AnnouncementRow] = []
    # Not in a backup from before 2.10: none flagged.
    announcement_flags: list[AnnouncementFlagRow] = []
    # Left out of backups made before the sync kept them: the next sync reads them (M09 §4.8).
    calendar_events: list[CalendarEventRow] = []
    # Left out of backups made before the mirror: the next sync reads it.
    assignments: list[AssignmentRow] = []


@dataclass
class ImportReport:
    imported: dict[str, int]
    skipped: dict[str, int]


def export(ctx: SyncCtx, writer: Writer) -> None:
    uid = ctx.user_id
    conns = ctx.db.scalars(select(LmsConnection).where(LmsConnection.user_id == uid))
    binds = ctx.db.scalars(select(LmsProgramBinding).where(LmsProgramBinding.user_id == uid))
    links = list(ctx.db.scalars(select(LmsCourseLink).where(LmsCourseLink.user_id == uid)))
    refs = ctx.db.scalars(
        select(LmsImportedRef).where(
            LmsImportedRef.user_id == uid,
            LmsImportedRef.target_id.is_not(None) | LmsImportedRef.dismissed_at.is_not(None),
        )
    )
    assignments = ctx.db.scalars(select(LmsAssignment).where(LmsAssignment.user_id == uid))
    materials = ctx.db.scalars(
        select(LmsMaterial).where(
            LmsMaterial.user_id == uid,
            LmsMaterial.state.in_(("synced", "dismissed")),
        )
    )
    posts = ctx.db.scalars(select(LmsAnnouncement).where(LmsAnnouncement.user_id == uid))
    flags = ctx.db.scalars(select(LmsAnnouncementFlag).where(LmsAnnouncementFlag.user_id == uid))
    events = ctx.db.scalars(select(LmsCalendarEvent).where(LmsCalendarEvent.user_id == uid))
    writer.write_json(
        LmsPayload(
            connections=[
                ConnectionRow(
                    id=c.id,
                    provider=c.provider,
                    display_name=c.display_name,
                    config=c.config_json,
                    account_name=c.account_name,
                )
                for c in conns
            ],
            bindings=[
                BindingRow(program_id=b.program_id, connection_id=b.connection_id) for b in binds
            ],
            links=[
                LinkRow.model_validate({k: getattr(li, k) for k in LinkRow.model_fields})
                for li in links
            ],
            refs=[
                RefRow.model_validate({k: getattr(r, k) for k in RefRow.model_fields}) for r in refs
            ],
            materials=[
                MaterialRow.model_validate({k: getattr(r, k) for k in MaterialRow.model_fields})
                for r in materials
            ],
            announcements=[
                AnnouncementRow.model_validate(
                    {k: getattr(r, k) for k in AnnouncementRow.model_fields}
                    # A download address opens the file without signing in: not in a backup
                    # (the next sync brings it back).
                    | {"attachments": [_without_url(x) for x in r.attachments]}
                )
                for r in posts
            ],
            announcement_flags=[
                AnnouncementFlagRow(
                    course_id=f.course_id, external_id=f.external_id, flagged_at=f.flagged_at
                )
                for f in flags
            ],
            calendar_events=[
                CalendarEventRow.model_validate(
                    {k: getattr(e, k) for k in CalendarEventRow.model_fields}
                )
                for e in events
            ],
            assignments=[
                AssignmentRow.model_validate(
                    {k: getattr(a, k) for k in AssignmentRow.model_fields}
                    | {"submission": _submission_without_urls(a.submission)}
                )
                for a in assignments
            ],
        ).model_dump(mode="json")
    )


def _goes_to(provider: str, config: dict[str, Any]) -> dict[str, Any]:
    return {"provider": provider, "config": config}


def _credentials(ctx: SyncCtx) -> dict[str, Secret]:
    out: dict[str, Secret] = {}
    for row in ctx.db.scalars(select(LmsConnection).where(LmsConnection.user_id == ctx.user_id)):
        try:
            secret = calls.plain(calls.bound(ctx, row).creds)
        except AppError, ValidationError:  # none, or not readable with this server's key
            continue
        out[row.id] = Secret(value=secret, goes_to=_goes_to(row.provider, row.config_json))
    return out


def _restore_credentials(ctx: SyncCtx, row: LmsConnection, secret: str) -> None:
    try:
        provider = get_provider(row.provider)
        creds = provider.credentials_model.model_validate_json(secret)
    except AppError, ValidationError:
        return
    support = sign_in_support(provider)
    if (
        support is not None
        and support.can_refresh(creds)
        and not support.sign_in_enabled(ctx.settings)
    ):
        # This server never renews a sign-in (`calls.fresh`): it would stop working within the
        # hour, and dropping it then would end it where the backup came from too.
        return
    row.credentials_encrypted = calls.seal(ctx, creds)
    row.credentials_hint_json = provider.mask_credentials(creds)
    row.status, row.last_error_code = "connected", None


def import_(
    ctx: SyncCtx, payload: dict[str, Any], id_map: Mapping[str, str], options: ImportOptions
) -> ImportReport:
    """Adds the archive's connections and, where their Programs, courses
    and targets came along (`id_map`), the bindings, links and imported refs."""
    data = LmsPayload.model_validate(payload)
    report = ImportReport(
        {
            "connections": 0,
            "bindings": 0,
            "links": 0,
            "refs": 0,
            "materials": 0,
            "announcements": 0,
            "announcement_flags": 0,
            "calendar_events": 0,
            "assignments": 0,
        },
        {},
    )
    connections: dict[str, str] = {}
    for c in data.connections:
        row = LmsConnection(
            id=new_id(),
            user_id=ctx.user_id,
            provider=c.provider,
            display_name=c.display_name,
            config_json=c.config,
            credentials_encrypted=None,
            credentials_hint_json={},
            account_name=c.account_name,
            status="error",
            last_error_code="lms.credentials_missing",
            created_at=ctx.now,
            updated_at=ctx.now,
        )
        if (secret := options.credential("lms", c.id, _goes_to(c.provider, c.config))) is not None:
            _restore_credentials(ctx, row, secret)
        ctx.db.add(row)
        connections[c.id] = row.id
        report.imported["connections"] += 1

    # Rows whose Program was left out on purpose are dropped silently, not reported as skipped.
    excluded: set[str] = getattr(id_map, "excluded", set())

    def skip(kind: str, *archive_ids: str) -> None:
        if any(i in excluded for i in archive_ids):
            return
        report.skipped[kind] = report.skipped.get(kind, 0) + 1

    for b in data.bindings:
        program_id = id_map.get(b.program_id)
        if program_id is None or b.connection_id not in connections:
            skip("bindings", b.program_id)
            continue
        ctx.db.add(
            LmsProgramBinding(
                program_id=program_id,
                user_id=ctx.user_id,
                connection_id=connections[b.connection_id],
                created_at=ctx.now,
                updated_at=ctx.now,
            )
        )
        report.imported["bindings"] += 1
    links: dict[str, str] = {}
    for li in data.links:
        course_id, program_id = id_map.get(li.course_id), id_map.get(li.program_id)
        if course_id is None or program_id is None or li.connection_id not in connections:
            skip("links", li.course_id, li.program_id)
            continue
        row = LmsCourseLink(
            id=new_id(),
            user_id=ctx.user_id,
            course_id=course_id,
            program_id=program_id,
            connection_id=connections[li.connection_id],
            external_course_id=li.external_course_id,
            external_code=li.external_code,
            external_name=li.external_name,
            external_term=li.external_term,
            web_url=li.web_url,
            sync_enabled=li.sync_enabled,
            area_reads=li.area_reads,
            total_score=li.total_score,
            total_grade=li.total_grade,
            created_at=ctx.now,
            updated_at=ctx.now,
        )
        ctx.db.add(row)
        links[li.id] = row.id
        report.imported["links"] += 1
    # The unit of work orders inserts by class name, not by foreign key: the links go in before
    # the rows that point at them.
    ctx.db.flush()

    def mapped(kind: str, link_id: str, target_id: str | None) -> tuple[str, str | None] | None:
        """The new link and target of a row, or None (reported skipped) when either did not
        come along."""
        new_target = id_map.get(target_id) if target_id is not None else None
        if link_id in links and (new_target is not None or target_id is None):
            return links[link_id], new_target
        link = next((li for li in data.links if li.id == link_id), None)
        skip(kind, target_id or "", *((link.course_id, link.program_id) if link else ()))
        return None

    for r in data.refs:
        if (got := mapped("refs", r.link_id, r.target_id)) is None:
            continue
        link_id, target_id = got
        ref = LmsImportedRef(
            user_id=ctx.user_id,
            link_id=link_id,
            external_id=r.external_id,
            target_kind=r.target_kind,
            target_id=target_id,
            snapshot=r.snapshot,
            imported_at=r.imported_at,
            submitted_at=r.submitted_at,
            dismissed_at=r.dismissed_at,
        )
        ctx.db.add(ref)
        report.imported["refs"] += 1
    for a in data.assignments:
        course_id = id_map.get(a.course_id)
        if a.link_id is not None:
            if (got := mapped("assignments", a.link_id, None)) is None or course_id is None:
                continue
            link_id, held = got[0], None
        else:
            held = id_map.get(a.held_for_id) if a.held_for_id else None
            if held is None or course_id is None:
                skip("assignments", a.held_for_id or "", a.course_id)
                continue
            link_id = None
        ctx.db.add(
            LmsAssignment(
                **a.model_dump(exclude={"link_id", "held_for_id", "course_id"}),
                user_id=ctx.user_id,
                link_id=link_id,
                held_for_id=held,
                course_id=course_id,
            )
        )
        report.imported["assignments"] += 1
    for r in data.materials:
        if (got := mapped("materials", r.link_id, r.item_id)) is None:
            continue
        link_id, item_id = got
        ctx.db.add(
            LmsMaterial(
                **r.model_dump(exclude={"link_id", "item_id", "placed_folder_id"}),
                user_id=ctx.user_id,
                link_id=link_id,
                item_id=item_id,
                placed_folder_id=id_map.get(r.placed_folder_id) if r.placed_folder_id else None,
            )
        )
        report.imported["materials"] += 1
    for r in data.announcements:
        if (got := mapped("announcements", r.link_id, None)) is None:
            continue
        ctx.db.add(
            LmsAnnouncement(
                **r.model_dump(exclude={"link_id"}), user_id=ctx.user_id, link_id=got[0]
            )
        )
        report.imported["announcements"] += 1
    for f in data.announcement_flags:
        if (course_id := id_map.get(f.course_id)) is None:
            skip("announcement_flags", f.course_id)
            continue
        ctx.db.add(
            LmsAnnouncementFlag(
                user_id=ctx.user_id,
                course_id=course_id,
                external_id=f.external_id,
                flagged_at=f.flagged_at,
            )
        )
        report.imported["announcement_flags"] += 1
    for r in data.calendar_events:
        if (got := mapped("calendar_events", r.link_id, None)) is None:
            continue
        ctx.db.add(
            LmsCalendarEvent(
                **r.model_dump(exclude={"link_id"}), user_id=ctx.user_id, link_id=got[0]
            )
        )
        report.imported["calendar_events"] += 1
    ctx.db.flush()
    return report


def preview(payload: dict[str, Any]) -> dict[str, int]:
    data = LmsPayload.model_validate(payload)
    return {
        "connections": len(data.connections),
        "bindings": len(data.bindings),
        "links": len(data.links),
        "refs": len(data.refs),
        "materials": len(data.materials),
        "announcements": len(data.announcements),
        "announcement_flags": len(data.announcement_flags),
        "calendar_events": len(data.calendar_events),
        "assignments": len(data.assignments),
    }


def purge(ctx: SyncCtx) -> None:
    uid = ctx.user_id
    for model in (
        LmsSyncChange,
        LmsAssignment,
        LmsImportedRef,
        LmsItemCheck,
        LmsMaterial,
        LmsAnnouncement,
        LmsAnnouncementFlag,
        LmsCalendarEvent,
        LmsCourseLink,
        LmsProgramBinding,
        LmsConnection,
    ):
        ctx.db.execute(delete(model).where(model.user_id == uid))


register_portability(
    module="lms",
    schema_version=SCHEMA_VERSION,
    upgrades={1: _v1_to_v2},
    depends_on=("academics", "grading", "tasks", "schedule", "files"),
    export=export,
    import_=import_,
    preview=preview,
    purge=purge,
    credentials=_credentials,
    tables=(
        LmsConnection.__tablename__,
        LmsProgramBinding.__tablename__,
        LmsCourseLink.__tablename__,
        LmsImportedRef.__tablename__,
        LmsAssignment.__tablename__,
        LmsMaterial.__tablename__,
        LmsItemCheck.__tablename__,
        LmsAnnouncement.__tablename__,
        LmsAnnouncementFlag.__tablename__,
        LmsCalendarEvent.__tablename__,
        LmsSyncChange.__tablename__,
    ),
)
