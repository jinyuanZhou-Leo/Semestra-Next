"""Usage details are kept for 13 months and no longer (M06 §7)."""

from datetime import UTC, datetime

from fastapi import FastAPI
from sqlalchemy import select

from semestra.core.jobs import run_periodic
from semestra.modules.ai.models import AiUsageEvent
from semestra.modules.ai.retention import keep_since
from semestra.modules.ai.tests.conftest import Ai
from semestra.modules.ai.tests.test_usage import add_event

# The test clock is 2026-01-15 12:00 UTC: 13 months back is 2024-12-15 12:00.
EDGE = datetime(2024, 12, 15, 12, tzinfo=UTC)


async def test_cleanup_removes_what_is_older_than_13_months(ai: Ai, app: FastAPI):
    uid = ai.user.id
    await add_event(app, uid, datetime(2024, 12, 15, 11, 59, tzinfo=UTC), model="gone")
    await add_event(app, uid, EDGE, model="kept-edge")
    await add_event(app, uid, datetime(2026, 1, 10, tzinfo=UTC), model="kept-now")

    await run_periodic(app.state, "ai.usage.cleanup")

    async with app.state.session_factory() as db:
        models = set(await db.scalars(select(AiUsageEvent.model)))
    assert models == {"kept-edge", "kept-now"}


def test_a_month_without_the_day_ends_on_its_last_day():
    assert keep_since(datetime(2026, 3, 31, tzinfo=UTC)) == datetime(2025, 2, 28, tzinfo=UTC)
    assert keep_since(datetime(2025, 3, 31, tzinfo=UTC)) == datetime(2024, 2, 29, tzinfo=UTC)
