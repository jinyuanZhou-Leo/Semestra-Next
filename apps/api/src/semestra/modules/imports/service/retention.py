"""How long import sessions and uploads are kept (M08)."""

from datetime import timedelta

from sqlalchemy import delete, select

from semestra.core.context import SyncCtx
from semestra.core.storage import delete_after_commit
from semestra.modules.imports.models import ImportsSession, ImportsUpload

RETENTION = timedelta(days=30)


UPLOAD_RETENTION = timedelta(days=1)


def cleanup(ctx: SyncCtx) -> None:
    """Sessions are kept 30 days after their last change (import history), whatever their state:
    one that was never finished must not hold its uploads (and quota) forever. Uploads
    that never joined a session go after one day."""
    old = (
        ctx.db.scalars(
            select(ImportsSession).where(ImportsSession.updated_at < ctx.now - RETENTION)
        )
    ).all()
    keys: list[str] = []
    for row in old:
        uploads = (
            ctx.db.scalars(select(ImportsUpload).where(ImportsUpload.session_id == row.id))
        ).all()
        keys += [u.storage_key for u in uploads]
        ctx.db.execute(delete(ImportsUpload).where(ImportsUpload.session_id == row.id))
        ctx.db.delete(row)
    stale = (
        ctx.db.scalars(
            select(ImportsUpload).where(
                ImportsUpload.session_id.is_(None),
                ImportsUpload.created_at < ctx.now - UPLOAD_RETENTION,
            )
        )
    ).all()
    keys += [u.storage_key for u in stale]
    for upload in stale:
        ctx.db.delete(upload)
    delete_after_commit(ctx, keys)
