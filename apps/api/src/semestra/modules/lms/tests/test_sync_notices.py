"""What a course sync tells is new about assignments (M09 §4.3, for routines on events, M12
自动任务): a new assignment, a grade or teacher feedback, a moved due date. Nothing on the
course's first read."""

from datetime import datetime

import pytest
from fastapi import FastAPI

from semestra.modules.lms import sync
from semestra.modules.lms.schemas.dto import Assignment, SubmissionComment, SubmissionDetail
from semestra.modules.lms.tests.conftest import Api, FakeProvider, SyncFailures
from semestra.modules.lms.tests.test_announcements import _course
from semestra.testing import Clock, collect_events

pytestmark = pytest.mark.usefixtures("fake")


async def _told(api: Api, app: FastAPI, clock: Clock, program_id: str) -> set[tuple[str, str]]:
    user_id = (await api.call("GET", "/account/me"))["id"]
    clock.advance(hours=1)
    with collect_events(app, user_id) as messages:
        await api.sync(program_id)
    [synced] = [m["data"] for m in messages if m["type"] == sync.SYNCED]
    return {(n["kind"], n["external_id"]) for n in synced["notices"]}


async def test_new_assignments_grades_and_due_dates_are_told_after_the_first_read(
    api: Api, app: FastAPI, fake: FakeProvider, clock: Clock
):
    submissions = fake.course_submissions["101"] = [
        SubmissionDetail(external_id="s1", assignment_id="a1"),
        SubmissionDetail(external_id="s2", assignment_id="a2", score=20),
    ]
    program_id, _, _ = await _course(api)
    # The first read: what the course has is not news.
    assert await _told(api, app, clock, program_id) == set()

    listed = fake.course_assignments["101"]
    listed.append(
        Assignment(
            external_id="a4", name="Lab 4", points=10, group_id="g1", group_name="Labs",
            group_weight=20, due_at=datetime.fromisoformat("2026-03-06T23:59:00-05:00"),
        )
    )  # fmt: skip
    listed[2] = listed[2].model_copy(
        update={"due_at": datetime.fromisoformat("2026-03-03T10:00:00-05:00")}
    )
    submissions[0] = submissions[0].model_copy(update={"score": 9})
    submissions[1] = submissions[1].model_copy(
        update={"comments": [SubmissionComment(author="Prof", comment="See me")]}
    )
    assert await _told(api, app, clock, program_id) == {
        ("assignment", "a4"),
        ("due_changed", "a3"),
        ("grade", "a1"),  # graded
        ("grade", "a2"),  # new feedback, same score
    }
    # Told once: nothing changed since.
    assert await _told(api, app, clock, program_id) == set()


async def test_assignments_the_sync_missed_before_are_not_told_as_new(
    api: Api,
    app: FastAPI,
    fake: FakeProvider,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
    expect_sync_failures: SyncFailures,
):
    from semestra.modules.lms import sync_assignments

    program_id, _, _ = await _course(api)
    listed = fake.course_assignments["101"]
    lab4, lab5 = (
        Assignment(external_id=f"a{n}", name=f"Lab {n}", points=10, group_id="g1",
                   group_name="Labs", group_weight=20)
        for n in (4, 5)
    )  # fmt: skip
    # The first read is cut short: what it left out was there before, not news.
    fake.truncated = True
    assert await _told(api, app, clock, program_id) == set()
    fake.truncated = False
    listed.append(lab4)
    assert await _told(api, app, clock, program_id) == set()

    # One the sync could not write is not news once it is written.
    one = sync_assignments._one  # pyright: ignore[reportPrivateUsage]
    failing = True

    async def flaky(*args: object, **kwargs: object) -> None:
        if failing and args[3] == "a5":
            raise RuntimeError("bug")
        await one(*args, **kwargs)  # pyright: ignore[reportArgumentType]

    monkeypatch.setattr(sync_assignments, "_one", flaky)
    listed.append(lab5)
    assert await _told(api, app, clock, program_id) == set()
    assert [f["external_id"] for f in expect_sync_failures.seen] == ["a5"]
    failing = False
    assert await _told(api, app, clock, program_id) == set()
