"""Usage details are kept for this month and the 12 full months before it (M06 §7)."""

from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from sqlalchemy import select

from semestra.core.jobs import run_periodic
from semestra.modules.ai.models import AiUsageEvent
from semestra.modules.ai.retention import keep_since
from semestra.modules.ai.tests.conftest import Ai
from semestra.modules.ai.tests.test_usage import add_event
from semestra.testing import direct_session

# The test clock is 2026-01-15 12:00 UTC, so the oldest month kept is 2025-01.


async def kept(app: FastAPI) -> set[str]:
    with direct_session(app) as db:
        return set(db.scalars(select(AiUsageEvent.model)))


async def test_cleanup_keeps_whole_months_only(ai: Ai, app: FastAPI):
    uid = ai.user.id
    await add_event(app, uid, datetime(2024, 12, 31, 23, 59, tzinfo=UTC), model="gone")
    await add_event(app, uid, datetime(2025, 1, 1, tzinfo=UTC), model="kept-first-day")
    await add_event(app, uid, datetime(2026, 1, 10, tzinfo=UTC), model="kept-now")

    await run_periodic(app.state, "ai.usage.cleanup")

    assert await kept(app) == {"kept-first-day", "kept-now"}


def test_the_month_starts_in_the_users_zone():
    toronto = ZoneInfo("America/Toronto")
    now = datetime(2026, 1, 15, 12, tzinfo=UTC)
    assert keep_since(now, toronto) == datetime(2025, 1, 1, 5, tzinfo=UTC)
    # Just after a month starts in Toronto, it is still the month before in UTC.
    assert keep_since(datetime(2026, 2, 1, 3, tzinfo=UTC), toronto) == datetime(
        2025, 1, 1, 5, tzinfo=UTC
    )
    assert keep_since(datetime(2026, 2, 1, 3, tzinfo=UTC), ZoneInfo("UTC")) == datetime(
        2025, 2, 1, tzinfo=UTC
    )
