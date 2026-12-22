"""A Program's platform and its courses' links as the app shows and changes them (M09 §3, §7.1):
the stored links (`connection/link_rows.py`) put together with what the last sync left behind
(`sync/state.py`) and the materials in the course's files.
"""

from typing import Literal

from sqlalchemy import func, select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.lms import announcement_changes, material_items, reads
from semestra.modules.lms.connection import calls, connections, link_rows
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.materials import has_copy
from semestra.modules.lms.models import (
    LmsConnection,
    LmsCourseLink,
    LmsProgramBinding,
)
from semestra.modules.lms.schemas.dto import (
    LmsCourse,
)
from semestra.modules.lms.schemas.io import (
    BindingSetInput,
    CourseLink,
    CourseLinkList,
    CourseLinkState,
    CourseOverview,
    LinkSetInput,
    MaterialCounts,
    ProgramBinding,
)
from semestra.modules.lms.sync import state as sync_state


def _program_link_count(ctx: SyncCtx, program_id: str) -> int:
    return int(
        ctx.db.scalar(
            select(func.count()).where(
                LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id
            )
        )
        or 0
    )


def get_binding(ctx: SyncCtx, program_id: str) -> ProgramBinding:
    academics.get_program_row(ctx, program_id)
    row = link_rows.binding_row(ctx, program_id)
    connection = None
    if row is not None:
        connection = connections.connection_out(
            ctx, calls.get_connection_row(ctx, row.connection_id)
        )
    return ProgramBinding(
        program_id=program_id,
        connection_id=row.connection_id if row else None,
        connection=connection,
        link_count=_program_link_count(ctx, program_id),
    )


def set_binding(ctx: SyncCtx, inp: BindingSetInput) -> ProgramBinding:
    academics.get_program_row(ctx, inp.program_id)
    calls.get_connection_row(ctx, inp.connection_id)
    row = link_rows.binding_row(ctx, inp.program_id)
    if row is not None and row.connection_id == inp.connection_id:
        return get_binding(ctx, inp.program_id)
    added = row is None
    if row is not None:
        count = _program_link_count(ctx, inp.program_id)
        if count:
            raise lms_error("lms.program_has_links", count=count)
        row.connection_id = inp.connection_id
        row.updated_at = ctx.now
    else:
        ctx.db.add(
            LmsProgramBinding(
                program_id=inp.program_id,
                user_id=ctx.user_id,
                connection_id=inp.connection_id,
                created_at=ctx.now,
                updated_at=ctx.now,
            )
        )
    ctx.db.flush()
    # `added`: the Program had no platform before (M12 adds its announcement routine).
    events.publish(ctx, "lms.program.bound", {"program_id": inp.program_id, "added": added})
    return get_binding(ctx, inp.program_id)


def clear_binding(ctx: SyncCtx, program_id: str) -> ProgramBinding:
    academics.get_program_row(ctx, program_id)
    row = link_rows.binding_row(ctx, program_id)
    if row is not None:
        count = _program_link_count(ctx, program_id)
        if count:
            raise lms_error("lms.program_has_links", count=count)
        announcement_changes.discard_waiting(ctx, program_id)
        ctx.db.delete(row)
        ctx.db.flush()
        events.publish(ctx, "lms.program.bound", {"program_id": program_id})
    return get_binding(ctx, program_id)


def link_out(
    row: LmsCourseLink, provider: str, sync_state: Literal["ok", "stale", "failed"] = "ok"
) -> CourseLink:
    """A link as the app shows it; `sync_state` from `sync.state.states`."""
    return CourseLink(
        id=row.id,
        course_id=row.course_id,
        program_id=row.program_id,
        connection_id=row.connection_id,
        provider=provider,
        external_course_id=row.external_course_id,
        external_code=row.external_code,
        external_name=row.external_name,
        external_term=row.external_term,
        web_url=row.web_url,
        sync_enabled=row.sync_enabled,
        synced_at=row.synced_at,
        sync_state=sync_state,
        features=link_rows.provider_features(provider),
        created_at=row.created_at,
    )


def link_list(ctx: SyncCtx, program_id: str, term_id: str | None = None) -> CourseLinkList:
    academics.get_program_row(ctx, program_id)
    query = (
        select(LmsCourseLink, LmsConnection.provider)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id)
    )
    if term_id is not None:
        academics.get_term_row(ctx, term_id)
        ids = academics.term_course_ids(ctx, term_id)
        query = query.where(LmsCourseLink.course_id.in_(ids))
    rows = (ctx.db.execute(query)).all()
    states = sync_state.states(ctx, [link for link, _ in rows])
    return CourseLinkList(
        items=[link_out(link, provider, states[link.id]) for link, provider in rows]
    )


def link_state(ctx: SyncCtx, course_id: str) -> CourseLinkState:
    course = academics.get_course_row(ctx, course_id)
    link = link_rows.link_row(ctx, course_id)
    binding = link_rows.binding_row(ctx, course.program_id)
    out = counts = None
    if link is not None:
        conn = calls.get_connection_row(ctx, link.connection_id)
        out = link_out(link, conn.provider, (sync_state.states(ctx, [link]))[link.id])
        rows = material_items.synced_items(ctx, link.id)
        local = sum(1 for r in rows if has_copy(r))
        counts = MaterialCounts(local=local, online=len(rows) - local)
    return CourseLinkState(
        course_id=course_id,
        link=out,
        program_connection_id=binding.connection_id if binding else None,
        materials=counts,
    )


async def overview(ctx: Ctx, course_id: str, refresh: bool) -> CourseOverview:
    """The platform course with its link and the state its last sync left (the Canvas tab)."""
    linked = await ctx.run(link_rows.require_link, course_id)
    found = await reads.details(ctx, linked, refresh)
    # The link the platform was read by: the user may have changed it meanwhile.
    link = await ctx.run(_shown_link, linked)
    return CourseOverview(link=link, **dict(found))


def _shown_link(ctx: SyncCtx, linked: tuple[LmsCourseLink, Bound]) -> CourseLink:
    link, b = linked
    return link_out(link, b.row.provider, sync_state.states(ctx, [link])[link.id])


def check_link(ctx: SyncCtx, inp: LinkSetInput) -> None:
    """Refuses replacing an existing link unless asked to (also before the agent's card)."""
    academics.get_course_row(ctx, inp.course_id)
    current = link_rows.link_row(ctx, inp.course_id)
    if (
        current is not None
        and not inp.replace
        and current.external_course_id != inp.external_course_id
    ):
        # Replacing drops the tracking of what came through the old link: only on request. The
        # same platform course through a new connection (reconnected) is not a replacement.
        raise lms_error(
            "lms.course_link_exists",
            external_course_id=current.external_course_id,
            external_code=current.external_code,
            external_name=current.external_name,
        )


async def set_link(ctx: Ctx, inp: LinkSetInput) -> CourseLinkState:
    connection = await ctx.run(_link_connection, inp)
    b = calls.bound(ctx, connection)
    external, _ = await calls.call(
        ctx, b, lambda i: b.provider.get_course(i, b.cfg, b.creds, inp.external_course_id)
    )
    return await ctx.run(_save_link, inp, connection, external)


def _link_connection(ctx: SyncCtx, inp: LinkSetInput) -> LmsConnection:
    """`set_link`'s checks; the connection of the course's Program."""
    check_link(ctx, inp)
    course = academics.get_course_row(ctx, inp.course_id)
    return link_rows.program_connection(ctx, course.program_id)


def _save_link(
    ctx: SyncCtx, inp: LinkSetInput, connection: LmsConnection, external: LmsCourse
) -> CourseLinkState:
    link_rows.create_link(
        ctx,
        course_id=inp.course_id,
        connection=connection,
        external=external.model_dump(mode="json"),
        sync_enabled=inp.sync_enabled,
    )
    return link_state(ctx, inp.course_id)


def update_link(ctx: SyncCtx, course_id: str, sync_enabled: bool | None) -> CourseLinkState:
    link, _ = link_rows.require_link(ctx, course_id)
    if sync_enabled is not None and link.sync_enabled != sync_enabled:
        link.sync_enabled = sync_enabled
        link.updated_at = ctx.now
        events.publish(ctx, "calendar.changed", {"program_id": link.program_id})
        events.publish(
            ctx, "lms.course.link_updated", {"course_id": course_id, "program_id": link.program_id}
        )
    return link_state(ctx, course_id)


def delete_link(ctx: SyncCtx, course_id: str) -> CourseLinkState:
    link, _ = link_rows.require_link(ctx, course_id)
    link_rows.remove_link(ctx, link)
    return link_state(ctx, course_id)
