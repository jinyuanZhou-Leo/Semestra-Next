"""How long usage details are kept (M06 §7): this month and the 12 full months before it.

Months are the user's own, in the zone the monthly limit uses (`academics.zone.home_zone`), so
the oldest month on the usage page is always whole: details go only when a new month starts.
The monthly limit sums this month only, so clearing never changes it.
"""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete, distinct, select

from semestra.core.context import Ctx, run_as_system
from semestra.core.jobs import periodic
from semestra.modules.ai.models import AiUsageEvent

FULL_MONTHS_KEPT = 12


def keep_since(now: datetime, zone: ZoneInfo) -> datetime:
    """The start (UTC) of the month `FULL_MONTHS_KEPT` months before the current one."""
    local = now.astimezone(zone)
    year, month = divmod(local.year * 12 + local.month - 1 - FULL_MONTHS_KEPT, 12)
    return datetime(year, month + 1, 1, tzinfo=zone).astimezone(UTC)


async def _clear(ctx: Ctx) -> None:
    from semestra.modules.academics.zone import home_zone

    cutoff = keep_since(ctx.now, await home_zone(ctx))
    await ctx.db.execute(
        delete(AiUsageEvent).where(
            AiUsageEvent.user_id == ctx.user_id, AiUsageEvent.created_at < cutoff
        )
    )


@periodic("ai.usage.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=10))
async def cleanup(ctx: Ctx) -> None:
    # A month starts up to a day either side of UTC's, so only users with rows before this
    # margin can have any to clear.
    margin = keep_since(ctx.now, ZoneInfo("UTC")) + timedelta(days=1)
    users = list(
        await ctx.db.scalars(
            select(distinct(AiUsageEvent.user_id)).where(AiUsageEvent.created_at < margin)
        )
    )
    await ctx.db.rollback()
    for user_id in users:
        await run_as_system(ctx.state, user_id, _clear)
