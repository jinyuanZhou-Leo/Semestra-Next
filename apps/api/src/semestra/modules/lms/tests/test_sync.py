"""The background course sync (M09 §4.4) with the fake provider: imported assignments follow the
platform, what the user changed too is asked about, new and removed assignments wait for the
user, and the scheduler syncs what is due."""

import asyncio
import functools
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from sqlalchemy import event, select

from semestra.core.context import system_ctx
from semestra.core.jobs import BACKGROUND, CoreJob
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import LmsCourseLink, LmsImportedRef
from semestra.modules.lms.providers import Io, round_shared
from semestra.modules.lms.providers.canvas import CanvasProvider
from semestra.modules.lms.schemas.dto import Assignment, CourseTotal, Submission
from semestra.modules.lms.sync import engine, schedule, stage
from semestra.modules.lms.tests.conftest import Api, FakeProvider, SyncFailures, report
from semestra.modules.lms.tests.test_lms import setup_program
from semestra.modules.notifications import service as notifications
from semestra.testing import Clock, collect_events, direct_session

pytestmark = pytest.mark.usefixtures("fake")


async def _course(api: Api, *external_ids: str) -> tuple[str, str]:
    """A Program with one linked course and these assignments imported into its gradebook."""
    program_id, term_id, _ = await setup_program(api)
    course = await api.course(program_id, term_id)
    await api.link(course, "101")
    if external_ids:
        await _import_assignments(api, course, *external_ids)
    return program_id, course


async def _import_assignments(api: Api, course: str, *external_ids: str) -> None:
    started = await api.call(
        "POST", f"/courses/{course}/lms/imports:assignments", json={"external_ids": external_ids}
    )
    await api.commit(started["session_id"])


async def _assessments(api: Api, course: str) -> dict[str, dict[str, Any]]:
    items = (await api.call("GET", f"/courses/{course}/assessments"))["items"]
    return {a["source_ref"].rsplit(":", 1)[-1]: a for a in items if a["source_ref"]}


@contextmanager
def _record_sql(app: FastAPI) -> Iterator[list[str]]:
    statements: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_: Any) -> None:
        statements.append(statement)

    event.listen(app.state.engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(app.state.engine, "before_cursor_execute", record)


async def test_unchanged_imports_do_not_query_each_target(
    api: Api, app: FastAPI, fake: FakeProvider
):
    """Both graded and ungraded imports are compared without per-item reads."""
    fake.course_assignments["101"].extend(
        Assignment(external_id=f"t{i}", name=f"Reading {i}") for i in range(3)
    )
    program_id, course = await _course(api, "a1", "t0")
    await api.sync(program_id)

    async def unchanged() -> None:
        await api.call("POST", f"/programs/{program_id}/lms/sync", json={"force": True})
        with _record_sql(app) as statements:
            await api.run_jobs()
        for table in ("grading_assessments", "tasks_items"):
            assert sum(s.startswith(f"SELECT {table}.") for s in statements) == 1

    await unchanged()
    await _import_assignments(api, course, "a2", "a3", "t1", "t2")
    await unchanged()


async def test_imported_assignments_follow_the_platform(api: Api, fake: FakeProvider, clock: Clock):
    program_id, course = await _course(api, "a1", "a2", "a3")
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(
        update={"name": "Lab 1 (revised)", "points": 20,
                "due_at": datetime(2026, 2, 13, 4, 59, tzinfo=UTC)}
    )  # fmt: skip
    status = await api.sync(program_id)
    # Lab 2 changed nothing itself, but its share of the Labs' points fell: 15% -> 12%.
    changes = {(c["title"], c["field"]): (c["old"], c["new"]) for c in status["recent"]}
    assert changes == {
        ("Lab 1 (revised)", "title"): ("Lab 1", "Lab 1 (revised)"),
        ("Lab 1 (revised)", "due_at"): (
            {"date": "2026-02-06", "time": "23:59:00"},
            {"date": "2026-02-12", "time": "23:59:00"},
        ),
        ("Lab 1 (revised)", "weight"): (5, 8),
        ("Lab 2", "weight"): (15, 12),
    }
    assert status["pending"] == []
    lab = (await _assessments(api, course))["a1"]
    assert (lab["title"], lab["due_date"], lab["weight"]) == ("Lab 1 (revised)", "2026-02-12", 8)

    # Putting a change back keeps the user's value: the platform's next change asks.
    title = next(c for c in status["recent"] if c["field"] == "title")
    status = await api.call("POST", f"/lms/sync/changes/{title['id']}:revert")
    assert next(c for c in status["recent"] if c["id"] == title["id"])["reverted"]
    assert (await _assessments(api, course))["a1"]["title"] == "Lab 1"
    # ...and putting it back can be undone too.
    status = await api.call("POST", f"/lms/sync/changes/{title['id']}:reapply")
    assert not next(c for c in status["recent"] if c["id"] == title["id"])["reverted"]
    assert (await _assessments(api, course))["a1"]["title"] == "Lab 1 (revised)"
    await api.call("POST", f"/lms/sync/changes/{title['id']}:revert")
    clock.advance(minutes=1)
    status = await api.sync(program_id)
    assert status["pending"] == []  # the platform did not change it again
    labs[0] = labs[0].model_copy(update={"name": "Lab 1 (final)"})
    status = await api.sync(program_id)
    [asked] = status["pending"]
    assert asked["kind"] == "conflict"
    assert asked["conflicts"] == [
        {"field": "title", "mine": "Lab 1", "platform": "Lab 1 (final)", "edited": True}
    ]
    status = await api.call(
        "POST", f"/lms/sync/items/{asked['id']}/fields/title:resolve", json={"choice": "platform"}
    )
    assert status["pending"] == []
    assert (await _assessments(api, course))["a1"]["title"] == "Lab 1 (final)"

    # A field the user changed stays theirs while the platform leaves it; the others follow.
    midterm = (await _assessments(api, course))["a3"]
    await api.call("PATCH", f"/assessments/{midterm['id']}", json={"title": "Midterm (mine)"})
    labs[2] = labs[2].model_copy(update={"due_at": datetime(2026, 3, 8, 15, 0, tzinfo=UTC)})
    status = await api.sync(program_id)
    assert status["pending"] == []
    midterm = (await _assessments(api, course))["a3"]
    assert (midterm["title"], midterm["due_date"]) == ("Midterm (mine)", "2026-03-08")
    # Keeping their value when the platform renames it too: not asked again until it changes.
    labs[2] = labs[2].model_copy(update={"name": "Midterm (room B)"})
    [asked] = (await api.sync(program_id))["pending"]
    await api.call(
        "POST", f"/lms/sync/items/{asked['id']}/fields/title:resolve", json={"choice": "mine"}
    )
    status = await api.sync(program_id)
    assert status["pending"] == []
    assert (await _assessments(api, course))["a3"]["title"] == "Midterm (mine)"
    # Kept, it is set apart from the platform, so its value can still be taken back.
    assert [(d["title"], d["field"]) for d in status["different"]] == [
        ("Midterm (room B)", "title")
    ]


async def test_sync_keeps_a_title_answer_given_while_it_reads_the_new_due_date(
    api: Api, app: FastAPI, fake: FakeProvider
):
    program_id, course = await _course(api, "a1", "a2", "a3")
    await api.sync(program_id)
    midterm = (await _assessments(api, course))["a3"]
    await api.call("PATCH", f"/assessments/{midterm['id']}", json={"title": "Mine"})
    labs = fake.course_assignments["101"]
    labs[2] = labs[2].model_copy(update={"name": "Exam"})
    [asked] = (await api.sync(program_id))["pending"]
    labs[2] = labs[2].model_copy(update={"due_at": datetime(2026, 3, 8, 15, tzinfo=UTC)})

    # The first mirror read follows the import refs, before the stage takes the write lock.
    # Only pause the job, not the HTTP request reading the same course to return its status.
    loop = asyncio.get_running_loop()
    ready = asyncio.Event()
    release = threading.Event()
    armed = True

    def pause(_conn: Any, _cursor: Any, sql: str, *_: Any) -> None:
        nonlocal armed
        if (
            armed
            and sql.startswith("SELECT lms_assignments.")
            and "WHERE lms_assignments.link_id =" in sql
        ):
            armed = False
            loop.call_soon_threadsafe(ready.set)
            assert release.wait(10)

    event.listen(app.state.engine, "after_cursor_execute", pause)
    syncing = asyncio.create_task(api.sync(program_id))
    try:
        await asyncio.wait_for(ready.wait(), timeout=5)
        answered = await api.call(
            "POST", f"/lms/sync/items/{asked['id']}/fields/title:resolve", json={"choice": "mine"}
        )
        assert not answered["pending"]
    finally:
        release.set()
        try:
            status = await syncing
        finally:
            event.remove(app.state.engine, "after_cursor_execute", pause)

    assert not status["pending"]
    midterm = (await _assessments(api, course))["a3"]
    assert (midterm["title"], midterm["due_date"]) == ("Mine", "2026-03-08")
    # Updating the due date must not have overwritten the title snapshot with its old value.
    assert not (await api.sync(program_id))["pending"]


async def test_rows_read_before_the_write_lock_are_read_again_under_it(api: Api, app: FastAPI):
    """`stage.hold` is the one place that keeps a stage or a user's answer from comparing against,
    or writing back, a row it read before the lock: what was committed meanwhile shows once it
    holds the lock, without each caller reading its rows again."""
    program_id, course = await _course(api, "a1")
    await api.sync(program_id)

    def read(c: Any) -> tuple[LmsCourseLink, LmsImportedRef]:
        link = c.db.scalar(select(LmsCourseLink).where(LmsCourseLink.course_id == course))
        ref = c.db.scalar(select(LmsImportedRef).where(LmsImportedRef.link_id == link.id))
        return link, ref

    async with system_ctx(app.state) as ctx:
        link, ref = await ctx.run(read)
        assert await ctx.run(lambda _c: ref.snapshot.get("title")) != "Changed meanwhile"
        # Another transaction commits while this one waits on the platform, holding no lock.
        with direct_session(app) as db:
            row = db.get(LmsImportedRef, ref.id)
            assert row is not None
            row.snapshot = {**row.snapshot, "title": "Changed meanwhile"}
            db.commit()

        def held(c: Any) -> object:
            stage.hold(c, link)
            return ref.snapshot.get("title")

        assert await ctx.run(held) == "Changed meanwhile"
        await ctx.rollback()


async def test_a_date_a_repeating_to_do_cannot_take_is_asked_about_not_failed(
    api: Api, fake: FakeProvider
):
    """A to-do the user made repeat can't be due past the repeat's end (M05 §3.4): the
    platform's later date is asked about instead of followed, and the rest of the sync goes on."""
    labs = fake.course_assignments["101"]
    labs.append(
        Assignment(external_id="a9", name="Reading", due_at=datetime(2026, 2, 9, 17, tzinfo=UTC))
    )
    program_id, _ = await _course(api, "a1", "a9")
    tasks = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    reading = next(t for t in tasks if t["title"] == "Reading")
    weekly = {"frequency": "weekly", "until": "2026-02-12"}
    await api.call("PATCH", f"/tasks/{reading['id']}", json={"repeat": weekly})
    labs[-1] = labs[-1].model_copy(update={"due_at": datetime(2026, 2, 20, 17, tzinfo=UTC)})
    labs[0] = labs[0].model_copy(update={"name": "Lab 1 (revised)"})
    status = await api.sync(program_id)
    assert [(c["title"], c["field"]) for c in status["recent"]] == [("Lab 1 (revised)", "title")]
    [asked] = [i for i in status["pending"] if i["kind"] == "conflict"]
    assert asked["conflicts"] == [
        {
            "field": "due_at",
            "mine": {"date": "2026-02-09", "time": "12:00:00"},
            "platform": {"date": "2026-02-20", "time": "12:00:00"},
            "edited": False,
            "refused": "tasks.repeat_ends_before_due",
        }
    ]
    task = await api.call("GET", f"/tasks/{reading['id']}")
    assert (task["due_date"], task["repeat"]["until"]) == ("2026-02-09", "2026-02-12")
    # Taking it says why it can't be taken while the repeat ends first.
    url = f"/lms/sync/items/{asked['id']}/fields/due_at:resolve"
    r = await api.call("POST", url, 422, json={"choice": "platform"})
    assert r["error"]["code"] == "tasks.repeat_ends_before_due"
    await api.call(
        "PATCH", f"/tasks/{reading['id']}", json={"repeat": weekly | {"until": "2026-02-27"}}
    )
    status = await api.call("POST", url, json={"choice": "platform"})
    assert [i for i in status["pending"] if i["kind"] == "conflict"] == []
    assert (await api.call("GET", f"/tasks/{reading['id']}"))["due_date"] == "2026-02-20"


async def test_fields_the_user_does_not_follow_are_asked_about_one_by_one(
    api: Api, fake: FakeProvider
):
    program_id, course = await _course(api, "a1")
    await api.call(
        "PATCH",
        "/me/settings/lms",
        json={"values": {"follow_due_at": False, "follow_title": False}},
    )
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(
        update={"name": "Lab 1 (revised)", "due_at": datetime(2026, 2, 13, 4, 59, tzinfo=UTC)}
    )
    status = await api.sync(program_id)
    assert status["recent"] == []
    [asked] = [i for i in status["pending"] if i["kind"] == "conflict"]
    assert asked["conflicts"] == [
        {"field": "title", "mine": "Lab 1", "platform": "Lab 1 (revised)", "edited": False},
        {
            "field": "due_at",
            "mine": {"date": "2026-02-06", "time": "23:59:00"},
            "platform": {"date": "2026-02-12", "time": "23:59:00"},
            "edited": False,
        },
    ]
    assert (await _assessments(api, course))["a1"]["due_date"] == "2026-02-06"
    # Each field is answered on its own; the other one still waits.
    status = await api.call(
        "POST", f"/lms/sync/items/{asked['id']}/fields/due_at:resolve", json={"choice": "platform"}
    )
    [still] = [i for i in status["pending"] if i["kind"] == "conflict"]
    assert [c["field"] for c in still["conflicts"]] == ["title"]
    status = await api.call(
        "POST", f"/lms/sync/items/{asked['id']}/fields/title:resolve", json={"choice": "mine"}
    )
    assert [i for i in status["pending"] if i["kind"] == "conflict"] == []
    lab = (await _assessments(api, course))["a1"]
    assert (lab["title"], lab["due_date"]) == ("Lab 1", "2026-02-12")
    assert (await api.sync(program_id))["pending"] == status["pending"]


async def test_what_changed_again_since_is_neither_asked_about_nor_undone(
    api: Api, fake: FakeProvider, clock: Clock
):
    program_id, course = await _course(api, "a1")
    labs = fake.course_assignments["101"]
    original = labs[0]
    lab = (await _assessments(api, course))["a1"]
    # Both sides renamed it: asked. The platform took its name back: nothing left to ask.
    await api.call("PATCH", f"/assessments/{lab['id']}", json={"title": "Lab 1 (mine)"})
    labs[0] = original.model_copy(update={"name": "Lab 1 (v2)"})

    def asked(status: dict[str, Any]) -> list[dict[str, Any]]:
        return [i for i in status["pending"] if i["kind"] == "conflict"]

    assert len(asked(await api.sync(program_id))) == 1
    labs[0] = original
    assert asked(await api.sync(program_id)) == []

    # Moved twice: only the newer move can be undone, and not once the user moved it too.
    labs[0] = original.model_copy(update={"due_at": datetime(2026, 2, 13, 4, 59, tzinfo=UTC)})
    await api.sync(program_id)
    clock.advance(minutes=1)
    labs[0] = original.model_copy(update={"due_at": datetime(2026, 2, 14, 4, 59, tzinfo=UTC)})
    status = await api.sync(program_id)
    first, second = sorted(
        (c for c in status["recent"] if c["field"] == "due_at"), key=lambda c: c["at"]
    )
    assert (first["toggleable"], second["toggleable"]) == (False, True)
    err = await api.call("POST", f"/lms/sync/changes/{first['id']}:revert", 409)
    assert err["error"]["code"] == "lms.sync_change_outdated"
    await api.call("PATCH", f"/assessments/{lab['id']}", json={"due_date": "2026-02-20"})
    status = await api.status(program_id)
    assert not next(c for c in status["recent"] if c["id"] == second["id"])["toggleable"]
    err = await api.call("POST", f"/lms/sync/changes/{second['id']}:revert", 409)
    assert err["error"]["code"] == "lms.sync_change_outdated"
    assert (await _assessments(api, course))["a1"]["due_date"] == "2026-02-20"


async def test_a_new_grade_is_applied_and_announced(api: Api, app: FastAPI, fake: FakeProvider):
    program_id, course = await _course(api, "a1", "a2")
    user_id = (await api.call("GET", "/account/me"))["id"]
    labs = fake.course_assignments["101"]
    labs[1] = labs[1].model_copy(update={"submission": Submission(score=27)})
    with collect_events(app, user_id) as messages:
        await api.sync(program_id)
    lab2 = (await _assessments(api, course))["a2"]
    assert (lab2["points_earned"], lab2["points_possible"]) == (27, 30)
    [synced] = [m["data"] for m in messages if m["type"] == engine.SYNCED]
    assert synced["applied"] == [
        {
            "change_id": synced["applied"][0]["change_id"],
            "ref_id": synced["applied"][0]["ref_id"],
            "name": "Lab 2",
            "field": "score",
            "external_id": "a2",
        }
    ]
    # Told once: the next sync finds nothing to do.
    with collect_events(app, user_id) as messages:
        await api.sync(program_id)
    [synced] = [m["data"] for m in messages if m["type"] == engine.SYNCED]
    assert synced["applied"] == []


async def test_an_excused_assignment_is_not_counted(api: Api, fake: FakeProvider):
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(update={"submission": Submission(excused=True)})
    # Excused when it is imported: it comes in not counted.
    program_id, course = await _course(api, "a1", "a2")
    assert (await _assessments(api, course))["a1"]["dropped"] is True
    # Excused later: followed with the grade.
    labs[1] = labs[1].model_copy(update={"submission": Submission(excused=True)})
    await api.sync(program_id)
    assert (await _assessments(api, course))["a2"]["dropped"] is True
    # The excuse taken back, and the user counted Lab 1 again themselves: Lab 2 counts again,
    # Lab 1 stays as the user set it.
    lab1 = (await _assessments(api, course))["a1"]
    await api.call("PATCH", f"/assessments/{lab1['id']}", json={"dropped": False})
    labs[1] = labs[1].model_copy(update={"submission": None})
    await api.sync(program_id)
    found = await _assessments(api, course)
    assert (found["a1"]["dropped"], found["a2"]["dropped"]) == (False, False)
    # Not following grades: asked about instead.
    await api.call("PATCH", "/me/settings/lms", json={"values": {"follow_score": False}})
    labs[1] = labs[1].model_copy(update={"submission": Submission(excused=True)})
    [asked] = [i for i in (await api.sync(program_id))["pending"] if i["kind"] == "conflict"]
    assert [c["field"] for c in asked["conflicts"]] == ["dropped"]
    assert (await _assessments(api, course))["a2"]["dropped"] is False


async def test_a_new_course_total_refreshes_the_assignments(
    api: Api, app: FastAPI, fake: FakeProvider, clock: Clock
):
    """Only the course total changed on the platform: what shows it is told to refresh."""
    program_id, course = await _course(api, "a1")
    user_id = (await api.call("GET", "/account/me"))["id"]

    async def told() -> bool:
        clock.advance(minutes=1)
        with collect_events(app, user_id) as messages:
            await api.sync(program_id)
        return stage.ASSIGNMENTS_UPDATED in {m["type"] for m in messages}

    await told()
    assert not await told()  # nothing changed
    fake.total = CourseTotal(score=78.0, grade="C+")
    assert await told()
    got = await api.call(
        "GET", f"/courses/{course}/lms/assignments", params={"include_total": True}
    )
    assert (got["total"]["score"], got["total"]["grade"]) == (78.0, "C+")


async def test_new_assignments_wait_for_the_user(api: Api, fake: FakeProvider):
    program_id, course = await _course(api, "a1")
    labs = fake.course_assignments["101"]
    # One already due is not offered: the user can still import it from the platform's list.
    labs.append(
        labs[0].model_copy(update={"external_id": "a4", "name": "Quiz 0",
                                   "due_at": datetime(2026, 1, 10, tzinfo=UTC)})
    )  # fmt: skip
    status = await api.sync(program_id)
    assert [(i["kind"], i["title"]) for i in status["pending"]] == [
        ("new", "Lab 2"),
        ("new", "Midterm"),
    ]
    lab2, midterm = status["pending"]

    # Ignored: listed apart, offered again on request.
    path = f"/programs/{program_id}/lms/sync:dismiss"
    status = await api.call("POST", path, json={"assignment_ids": [lab2["id"]]})
    assert [i["title"] for i in status["pending"]] == ["Midterm"]
    assert [i["title"] for i in status["ignored"]] == ["Lab 2"]
    # Still on the platform, it stays ignored and the round reads the course without error.
    status = await api.sync(program_id)
    assert [i["title"] for i in status["ignored"]] == ["Lab 2"]
    assert report(status) == set()
    status = await api.call("POST", path, json={"assignment_ids": [lab2["id"]], "dismissed": False})
    assert [i["title"] for i in status["pending"]] == ["Lab 2", "Midterm"]

    # Importing one takes it off the list; one gone from the platform goes too.
    await _import_assignments(api, course, "a3")
    assert [i["id"] for i in (await api.status(program_id))[
        "pending"
    ]] == [lab2["id"]]  # fmt: skip
    assert "a3" in await _assessments(api, course)
    del labs[1]
    status = await api.sync(program_id)
    assert (status["pending"], status["ignored"]) == ([], [])
    assert midterm["id"] != lab2["id"]


async def test_a_cut_off_list_keeps_new_and_ignored_assignments(api: Api, fake: FakeProvider):
    program_id, _ = await _course(api, "a1")
    status = await api.sync(program_id)
    lab2, _ = status["pending"]
    await api.call(
        "POST", f"/programs/{program_id}/lms/sync:dismiss", json={"assignment_ids": [lab2["id"]]}
    )
    fake.truncated = True
    del fake.course_assignments["101"][1:]
    status = await api.sync(program_id)
    assert [i["title"] for i in status["pending"]] == ["Midterm"]
    assert [i["title"] for i in status["ignored"]] == ["Lab 2"]


async def test_an_assignment_gone_from_the_platform_is_kept_or_deleted(
    api: Api, fake: FakeProvider
):
    program_id, course = await _course(api, "a1", "a2", "a3")
    labs = fake.course_assignments["101"]
    del labs[:2]
    status = await api.sync(program_id)
    assert [(i["kind"], i["title"]) for i in status["pending"]] == [
        ("removed", "Lab 1"),
        ("removed", "Lab 2"),
    ]
    lab1, lab2 = status["pending"]
    before = await _assessments(api, course)
    await api.call("POST", f"/lms/sync/items/{lab1['id']}:resolve", json={"choice": "keep"})
    status = await api.call(
        "POST", f"/lms/sync/items/{lab2['id']}:resolve", json={"choice": "delete"}
    )
    assert status["pending"] == []
    items = (await api.call("GET", f"/courses/{course}/assessments"))["items"]
    # Kept as made by hand; the other one is gone.
    assert [(a["id"], a["source_ref"]) for a in items if a["title"].startswith("Lab")] == [
        (before["a1"]["id"], None)
    ]


async def test_hidden_quizzes_do_not_fail_the_assignments(api: Api, fake: FakeProvider):
    """The instructor hid the quizzes (Canvas refuses their list): the assignments still sync,
    a quiz among them keeps what was last read of it, and nothing is reported as failed."""
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(update={"quiz_id": "q1"})
    program_id, course = await _course(api, "a1")
    fake.quizzes_hidden = True
    status = await api.sync(program_id)
    assert report(status) == set()
    assert "a1" in await _assessments(api, course)


async def test_imported_assignments_are_read_alone_while_their_list_is_closed(
    api: Api, fake: FakeProvider, clock: Clock
):
    """The assignments closed on the platform (M09 table 3c, row 10): each imported one is read
    on its own. Not found: gone, asked about. Refused: can't be told, kept and listed as
    unreadable. There: as it was."""
    program_id, course = await _course(api, "a1", "a2", "a3")
    fake.assignments_hidden = True
    labs = fake.course_assignments["101"]
    del labs[0]
    fake.refused_assignments = {"a2"}
    clock.advance(days=2)
    status = await api.sync(program_id)
    assert [(i["kind"], i["title"]) for i in status["pending"]] == [("removed", "Lab 1")]
    assert [(u["kind"], u["title"]) for u in status["unreadable"]] == [("assignment", "Lab 2")]
    assert {"a2", "a3"} <= set(await _assessments(api, course))

    # Open again: listed, so there; nothing is unreadable any more.
    fake.assignments_hidden = False
    fake.refused_assignments = set()
    clock.advance(minutes=1)
    status = await api.sync(program_id)
    assert status["unreadable"] == []


async def test_a_bound_assessment_fills_in_what_it_lacks_and_asks_about_the_rest(
    api: Api, fake: FakeProvider
):
    program_id, course = await _course(api)
    labs = fake.course_assignments["101"]
    labs.append(
        labs[1].model_copy(update={"external_id": "a6", "name": "Essay", "group_id": "g9",
                                   "submission": Submission(score=20)})
    )  # fmt: skip
    made = await api.call(
        "POST", f"/courses/{course}/assessments", json={"title": "My essay", "weight": 3}
    )
    await api.call("PUT", f"/assessments/{made['id']}/lms-assignment", json={"assignment_id": "a6"})
    status = await api.sync(program_id)
    essay = next(
        a
        for a in (await api.call("GET", f"/courses/{course}/assessments"))["items"]
        if a["id"] == made["id"]
    )
    # Its name stays; the due date and grade it lacked come; its weight differs: asked.
    assert (essay["title"], essay["due_date"], essay["points_earned"]) == (
        "My essay",
        "2026-02-20",
        20,
    )
    assert {c["field"] for c in status["recent"]} == {"due_at", "score"}
    [asked] = [i for i in status["pending"] if i["kind"] == "conflict"]
    assert [c["field"] for c in asked["conflicts"]] == ["weight"]


async def test_a_course_that_cannot_be_read_keeps_its_error(
    api: Api,
    fake: FakeProvider,
    monkeypatch: pytest.MonkeyPatch,
    expect_sync_failures: SyncFailures,
):
    program_id, course = await _course(api, "a1")
    await api.sync(program_id)

    async def moved(*_: Any) -> Any:
        raise lms_error("lms.invalid_config", field="base_url", reason="redirect")

    with monkeypatch.context() as mp:
        mp.setattr(type(fake), "get_course", moved)
        fake.calls.clear()
        status = await api.sync(program_id)
    # The other stages would fail the same way: not tried.
    assert not any(kind == "assignments" for kind, _ in fake.calls)
    # About the connection: told there, not by course (M09 表 5c, row 1).
    assert report(status) == set()
    assert status["connection_error"] == "lms.invalid_config"

    # A bug in the provider is about that one read too (M09 table 2, row 20; table 5b, row 3):
    # the area is not read this round, the other stages run, and its stage reports it as
    # Semestra's own problem (it will happen every round); a sync that works clears it.
    async def broken(*_: Any) -> Any:
        raise RuntimeError("provider bug")

    with monkeypatch.context() as mp:
        mp.setattr(type(fake), "assignments", broken)
        fake.calls.clear()
        status = await api.sync(program_id)
    assert report(status) == {(4, "assignments", "common.internal")}
    [problem] = status["problems"]
    assert problem["reads"] == ["assignments"]
    assert problem["request_id"] == expect_sync_failures.seen[0]["request_id"]
    assert expect_sync_failures.events() == ["lms.provider_failed"]
    assert any(kind == "announcements" for kind, _ in fake.calls)
    assert status["connection_error"] is None
    status = await api.sync(program_id, course)
    assert report(status) == set()
    assert status["synced_at"] is not None


async def test_the_scheduler_syncs_what_is_due(api: Api, app: FastAPI, clock: Clock):
    program_id, _ = await _course(api)

    async def due() -> int:
        async with system_ctx(app.state) as ctx:
            await schedule.sync_due(ctx)
            await ctx.commit()
        status = await api.status(program_id)
        await api.run_jobs()
        assert status["round"] is None  # the background's own: no progress shown
        return int(status["syncing"])

    assert await due() == 1  # never synced
    # The status line shows it, not the list of jobs.
    assert (await api.call("GET", "/jobs?with_active=true"))["items"] == []
    clock.advance(hours=1)
    assert await due() == 0  # every 6 hours by default
    await api.call("PATCH", "/me/settings/lms", json={"values": {"sync_every": "1h"}})
    clock.advance(minutes=1)
    assert await due() == 1
    # Opening the app syncs what was not synced in the last half hour.
    queued = await api.call("POST", f"/programs/{program_id}/lms/sync", json={})
    assert queued["queued"] == 0
    # An account not used for weeks is left until it comes back, unless it hears of the
    # platform's news on a device.
    clock.advance(days=15)

    async def queued_while_away() -> bool:
        async with system_ctx(app.state) as ctx:
            await schedule.sync_due(ctx)
            await ctx.commit()
        async with system_ctx(app.state) as ctx:
            found = await ctx.run(
                lambda c: c.db.scalar(
                    select(CoreJob.id).where(
                        CoreJob.kind == schedule.JOB, CoreJob.status == "pending"
                    )
                )
            )
        await api.run_jobs()
        return found is not None

    assert not await queued_while_away()
    with patch.object(notifications, "users_with_devices", lambda _c, u: set(u)):
        assert await queued_while_away()


async def test_a_settings_change_queues_first_syncs_before_the_one_already_synced(
    api: Api, fake: FakeProvider
):
    program_id, term_id, _ = await setup_program(api)
    await api.link(await api.course(program_id, term_id), "101")
    await api.sync(program_id)
    await api.link(await api.course(program_id, term_id), "102")
    fake.calls.clear()
    body = {"scope_type": "program", "scope_id": program_id, "values": {"entry_folders": False}}
    await api.call("PATCH", "/me/settings/lms.materials", json=body)
    await api.run_jobs()
    assert [ext for kind, ext in fake.calls if kind == "get_course"] == ["102", "101"]


async def test_a_sync_the_user_asks_for_counts_its_courses(
    api: Api, app: FastAPI, monkeypatch: pytest.MonkeyPatch
):
    program_id, term_id, _ = await setup_program(api)
    for external_id in ("101", "102"):
        await api.link(await api.course(program_id, term_id), external_id)
    path = f"/programs/{program_id}/lms/sync"
    await api.call("POST", path, json={"force": True})
    assert (await api.call("GET", path))["round"] == {"done": 0, "total": 2}
    assert await app.state.jobs.run_one(BACKGROUND) is True
    assert (await api.call("GET", path))["round"] == {"done": 1, "total": 2}
    # Asked again meanwhile: the course synced again is still one of the two.
    monkeypatch.setattr(schedule, "COOLDOWN", timedelta(0))
    await api.call("POST", path, json={"force": True})
    assert (await api.call("GET", path))["round"]["total"] == 2
    await api.run_jobs()
    assert (await api.call("GET", path))["round"] is None


async def test_the_server_sets_the_shortest_interval(api: Api, app: FastAPI, clock: Clock):
    program_id, _ = await _course(api)

    async def offered() -> list[str]:
        schemas = (await api.call("GET", "/me/settings-schemas"))["items"]
        lms = next(s for s in schemas if s["namespace"] == "lms")
        return lms["json_schema"]["properties"]["sync_every"]["enum"]

    assert await offered() == ["15m", "30m", "1h", "6h", "1d"]
    await api.call("PATCH", "/me/settings/lms", json={"values": {"sync_every": "15m"}})
    await api.sync(program_id)
    app.state.settings = app.state.settings.model_copy(update={"lms_sync_min_interval": "1h"})
    assert await offered() == ["1h", "6h", "1d"]
    # A shorter choice saved before counts as the server's shortest.
    clock.advance(minutes=30)
    async with system_ctx(app.state) as ctx:
        await schedule.sync_due(ctx)
        await ctx.commit()
    assert not (await api.status(program_id))["syncing"]


async def test_the_shortest_interval_holds_when_the_app_asks(
    api: Api, app: FastAPI, fake: FakeProvider, clock: Clock, monkeypatch: pytest.MonkeyPatch
):
    program_id, _ = await _course(api)
    monkeypatch.setattr(schedule, "COOLDOWN", timedelta(minutes=1))
    app.state.settings = app.state.settings.model_copy(update={"lms_sync_min_interval": "1h"})
    path = f"/programs/{program_id}/lms/sync"
    assert (await api.call("POST", path, json={"force": True}))["queued"] == 1
    await api.run_jobs()
    # "Sync now" again right away does nothing; a minute later it syncs.
    assert (await api.call("POST", path, json={"force": True}))["queued"] == 0
    clock.advance(minutes=1)
    assert (await api.call("POST", path, json={"force": True}))["queued"] == 1

    # A sync that failed can be tried again right away.
    async def broken(*_: Any) -> Any:
        raise lms_error("lms.forbidden")

    with monkeypatch.context() as mp:
        mp.setattr(type(fake), "get_course", broken)
        await api.run_jobs()
    assert (await api.call("POST", path, json={"force": True}))["queued"] == 1
    await api.run_jobs()
    # Opening the app waits for the server's shortest interval, not just half an hour.
    clock.advance(minutes=40)
    assert (await api.call("POST", path, json={}))["queued"] == 0
    clock.advance(minutes=20)
    assert (await api.call("POST", path, json={}))["queued"] == 1


async def test_a_field_set_apart_from_the_platform_can_follow_it_again(
    api: Api, fake: FakeProvider
):
    program_id, course = await _course(api, "a1")
    lab = (await _assessments(api, course))["a1"]
    await api.call("PATCH", f"/assessments/{lab['id']}", json={"due_date": "2026-02-04"})
    status = await api.sync(program_id)
    assert all(i["kind"] == "new" for i in status["pending"])
    [moved] = status["different"]
    assert moved == {
        "id": moved["id"],
        "course_id": course,
        "course": moved["course"],
        "title": "Lab 1",
        "field": "due_at",
        "mine": {"date": "2026-02-04", "time": "23:59:00"},
        "platform": {"date": "2026-02-06", "time": "23:59:00"},
        "out_of_range": False,
        "target_kind": "assessment",
        "target_id": lab["id"],
    }

    # Nothing asks about it, so there is no keeping it: it only can take the platform's back.
    path = f"/lms/sync/items/{moved['id']}/fields/due_at:resolve"
    await api.call("POST", path, 409, json={"choice": "mine"})
    status = await api.call("POST", path, json={"choice": "platform"})
    assert status["different"] == []
    assert (await _assessments(api, course))["a1"]["due_date"] == "2026-02-06"
    # Taking the platform's value is a change like the sync's, so it can be put back.
    [change] = status["recent"]
    assert (change["field"], change["toggleable"]) == ("due_at", True)
    status = await api.call("POST", f"/lms/sync/changes/{change['id']}:revert")
    assert (await _assessments(api, course))["a1"]["due_date"] == "2026-02-04"
    # Put back, it is offered once: as the change to apply again, not also as different.
    assert status["different"] == []
    assert next(c for c in status["recent"] if c["id"] == change["id"])["reverted"]

    # A field the platform asks about is pending, not listed; one that matches has nothing to do.
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(update={"due_at": datetime(2026, 2, 13, 4, 59, tzinfo=UTC)})
    status = await api.sync(program_id)
    assert [i["kind"] for i in status["pending"] if i["kind"] != "new"] == ["conflict"]
    assert status["different"] == []
    err = await api.call(
        "POST",
        f"/lms/sync/items/{moved['id']}/fields/title:resolve",
        409,
        json={"choice": "platform"},
    )
    assert err["error"]["code"] == "lms.sync_nothing_to_resolve"


async def test_due_times_compare_to_the_minute(api: Api, fake: FakeProvider):
    """Canvas's default due time is 23:59:59; Semestra keeps no seconds."""
    labs = fake.course_assignments["101"]
    labs[0] = labs[0].model_copy(update={"due_at": datetime(2026, 2, 7, 4, 59, 59, tzinfo=UTC)})
    program_id, course = await _course(api, "a1")
    lab = (await _assessments(api, course))["a1"]
    # Saved again as the edit dialog sends it.
    await api.call(
        "PATCH", f"/assessments/{lab['id']}", json={"due_date": "2026-02-06", "due_time": "23:59"}
    )
    status = await api.sync(program_id)
    assert status["different"] == []
    labs[0] = labs[0].model_copy(update={"due_at": datetime(2026, 2, 8, 4, 59, 59, tzinfo=UTC)})
    status = await api.sync(program_id)
    assert [i for i in status["pending"] if i["kind"] == "conflict"] == []
    assert (await _assessments(api, course))["a1"]["due_date"] == "2026-02-07"


async def test_a_grade_taken_back_on_the_platform_is_no_longer_offered(
    api: Api, fake: FakeProvider
):
    program_id, course = await _course(api, "a2")
    lab = (await _assessments(api, course))["a2"]
    await api.call("PATCH", f"/assessments/{lab['id']}", json={"score_percentage": 50})
    labs = fake.course_assignments["101"]
    labs[1] = labs[1].model_copy(update={"submission": Submission(score=27)})
    [asked] = [i for i in (await api.sync(program_id))["pending"] if i["kind"] == "conflict"]
    assert [c["field"] for c in asked["conflicts"]] == ["score"]
    labs[1] = labs[1].model_copy(update={"submission": None})
    status = await api.sync(program_id)
    assert [i for i in status["pending"] if i["kind"] == "conflict"] == []
    assert status["different"] == []


async def test_editing_an_imported_item_refreshes_the_sync_panel(api: Api, app: FastAPI):
    program_id, course = await _course(api, "a1")
    user_id = (await api.call("GET", "/account/me"))["id"]
    lab = (await _assessments(api, course))["a1"]

    def told(messages: list[dict[str, Any]]) -> list[Any]:
        return [m["data"] for m in messages if m["type"] == stage.UPDATED]

    with collect_events(app, user_id) as messages:
        await api.call("PATCH", f"/assessments/{lab['id']}", json={"note": "bring a calculator"})
    assert told(messages) == []
    with collect_events(app, user_id) as messages:
        await api.call("PATCH", f"/assessments/{lab['id']}", json={"title": "Lab one"})
    assert told(messages) == [{"program_id": program_id}]
    with collect_events(app, user_id) as messages:
        await api.call("DELETE", f"/assessments/{lab['id']}")
    assert told(messages) == [{"program_id": program_id}]


async def test_imported_items_follow_their_due_when_the_program_changes_zone(
    api: Api, fake: FakeProvider
):
    """An assessment and a to-do keep a wall-clock due in the Program's zone (M03 §2); the
    platform's due is a moment, so a change of zone reads it anew at once. That is not a change
    on the platform: nothing is logged or asked, and a due the user set stays theirs."""
    due = datetime(2026, 3, 6, 4, 59, tzinfo=UTC)
    fake.course_assignments["101"] += [
        Assignment(external_id="a4", name="Reading 9", points=0, due_at=due),
        Assignment(external_id="a5", name="Quiz 9", points=10, due_at=due),
        Assignment(external_id="a6", name="Quiz 10", points=10, due_at=due),
    ]
    program_id, course = await _course(api, "a4", "a5", "a6")
    tasks = (await api.call("GET", f"/programs/{program_id}/tasks"))["items"]
    [reading] = [t for t in tasks if t["title"] == "Reading 9"]
    assert (reading["due_date"], reading["due_time"]) == ("2026-03-05", "23:59:00")
    quiz = (await _assessments(api, course))["a5"]
    assert (quiz["due_date"], quiz["due_time"]) == ("2026-03-05", "23:59:00")
    mine = (await _assessments(api, course))["a6"]
    await api.call(
        "PATCH", f"/assessments/{mine['id']}", json={"due_date": "2026-03-04", "due_time": None}
    )
    await api.call("PATCH", f"/programs/{program_id}", json={"timezone": "America/Vancouver"})
    reading = await api.call("GET", f"/tasks/{reading['id']}")
    assert (reading["due_date"], reading["due_time"]) == ("2026-03-05", "20:59:00")
    after = await _assessments(api, course)
    assert (after["a5"]["due_date"], after["a5"]["due_time"]) == ("2026-03-05", "20:59:00")
    assert (after["a6"]["due_date"], after["a6"]["due_time"]) == ("2026-03-04", None)
    status = await api.sync(program_id)
    assert [i for i in status["pending"] if i["kind"] == "conflict"] == []
    assert status["recent"] == []
    assert [(d["title"], d["field"]) for d in status["different"]] == [("Quiz 10", "due_at")]
    after = await _assessments(api, course)
    assert (after["a5"]["due_date"], after["a5"]["due_time"]) == ("2026-03-05", "20:59:00")


async def test_the_mirror_changes_only_with_the_platform(
    api: Api, app: FastAPI, fake: FakeProvider, clock: Clock
):
    """Rows are written only when their facts change (M09 §4.5): a round where nothing changed
    on the platform tells nobody the assignments changed."""
    program_id, _ = await _course(api)
    await api.sync(program_id)
    user_id = (await api.call("GET", "/account/me"))["id"]
    clock.advance(minutes=1)
    with collect_events(app, user_id) as events:
        await api.sync(program_id)
    assert [e for e in events if e["type"] == "lms.assignments.updated"] == []
    fake.course_assignments["101"][1].name = "Lab 2 (revised)"
    clock.advance(minutes=1)
    with collect_events(app, user_id) as events:
        await api.sync(program_id)
    assert [e["type"] for e in events].count("lms.assignments.updated") == 1


async def test_a_course_as_kept_is_neither_written_nor_announced(
    api: Api, app: FastAPI, fake: FakeProvider, clock: Clock
):
    """The course stage writes the course's name, code, term and address only when the platform
    changed them: a round that finds them as kept tells nobody the link changed and keeps the
    course's overview read, which would otherwise be read from the platform again."""
    program_id, course = await _course(api)
    await api.sync(program_id)
    user_id = (await api.call("GET", "/account/me"))["id"]
    await api.call("GET", f"/courses/{course}/lms")
    clock.advance(minutes=1)
    with collect_events(app, user_id) as events:
        await api.sync(program_id)
    assert "lms.course.link_updated" not in [e["type"] for e in events]
    reads = len(fake.calls)
    await api.call("GET", f"/courses/{course}/lms")
    assert fake.calls[reads:] == []

    fake.courses[0] = fake.courses[0].model_copy(update={"name": "Computer Fundamentals II"})
    clock.advance(minutes=1)
    with collect_events(app, user_id) as events:
        await api.sync(program_id)
    changed = [e for e in events if e["type"] == "lms.course.link_updated"]
    assert [e["data"] for e in changed] == [{"course_id": course, "program_id": program_id}]
    assert (await api.call("GET", f"/courses/{course}/lms-link"))["link"]["external_name"] == (
        "Computer Fundamentals II"
    )
    reads = len(fake.calls)
    await api.call("GET", f"/courses/{course}/lms")
    assert [name for name, _ in fake.calls[reads:]] == ["get_course"]


async def test_a_read_that_adds_to_the_list_failing_keeps_what_it_gave(
    api: Api, fake: FakeProvider, monkeypatch: pytest.MonkeyPatch, clock: Clock
):
    """The course's submissions not read this round: the assignments are written, the
    submissions stay as last read, and the panel tells it (M09 §4.5, 表 5c row 7)."""
    from semestra.modules.lms.schemas.dto import SubmissionComment, SubmissionDetail

    program_id, course = await _course(api, "a1")
    fake.course_submissions["101"] = [
        SubmissionDetail(
            external_id="s1",
            assignment_id="a1",
            score=9,
            comments=[SubmissionComment(id="1", author="Prof", comment="Good")],
        )
    ]
    await api.sync(program_id)
    read = clock.now

    async def refused(*_: Any) -> Any:
        raise lms_error("lms.forbidden")

    monkeypatch.setattr(type(fake), "submissions", refused)
    fake.course_assignments["101"][0].name = "Lab 1 (revised)"
    clock.advance(minutes=1)
    status = await api.sync(program_id)
    assert report(status) == {(7, ("submissions",), "lms.forbidden")}
    lab = await api.call("GET", f"/courses/{course}/lms/assignments/a1")
    assert lab["assignment"]["name"] == "Lab 1 (revised)"
    assert lab["submission"]["comments"][0]["comment"] == "Good"
    # The assignment itself is up to date; its submission is as of the last read.
    assert lab["stale"] is False
    assert datetime.fromisoformat(lab["submission_as_of"]) == read


async def test_unimported_assignments_of_a_closed_list_are_one_row(
    api: Api, fake: FakeProvider, clock: Clock
):
    """Not read one by one (M09 table 3c, row 10): kept, and listed as one row per course."""
    program_id, course = await _course(api, "a1")
    await api.sync(program_id)
    whole = clock.now
    fake.assignments_hidden = True
    clock.advance(days=2)
    status = await api.sync(program_id)
    [row] = [u for u in status["unreadable"] if u["kind"] == "area"]
    assert (row["course_id"], row["area"], row["count"]) == (course, "assignments", 2)
    assert datetime.fromisoformat(row["since"]) == whole
    # Still there to read, as last read.
    assert (await api.call("GET", f"/courses/{course}/lms/assignments/a2"))["source"] == "mirror"


async def test_a_course_not_syncing_reads_its_assignments_now(
    api: Api, fake: FakeProvider, clock: Clock
):
    """The mirror is no longer kept up: reads go to the platform (M09 §4.4), through the
    short-lived read cache."""
    program_id, course = await _course(api)
    await api.sync(program_id)
    await api.call("PATCH", f"/courses/{course}/lms-link", json={"sync_enabled": False})
    fake.course_assignments["101"][0].name = "Lab 1 (revised)"
    clock.advance(minutes=6)
    listed = await api.call("GET", f"/courses/{course}/lms/assignments")
    assert listed["source"] == "live"
    assert listed["items"][0]["name"] == "Lab 1 (revised)"


async def test_a_platform_value_semestra_cannot_hold_is_fitted_or_set_apart(
    api: Api, fake: FakeProvider, clock: Clock
):
    """M09 表 5c, "平台的值放不进 Semestra": a title too long is cut to fit; a weight out of
    range is not written, the field keeps its default and is listed as set apart from the
    platform, and follows again once the platform's value is back in range. Neither fails."""
    labs = fake.course_assignments["101"]
    long = "Midterm " + "x" * 300
    labs[2] = labs[2].model_copy(update={"name": long, "group_weight": 150})
    program_id, course = await _course(api, "a3")
    midterm = (await _assessments(api, course))["a3"]
    assert midterm["title"].endswith("…")
    assert long.startswith(midterm["title"][:-1])
    assert midterm["weight"] == 0
    status = await api.sync(program_id)
    assert report(status) == set()
    [apart] = status["different"]
    assert (apart["field"], apart["platform"], apart["out_of_range"]) == ("weight", 150, True)
    assert (await _assessments(api, course))["a3"]["weight"] == 0

    # Back in range: followed like any change of the platform.
    labs[2] = labs[2].model_copy(update={"group_weight": 60})
    clock.advance(minutes=1)
    status = await api.sync(program_id)
    assert status["different"] == []
    assert (await _assessments(api, course))["a3"]["weight"] == 60


async def test_a_stage_reads_the_lists_it_declares(
    api: Api, fake: FakeProvider, monkeypatch: pytest.MonkeyPatch
):
    """The lists the stages declare (`SyncStage.reads`) are read ahead, side by side, and taken
    by the stages with the same arguments: one declared but not read, or read but not declared
    (then not ahead of time), is a declaration that no longer says what the stage does."""
    ahead: ContextVar[bool] = ContextVar("ahead", default=False)
    early: list[str] = []
    late: list[str] = []
    kept: list[dict[Any, Any]] = []

    def recorded(method: str) -> Any:
        read = getattr(type(fake), method)

        @functools.wraps(read)
        async def run(*args: Any, **kwargs: Any) -> Any:
            (early if ahead.get() else late).append(method)
            return await read(*args, **kwargs)

        return round_shared(run)

    shared = [m for m in dir(CanvasProvider) if hasattr(getattr(CanvasProvider, m), "round_shared")]
    for method in shared:
        monkeypatch.setattr(type(fake), method, recorded(method))
    prefetch = engine.prefetch

    async def watched(io: Io, *args: Any) -> None:
        assert io.shared is not None
        kept.append(io.shared)
        ahead.set(True)
        try:
            await prefetch(io, *args)
        finally:
            ahead.set(False)

    monkeypatch.setattr(engine, "prefetch", watched)
    program_id, term_id, _ = await setup_program(api)
    await api.link(await api.course(program_id, term_id), "101")
    early.clear()
    late.clear()
    await api.sync(program_id)
    assert (sorted(early), late) == (sorted(shared), [])
    [answers] = kept
    assert [key for key in answers if str(key[0]).startswith("read:")] == []
