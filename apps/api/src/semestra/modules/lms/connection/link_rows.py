"""The stored links: which connection a Program uses and which platform course each course is
(M09 §3), found, made, refreshed and removed. How the app shows them, with their sync state, is
`course_links.py`.
"""

from collections.abc import Sequence
from typing import Any
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import delete, select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.lms import assignment_refs
from semestra.modules.lms.connection import cache, calls
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAssignment,
    LmsCalendarEvent,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsItemCheck,
    LmsMaterial,
    LmsProgramBinding,
)
from semestra.modules.lms.providers import (
    get_provider,
)
from semestra.modules.lms.schemas.dto import (
    LmsCourse,
    LmsFeature,
)
from semestra.modules.lms.schemas.io import (
    ExternalCourse,
    ExternalCourseList,
)
from semestra.modules.lms.suggest import CourseCode, matching_courses, suggest_links

log = structlog.get_logger()


def binding_row(ctx: SyncCtx, program_id: str) -> LmsProgramBinding | None:
    row = ctx.db.get(LmsProgramBinding, program_id)
    return row if row is not None and row.user_id == ctx.user_id else None


def program_connection(ctx: SyncCtx, program_id: str) -> LmsConnection:
    """The Program's bound connection, or `lms.program_not_configured`."""
    row = binding_row(ctx, program_id)
    if row is None:
        raise lms_error("lms.program_not_configured")
    return calls.get_connection_row(ctx, row.connection_id)


def provider_features(kind: str) -> list[LmsFeature]:
    """What a provider supports; nothing when it is no longer installed."""
    try:
        return sorted(get_provider(kind).features)
    except AppError:
        return []


def program_links(ctx: SyncCtx, program_id: str) -> list[LmsCourseLink]:
    return list(
        ctx.db.scalars(
            select(LmsCourseLink).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id
            )
        )
    )


def term_links(ctx: SyncCtx, term_id: str) -> list[LmsCourseLink]:
    """The links of a term's courses."""
    term = academics.get_term_row(ctx, term_id)
    links = program_links(ctx, term.program_id)
    in_term = set(academics.term_course_ids(ctx, term_id))
    return [li for li in links if li.course_id in in_term]


def linked_course_ids(ctx: SyncCtx, course_ids: list[str]) -> set[str]:
    """Which of the courses are linked (academics' `sources` of a course: `lms`)."""
    rows = ctx.db.scalars(
        select(LmsCourseLink.course_id).where(
            LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id.in_(course_ids)
        )
    )
    return set(rows)


def link_row(ctx: SyncCtx, course_id: str) -> LmsCourseLink | None:
    return ctx.db.scalar(
        select(LmsCourseLink).where(
            LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id == course_id
        )
    )


def require_link(ctx: SyncCtx, course_id: str) -> tuple[LmsCourseLink, calls.Bound]:
    academics.get_course_row(ctx, course_id)
    link = link_row(ctx, course_id)
    if link is None:
        raise lms_error("lms.course_not_linked")
    return link, calls.bound(ctx, calls.get_connection_row(ctx, link.connection_id))


async def external_courses(
    ctx: Ctx, program_id: str, *, include_past: bool, refresh: bool = False
) -> ExternalCourseList:
    program, connection = await ctx.run(_program_and_connection, program_id)
    b = calls.bound(ctx, connection)
    calls.require_feature(b, "courses")
    data, truncated = await calls.cached(
        ctx,
        b,
        "courses",
        {"include_past": include_past},
        lambda i: b.provider.list_courses(i, b.cfg, b.creds, include_past=include_past),
        refresh=refresh,
    )
    links, titles, program_courses = await ctx.run(_linked_titles, program)
    listed = [LmsCourse.model_validate(course) for course in data]
    linked_ids = {li.course_id for li in links.values()}
    unlinked = [c for c in program_courses if c.id not in linked_ids]
    suggested = suggest_links(unlinked, listed, set(links), ZoneInfo(program.timezone))
    items = []
    for course in listed:
        link = links.get(course.external_id)
        items.append(
            ExternalCourse.model_validate(
                {
                    **course.model_dump(),
                    "linked_course_id": link.course_id if link else None,
                    "linked_course_name": titles.get(link.course_id) if link else None,
                    "matching_course_ids": matching_courses(program_courses, course),
                    "suggested_course_id": suggested.get(course.external_id),
                }
            )
        )
    return ExternalCourseList(
        connection_id=b.row.id, provider=b.row.provider, items=items, truncated=truncated
    )


def _program_and_connection(
    ctx: SyncCtx, program_id: str
) -> tuple[AcademicsProgram, LmsConnection]:
    return academics.get_program_row(ctx, program_id), program_connection(ctx, program_id)


def _linked_titles(
    ctx: SyncCtx, program: AcademicsProgram
) -> tuple[dict[str, LmsCourseLink], dict[str, str], list[CourseCode]]:
    """The Program's links by platform course, the names of their courses and every course's
    code."""
    links = {link.external_course_id: link for link in program_links(ctx, program.id)}
    titles: dict[str, str] = {}
    if links:
        rows = academics.courses_by_id(ctx, [li.course_id for li in links.values()])
        titles = {
            c.id: c.alias or c.code or c.title for c in academics.courses_out(ctx, program, rows)
        }
    spans = {t.id: (t.start_date, t.end_date) for t in academics.program_terms(ctx, program.id)}
    codes = [
        CourseCode(c.id, c.code, tuple(spans[t] for t in c.term_ids if t in spans))
        for c in academics.program_courses(ctx, program.id)
    ]
    return links, titles, codes


def _apply_meta(link: LmsCourseLink, course: dict[str, Any]) -> bool:
    """Sets the external course's code, name, term and address; whether any of them changed."""
    meta = (course.get("code"), course.get("name"), course.get("term"), course.get("web_url"))
    if meta == (link.external_code, link.external_name, link.external_term, link.web_url):
        return False
    link.external_code, link.external_name, link.external_term, link.web_url = meta
    return True


def create_link(
    ctx: SyncCtx,
    *,
    course_id: str,
    connection: LmsConnection,
    external: dict[str, Any],
    sync_enabled: bool = True,
) -> LmsCourseLink:
    """Links a course through the Program's current connection; used by imports too."""
    course = academics.get_course_row(ctx, course_id)
    taken = ctx.db.scalar(
        select(LmsCourseLink).where(
            LmsCourseLink.program_id == course.program_id,
            LmsCourseLink.connection_id == connection.id,
            LmsCourseLink.external_course_id == external["external_id"],
        )
    )
    if taken is not None and taken.course_id != course_id:
        raise lms_error("lms.course_already_linked", course_id=taken.course_id)
    link = link_row(ctx, course_id)
    if link is not None and (
        link.connection_id != connection.id or link.external_course_id != external["external_id"]
    ):
        remove_link(ctx, link)
        link = None
    if link is None:
        link = LmsCourseLink(
            user_id=ctx.user_id,
            course_id=course_id,
            program_id=course.program_id,
            connection_id=connection.id,
            external_course_id=external["external_id"],
            sync_enabled=sync_enabled,
            created_at=ctx.now,
            updated_at=ctx.now,
        )
        ctx.db.add(link)
    link.sync_enabled = sync_enabled
    _apply_meta(link, external)
    # Not synced yet: the scheduler's next round picks it up first.
    link.synced_at, link.sync_problems = None, {}
    link.updated_at = ctx.now
    ctx.db.flush()
    # The link is written first, so this transaction holds the write lock: a binding change
    # that slipped in while the platform was being asked has committed and shows up here, and
    # none can commit after. Re-read rather than trust the session's copy.
    binding = ctx.db.scalar(
        select(LmsProgramBinding)
        .where(LmsProgramBinding.program_id == course.program_id)
        .execution_options(populate_existing=True)
    )
    if binding is None or binding.connection_id != connection.id:
        raise lms_error("lms.program_not_configured")
    data = {"course_id": course_id, "program_id": course.program_id, "link_id": link.id}
    events.publish(ctx, "lms.course.linked", data)
    events.publish(ctx, "calendar.changed", {"program_id": course.program_id})
    return link


async def read_course(ctx: Ctx, link: LmsCourseLink, b: calls.Bound) -> LmsCourse:
    """The course stage of the sync, its read: the external course. Reading it also tells
    whether the connection works."""
    external, _ = await calls.call(
        ctx, b, lambda i: b.provider.get_course(i, b.cfg, b.creds, link.external_course_id)
    )
    return external


def refresh_link(ctx: SyncCtx, link: LmsCourseLink, b: calls.Bound, external: LmsCourse) -> None:
    """The course stage of the sync, its write: the external course's code, name, term and
    address (the course itself is untouched), and the connection known to work. A round where
    they are as kept writes nothing and tells nobody."""
    if b.row.status != "connected" or b.row.last_error_code is not None:
        calls.record(ctx, b.row, None)
    if not _apply_meta(link, external.model_dump(mode="json")):
        return
    link.updated_at = ctx.now
    # Only what shows the course's own details; its content is not affected.
    key = cache.cache_key(ctx.user_id, b.row.id, "overview", {"course": link.external_course_id})
    cache.drop(ctx, key)
    events.publish(
        ctx, "lms.course.link_updated", {"course_id": link.course_id, "program_id": link.program_id}
    )


def _forget_tracked(ctx: SyncCtx, links: Sequence[LmsCourseLink]) -> None:
    """The assignments, materials and announcements the sync kept for the links, and what it
    read of the platform courses."""
    link_ids = [link.id for link in links]
    for model in (
        LmsImportedRef,
        LmsAssignment,
        LmsMaterial,
        LmsAnnouncement,
        LmsCalendarEvent,
        LmsItemCheck,
    ):
        ctx.db.execute(delete(model).where(model.link_id.in_(link_ids)))
    for link in links:
        link.area_reads = {}


def remove_link(ctx: SyncCtx, link: LmsCourseLink) -> None:
    data = {"course_id": link.course_id, "program_id": link.program_id, "link_id": link.id}
    # While the refs are still there: what was only read from the platform course goes too.
    events.publish_in_transaction(ctx, "lms.course.unlinking", data)
    # The objects stay: each keeps its assignment's content as last read (M09 table 4b, §3.2).
    refs = ctx.db.scalars(select(LmsImportedRef).where(LmsImportedRef.link_id == link.id))
    for ref in list(refs):
        assignment_refs.enter(ctx, ref, "unlink", link=link, external_id=ref.external_id, hold=True)
    _forget_tracked(ctx, [link])
    ctx.db.delete(link)
    ctx.db.flush()
    events.publish(ctx, "lms.course.unlinked", data)
    events.publish(ctx, "calendar.changed", {"program_id": link.program_id})


def forget_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    links = list(
        ctx.db.scalars(
            select(LmsCourseLink).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.course_id.in_(course_ids)
            )
        )
    )
    _forget_links(ctx, links)


def forget_program(ctx: SyncCtx, program_id: str) -> None:
    _forget_links(ctx, program_links(ctx, program_id))
    row = binding_row(ctx, program_id)
    if row is not None:
        ctx.db.delete(row)
    ctx.db.flush()


def _forget_links(ctx: SyncCtx, links: Sequence[LmsCourseLink]) -> None:
    if not links:
        return
    _forget_tracked(ctx, links)
    for link in links:
        ctx.db.delete(link)
    ctx.db.flush()


def forget_targets(ctx: SyncCtx, target_kind: str, target_ids: Sequence[str]) -> bool:
    """Forgets what was imported as these deleted objects, and what was held for them; whether
    anything was imported."""
    refs = list(
        ctx.db.scalars(
            select(LmsImportedRef).where(
                LmsImportedRef.user_id == ctx.user_id,
                LmsImportedRef.target_kind == target_kind,
                LmsImportedRef.target_id.in_(target_ids),
            )
        )
    )
    for ref in refs:
        link = ctx.db.get_one(LmsCourseLink, ref.link_id)
        assignment_refs.enter(ctx, ref, "detach", link=link, external_id=ref.external_id)
    ctx.db.execute(
        delete(LmsAssignment).where(
            LmsAssignment.user_id == ctx.user_id,
            LmsAssignment.held_for_kind == target_kind,
            LmsAssignment.held_for_id.in_(target_ids),
        )
    )
    return bool(refs)


def any_imported(ctx: SyncCtx, target_kind: str, target_ids: Sequence[str]) -> bool:
    return (
        ctx.db.scalar(
            select(LmsImportedRef.id)
            .where(
                LmsImportedRef.user_id == ctx.user_id,
                LmsImportedRef.target_kind == target_kind,
                LmsImportedRef.target_id.in_(target_ids),
            )
            .limit(1)
        )
    ) is not None
