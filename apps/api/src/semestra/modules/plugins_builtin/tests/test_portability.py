"""Export, import and purge of the plugins' data (M13 §3 adapter shape)."""

from datetime import UTC, date, datetime
from typing import Any

from fastapi import FastAPI
from sqlalchemy import func, select

from semestra.core.context import Ctx, SyncCtx, system_ctx
from semestra.modules.plugins_builtin import portability
from semestra.modules.plugins_builtin.habit_streak.models import HabitCheckin
from semestra.modules.plugins_builtin.pomodoro.models import PomodoroSession
from semestra.testing import MakeUser


class Capture:
    def __init__(self) -> None:
        self.objects: list[Any] = []

    def write_json(self, obj: Any) -> None:
        self.objects.append(obj)


async def test_export_import_purge_round_trip(make_user: MakeUser, app: FastAPI) -> None:
    user = await make_user()
    async with system_ctx(app.state, user.id) as ctx:
        await _round_trip(ctx, user.id)


def _count(ctx: SyncCtx, table: Any) -> int:
    return ctx.db.execute(select(func.count()).select_from(table)).scalar_one()


async def _round_trip(ctx: Ctx, user_id: str) -> None:
    db = ctx.db
    start = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)
    db.add_all(
        [
            HabitCheckin(user_id=user_id, instance_id="old-1", day=date(2026, 1, 14)),
            HabitCheckin(user_id=user_id, instance_id="old-1", day=date(2026, 1, 15)),
            PomodoroSession(
                user_id=user_id,
                instance_id="old-2",
                started_at=start,
                ended_at=start.replace(minute=25),
                duration_sec=1500,
                mode="focus",
            ),
        ]
    )
    await ctx.run(lambda c: c.db.flush())

    out = Capture()
    await ctx.run(portability.export, out)
    payload = out.objects[0]
    assert portability.preview(payload) == {"habit_checkins": 2, "pomodoro_sessions": 1}

    await ctx.run(portability.purge)
    for table in (HabitCheckin, PomodoroSession):
        assert await ctx.run(_count, table) == 0

    report = await ctx.run(portability.import_, payload, {"old-1": "new-1", "old-2": "new-2"})
    assert report.imported == {"habit_checkins": 2, "pomodoro_sessions": 1}
    days = set(await ctx.run(lambda c: c.db.scalars(select(HabitCheckin.instance_id)).all()))
    assert days == {"new-1"}

    # Importing again changes nothing.
    again = await ctx.run(portability.import_, payload, {"old-1": "new-1", "old-2": "new-2"})
    assert again.imported == {"habit_checkins": 0, "pomodoro_sessions": 0}
    assert again.skipped == {"habit_checkins": 2, "pomodoro_sessions": 1}


async def test_a_session_of_a_course_left_out_of_the_import_is_kept_without_it(
    make_user: MakeUser, app: FastAPI
) -> None:
    user = await make_user()
    start = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)
    payload = {
        "habit_checkins": [],
        "pomodoro_sessions": [
            {
                "instance_id": "old-2",
                "course_id": "course-not-imported",
                "started_at": start.isoformat(),
                "ended_at": start.replace(minute=25).isoformat(),
                "duration_sec": 1500,
                "mode": "focus",
            }
        ],
    }
    async with system_ctx(app.state, user.id) as ctx:
        report = await ctx.run(portability.import_, payload, {"old-2": "new-2"})
        assert report.imported["pomodoro_sessions"] == 1
        assert await ctx.run(lambda c: c.db.scalar(select(PomodoroSession.course_id))) is None


async def test_sessions_the_recording_endpoint_would_refuse_are_skipped_on_import(
    make_user: MakeUser, app: FastAPI
) -> None:
    user = await make_user()
    start = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)

    def row(**changes: Any) -> dict[str, Any]:
        base = {
            "instance_id": "old-2",
            "started_at": start.isoformat(),
            "ended_at": start.replace(minute=25).isoformat(),
            "duration_sec": 1500,
            "mode": "focus",
        }
        return {**base, **changes}

    payload = {
        "habit_checkins": [],
        "pomodoro_sessions": [
            row(duration_sec=-600),
            row(mode="nap"),
            row(ended_at=start.replace(hour=13).isoformat()),
            row(duration_sec=9000),
            row(started_at="2026-01-15T14:00:00"),
            row(),
        ],
    }
    async with system_ctx(app.state, user.id) as ctx:
        report = await ctx.run(portability.import_, payload, {"old-2": "new-2"})
        assert report.imported["pomodoro_sessions"] == 1
        assert report.skipped["pomodoro_sessions"] == 5
        assert (
            await ctx.run(lambda c: c.db.scalar(select(func.sum(PomodoroSession.duration_sec))))
            == 1500
        )


async def test_rows_of_a_card_that_was_not_imported_are_skipped(
    make_user: MakeUser, app: FastAPI
) -> None:
    user = await make_user()
    start = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)
    payload = {
        "habit_checkins": [{"instance_id": "gone", "day": "2026-01-15"}],
        "pomodoro_sessions": [
            {
                "instance_id": "gone",
                "started_at": start.isoformat(),
                "ended_at": start.replace(minute=25).isoformat(),
                "duration_sec": 1500,
                "mode": "focus",
            }
        ],
    }
    async with system_ctx(app.state, user.id) as ctx:
        report = await ctx.run(portability.import_, payload, {})
        assert report.imported == {"habit_checkins": 0, "pomodoro_sessions": 0}
        assert report.skipped == {"habit_checkins": 1, "pomodoro_sessions": 1}
