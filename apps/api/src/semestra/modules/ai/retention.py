"""How long usage details are kept (M06 §7): 13 months, so the usage page shows the 12 full months
before this one plus this one. The monthly limit only sums this month, so clearing never changes it.
"""

import calendar
from datetime import datetime, timedelta

from sqlalchemy import delete

from semestra.core.context import Ctx
from semestra.core.jobs import periodic
from semestra.modules.ai.models import AiUsageEvent

KEPT_MONTHS = 13


def keep_since(now: datetime) -> datetime:
    """The same moment `KEPT_MONTHS` calendar months ago (a 31st becomes the month's last day)."""
    index = now.year * 12 + now.month - 1 - KEPT_MONTHS
    year, month = divmod(index, 12)
    month += 1
    day = min(now.day, calendar.monthrange(year, month)[1])
    return now.replace(year=year, month=month, day=day)


@periodic("ai.usage.cleanup", every=timedelta(days=1), first_after=timedelta(minutes=10))
async def cleanup(ctx: Ctx) -> None:
    await ctx.db.execute(delete(AiUsageEvent).where(AiUsageEvent.created_at < keep_since(ctx.now)))
