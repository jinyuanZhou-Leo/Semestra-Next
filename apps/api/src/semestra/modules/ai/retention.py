"""What goes by itself: usage details, and local models no version uses any more.

Usage details are kept (M06 §7) for this month and the 12 full months before it.

Months are the user's own, in the zone the monthly limit uses (`academics.zone.home_zone`), so
the oldest month on the usage page is always whole: details go only when a new month starts.
The monthly limit sums this month only, so clearing never changes it.
"""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import anyio.to_thread
from sqlalchemy import delete, select

from semestra.core.context import Ctx, SyncCtx, run_as_system
from semestra.core.jobs import periodic
from semestra.modules.ai import local_embedding
from semestra.modules.ai.models import AiUsageEvent

FULL_MONTHS_KEPT = 12


def keep_since(now: datetime, zone: ZoneInfo) -> datetime:
    """The start (UTC) of the month `FULL_MONTHS_KEPT` months before the current one."""
    local = now.astimezone(zone)
    year, month = divmod(local.year * 12 + local.month - 1 - FULL_MONTHS_KEPT, 12)
    return datetime(year, month + 1, 1, tzinfo=zone).astimezone(UTC)


def kept_since(ctx: SyncCtx) -> datetime:
    """The oldest moment this user's usage details are kept from; a restored backup adds none
    before it either (`portability`)."""
    from semestra.modules.academics.zone import home_zone

    return keep_since(ctx.now, home_zone(ctx))


def _clear(ctx: SyncCtx) -> None:
    cutoff = kept_since(ctx)
    ctx.db.execute(
        delete(AiUsageEvent).where(
            AiUsageEvent.user_id == ctx.user_id, AiUsageEvent.created_at < cutoff
        )
    )


def _users_with_old_rows(ctx: SyncCtx, margin: datetime) -> list[str]:
    users = list(
        ctx.db.scalars(
            select(AiUsageEvent.user_id).distinct().where(AiUsageEvent.created_at < margin)
        )
    )
    ctx.db.rollback()
    return users


@periodic("ai.usage.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=10))
async def cleanup(ctx: Ctx) -> None:
    # A month starts up to a day either side of UTC's, so only users with rows before this
    # margin can have any to clear.
    margin = keep_since(ctx.now, ZoneInfo("UTC")) + timedelta(days=1)
    users = await ctx.run(_users_with_old_rows, margin)
    for user_id in users:
        await run_as_system(ctx.state, user_id, _clear)


@periodic("ai.local_models.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=10))
async def cleanup_models(ctx: Ctx) -> None:
    await anyio.to_thread.run_sync(local_embedding.remove_onnx_models, ctx.settings)
