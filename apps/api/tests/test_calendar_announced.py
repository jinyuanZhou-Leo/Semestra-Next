"""The guard in `testing.py` that every write to a table the calendar reads is announced.

`calendar.unchanged` vouches for the writes made so far to the tables it names, not for the
whole transaction: a to-do without a due date must not hide a dated one written after it that
was never announced (reminders would not be planned again, open calendars not refreshed).
"""

from fastapi import FastAPI
from httpx import AsyncClient

from semestra import testing
from semestra.core.context import SyncCtx, system_ctx
from semestra.modules.academics import service as academics
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.schemas import TaskFields
from semestra.testing import MakeUser


async def test_an_unchanged_to_do_does_not_hide_a_dated_one_left_unannounced(
    app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: object
):
    user = await make_user()
    await login_as(client, user)  # pyright: ignore[reportCallIssue]
    r = await client.post("/programs", json={"name": "BASc", "timezone": "America/Toronto"})
    program_id = r.json()["id"]

    def write(ctx: SyncCtx) -> None:
        # Announced as not on the calendar (`calendar.unchanged`).
        tasks.create_task(ctx, program_id, TaskFields(title="Read chapter 3"))
        # On the calendar, but nothing says so.
        program = academics.get_program_row(ctx, program_id)
        tasks.create_task_row(
            ctx,
            program,
            TaskFields(title="Lab report", due_date="2026-03-02"),  # pyright: ignore[reportArgumentType]
            default_priority="none",
        )
        ctx.db.flush()

    async with system_ctx(app.state, user.id) as ctx:
        await ctx.run(write)
        await ctx.commit()
    missed = list(testing._unannounced)  # pyright: ignore[reportPrivateUsage]
    testing._unannounced.clear()  # pyright: ignore[reportPrivateUsage]
    assert len(missed) == 1
    assert "tasks_items" in missed[0]
