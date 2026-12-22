"""Which linked courses the background sync visits (M09 §4.4)."""

from datetime import timedelta

from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.modules.academics import service as academics
from semestra.modules.lms.models import (
    LmsConnection,
    LmsCourseLink,
)

# Grades come in a while after a term's last day (the final exam), so a term that ended within
# this is still synced.
RECENT = timedelta(days=30)


def syncable_links(
    ctx: SyncCtx, program_id: str | None = None, *, active_only: bool = True
) -> list[LmsCourseLink]:
    """The ctx user's links a sync looks at: synced, with credentials, of an active course
    (`active_only`; a manual sync of one course reads it after its term too)."""
    query = (
        select(LmsCourseLink)
        .join(LmsConnection, LmsConnection.id == LmsCourseLink.connection_id)
        .where(
            LmsCourseLink.user_id == ctx.user_id,
            LmsCourseLink.sync_enabled,
            LmsConnection.credentials_encrypted.is_not(None),
        )
        .order_by(LmsCourseLink.synced_at.is_not(None), LmsCourseLink.synced_at)
    )
    if program_id is not None:
        query = query.where(LmsCourseLink.program_id == program_id)
    links = list(ctx.db.scalars(query))
    if not active_only:
        return links
    active = active_course_ids(ctx)
    return [li for li in links if li.course_id in active]


def active_course_ids(ctx: SyncCtx) -> set[str]:
    """Courses the sync keeps up on its own: of a term not ended more than `RECENT` ago."""
    return set(academics.course_ids_active_since(ctx, (ctx.now - RECENT).date()))
