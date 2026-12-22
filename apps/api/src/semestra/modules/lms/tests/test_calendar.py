"""Calendar events kept by the course sync (M09 §4.8): stored, following the platform, read by
the calendar without asking it; which courses' calendars were never read, or never could be."""

import asyncio
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import make_url, select

from semestra.core.context import system_ctx
from semestra.modules.lms import html
from semestra.modules.lms.schemas.dto import LmsCalendarEvent
from semestra.modules.lms.sync import schedule
from semestra.modules.lms.tests.conftest import Api, FakeProvider
from semestra.modules.lms.tests.test_lms import setup_program
from semestra.modules.notifications.models import NotificationsReminder
from semestra.modules.notifications.tests.test_notifications import Browser
from semestra.testing import Clock, collect_events

pytestmark = pytest.mark.usefixtures("fake")

WHEN = datetime(2026, 2, 6, 15, 0, tzinfo=UTC)


def event(external_id: str, course: str, title: str, at: datetime = WHEN, **kw: Any):
    return LmsCalendarEvent(
        external_id=external_id, external_course_id=course, title=title, start_at=at, **kw
    )


async def overlay(api: Api, program_id: str, start: str = "2026-02-01", end: str = "2026-02-10"):
    out = await api.call(
        "GET", f"/programs/{program_id}/calendar?start={start}&end={end}&sources=lms.events"
    )
    return sorted(i["title"] for i in out["items"])


async def _two_courses(api: Api) -> tuple[str, str, str]:
    program_id, term_id, _ = await setup_program(api)
    course_a = await api.course(program_id, term_id)
    course_b = await api.course(program_id, term_id, code="MAT186H1", title="Calculus")
    await api.link(course_a, "101")
    await api.link(course_b, "102")
    return program_id, course_a, course_b


async def test_the_calendar_shows_what_the_sync_kept_without_asking_the_platform(
    api: Api, fake: FakeProvider, app: FastAPI
):
    program_id, _, course_b = await _two_courses(api)
    fake.events = [
        event("e1", "101", "Review session", html="<p>Room <b>5</b></p>"),
        event("e2", "102", "Tutorial"),
        # Of any date: the sync keeps them all.
        event("e3", "101", "Orientation", datetime(2025, 12, 1, 15, tzinfo=UTC)),
    ]
    user_id = (await api.call("GET", "/account/me"))["id"]
    with collect_events(app, user_id) as seen:
        await api.sync(program_id)
    assert {"program_id": program_id} in [
        m["data"] for m in seen if m["type"] == "calendar.changed"
    ]
    fake.calls.clear()
    assert await overlay(api, program_id) == ["APS105H1 · Review session", "MAT186H1 · Tutorial"]
    assert await overlay(api, program_id, "2025-11-30", "2025-12-02") == ["APS105H1 · Orientation"]
    out = await api.call(
        "GET", f"/programs/{program_id}/calendar?start=2026-02-01&end=2026-02-10&sources=lms.events"
    )
    review = next(i for i in out["items"] if i["title"].endswith("Review session"))
    assert (review["meta"]["note"], review["kind"]) == ("Room 5", "event")
    assert not [c for c in fake.calls if c[0] == "calendar_events"]

    # Unreachable now, the calendar still shows what was kept.
    fake.calendar_error = "lms.unreachable"
    assert len(await overlay(api, program_id)) == 2

    # Sync off: the course leaves the calendar.
    await api.call("PATCH", f"/courses/{course_b}/lms-link", json={"sync_enabled": False})
    assert await overlay(api, program_id) == ["APS105H1 · Review session"]


async def test_the_kept_events_are_reminded_as_events(api: Api, fake: FakeProvider, app: FastAPI):
    program_id, course_a, course_b = await _two_courses(api)
    await api.call("POST", "/me/notifications/devices", json=Browser().subscription())
    # The clock is 2026-01-15 12:00 UTC; the "event" reminder is 30 minutes before by default.
    soon = datetime(2026, 1, 15, 14, 0, tzinfo=UTC)
    # The midterm is also a to-do of the course at the same time (10:00 in Toronto).
    await api.call(
        "POST",
        f"/programs/{program_id}/tasks",
        json={
            "title": "Midterm",
            "course_id": course_a,
            "due_date": "2026-01-15",
            "due_time": "10:00:00",
        },
    )
    fake.events = [
        event("e1", "101", "Office hours", soon, location="BA 2270"),
        event("e2", "102", "Tutorial", soon),
        # All day: no reminder.
        event("e3", "101", "Reading week", soon, all_day=True, all_day_date=soon.date()),
        # Reminded once, as the to-do.
        event("e4", "101", "Midterm", soon + timedelta(hours=1)),
    ]
    await api.sync(program_id)

    async def planned() -> list[tuple[str, datetime, object]]:
        async with system_ctx(app.state) as ctx:
            rows = await ctx.run(
                lambda c: c.db.scalars(
                    select(NotificationsReminder).where(NotificationsReminder.kind == "event")
                ).all()
            )
            return sorted((r.params["title"], r.fire_at, r.params["location"]) for r in rows)

    half_hour_before = soon - timedelta(minutes=30)
    assert await planned() == [
        ("APS105H1 · Office hours", half_hour_before, "BA 2270"),
        ("MAT186H1 · Tutorial", half_hour_before, None),
    ]
    # Sync off: the course's events leave the calendar and their reminders with them.
    await api.call("PATCH", f"/courses/{course_b}/lms-link", json={"sync_enabled": False})
    assert [title for title, _, _ in await planned()] == ["APS105H1 · Office hours"]


async def test_an_event_across_the_range_start_is_in_the_range(api: Api, fake: FakeProvider):
    program_id, _, _ = await _two_courses(api)
    late = datetime(2026, 2, 1, 4, 0, tzinfo=UTC)  # Saturday 23:00 in Toronto
    fake.events = [event("e1", "101", "Late lab", late, end_at=late + timedelta(hours=2))]
    await api.sync(program_id)
    # A week from Sunday (midnight in Toronto): it is still on then.
    assert await overlay(api, program_id, "2026-02-01", "2026-02-08") == ["APS105H1 · Late lab"]


async def test_the_kept_events_follow_the_platform(api: Api, fake: FakeProvider, app: FastAPI):
    program_id, _, _ = await _two_courses(api)
    fake.events = [event("e1", "101", "Review session"), event("e2", "101", "Office hours")]
    await api.sync(program_id)
    fake.events = [event("e1", "101", "Review session (moved)")]
    # A cut-off list does not say what it left out: nothing is deleted.
    fake.calendar_truncated = True
    await api.sync(program_id)
    assert await overlay(api, program_id) == [
        "APS105H1 · Office hours",
        "APS105H1 · Review session (moved)",
    ]
    # Read whole, what is not there has left.
    fake.calendar_truncated = False
    await api.sync(program_id)
    assert await overlay(api, program_id) == ["APS105H1 · Review session (moved)"]
    # Nothing changed: no event.
    user_id = (await api.call("GET", "/account/me"))["id"]
    with collect_events(app, user_id) as seen:
        await api.sync(program_id)
    assert not [e for e in seen if e["type"] == "calendar.changed"]


async def test_a_refused_calendar_list_leaves_the_kept_events(api: Api, fake: FakeProvider):
    # 表 2 第 17 行: not known (the calendar is no tab, so never closed by the instructor);
    # 表 3c 第 11 行: nothing is judged gone.
    program_id, _, _ = await _two_courses(api)
    fake.events = [event("e1", "101", "Review session")]
    await api.sync(program_id)
    fake.events = []
    fake.calendar_error = "lms.forbidden"
    await api.sync(program_id)
    assert await overlay(api, program_id) == ["APS105H1 · Review session"]


async def test_courses_whose_calendar_was_never_read_or_never_could_be(
    api: Api, fake: FakeProvider, clock: Clock
):
    program_id, _, _ = await _two_courses(api)

    async def counts() -> tuple[int, int]:
        clock.advance(minutes=2)
        status = await api.sync(program_id)
        return status["calendar_waiting"], status["calendar_unreadable"]

    status = await api.status(program_id)
    assert (status["calendar_waiting"], status["calendar_unreadable"]) == (2, 0)
    # A rate limit or an outage only kept it from this round: still to read.
    fake.calendar_error = "lms.rate_limited"
    assert await counts() == (2, 0)
    # Refused: tried and not read back.
    fake.calendar_error = "lms.forbidden"
    assert await counts() == (0, 2)
    # Read once, it stays read when a later round cannot read it.
    fake.calendar_error = None
    assert await counts() == (0, 0)
    fake.calendar_error = "lms.forbidden"
    assert await counts() == (0, 0)


async def test_a_course_that_cannot_be_read_tried_its_calendar(api: Api, fake: FakeProvider):
    program_id, _, _ = await _two_courses(api)
    fake.courses = [c for c in fake.courses if c.external_id != "102"]
    status = await api.sync(program_id)
    assert (status["calendar_waiting"], status["calendar_unreadable"]) == (0, 1)


async def test_an_ended_course_reads_only_its_calendar_the_first_time(api: Api, fake: FakeProvider):
    program_id, _ = await _ended_course(api)
    fake.events = [event("e1", "101", "Final exam", datetime(2025, 12, 10, 14, tzinfo=UTC))]
    fake.calls.clear()
    # Opening the Program reads it, though its term ended long ago: its calendar only.
    await _open(api, program_id)
    read = {c[0] for c in fake.calls}
    assert "calendar_events" in read
    assert not read & {"assignments", "my_submissions", "announcements", "course_files"}
    assert await overlay(api, program_id, "2025-12-09", "2025-12-11") == ["APS105H1 · Final exam"]
    # Read, it is left to the usual rules: not read again on opening.
    fake.calls.clear()
    await _open(api, program_id)
    assert not [c for c in fake.calls if c[0] == "calendar_events"]


async def test_an_ended_course_whose_calendar_cannot_be_read_says_why(api: Api, fake: FakeProvider):
    program_id, course = await _ended_course(api)
    fake.calendar_error = "lms.forbidden"
    await _open(api, program_id)
    status = await api.status(program_id)
    assert status["calendar_unreadable"] == 1
    # Of a course the sync no longer visits, only its calendar is told (M09 表 5c, row 7).
    [row] = status["unreadable"]
    assert (row["course_id"], row["parts"], row["code"]) == (course, ["calendar"], "lms.forbidden")


async def _ended_course(api: Api) -> tuple[str, str]:
    program_id, _, _ = await setup_program(api)
    term = {"name": "Fall 2025", "start_date": "2025-09-02", "end_date": "2025-12-05"}
    term_id = (await api.call("POST", f"/programs/{program_id}/terms", json=term))["term"]["id"]
    course = await api.course(program_id, term_id)
    await api.link(course, "101")
    await api.run_jobs()
    return program_id, course


async def _open(api: Api, program_id: str) -> None:
    await api.call("POST", f"/programs/{program_id}/lms/sync", json={"force": False})
    await api.run_jobs()


async def test_an_ended_course_kept_from_its_calendar_by_an_outage_reads_it_later(
    api: Api, fake: FakeProvider, clock: Clock
):
    program_id, _ = await _ended_course(api)
    fake.events = [event("e1", "101", "Final exam", datetime(2025, 12, 10, 14, tzinfo=UTC))]
    fake.calendar_error = "lms.unreachable"
    await _open(api, program_id)
    # Not asked again right away: an outage or a rate limit would only go on.
    fake.calls.clear()
    await _open(api, program_id)
    assert not [c for c in fake.calls if c[0] == "calendar_events"]
    # After the sync's shortest interval it is.
    fake.calendar_error = None
    clock.advance(hours=2)
    await _open(api, program_id)
    assert await overlay(api, program_id, "2025-12-09", "2025-12-11") == ["APS105H1 · Final exam"]


async def test_opening_a_program_reads_at_most_a_round_of_calendars(
    api: Api, fake: FakeProvider, monkeypatch: pytest.MonkeyPatch
):
    program_id, _ = await _ended_course(api)
    term = {"name": "Summer 2025", "start_date": "2025-05-05", "end_date": "2025-08-01"}
    term_id = (await api.call("POST", f"/programs/{program_id}/terms", json=term))["term"]["id"]
    other = await api.course(program_id, term_id, code="MAT186H1", title="Calculus")
    await api.link(other, "102")
    await api.run_jobs()
    monkeypatch.setattr(schedule, "PER_TICK", 1)
    fake.calls.clear()
    await _open(api, program_id)
    assert len([c for c in fake.calls if c[0] == "calendar_events"]) == 1
    status = await api.status(program_id)
    assert status["calendar_waiting"] == 1


async def test_the_subscription_feed_follows_the_kept_events(api: Api, fake: FakeProvider):
    """The feed's ETag is read from the stored rows (M04 §4): a sync that changed nothing keeps
    it, a changed event or a course leaving sync changes it."""
    program_id, _, course_b = await _two_courses(api)
    fake.events = [event("e1", "101", "Review session"), event("e2", "102", "Tutorial")]
    await api.sync(program_id)
    feed = await api.call(
        "POST", f"/programs/{program_id}/calendar-feed", json={"sources": ["lms"]}
    )
    path = feed["url"].removeprefix("https://test")

    async def etag() -> str:
        r = await api.client.get(path)
        assert r.status_code == 200
        return r.headers["etag"]

    first = await etag()
    await api.sync(program_id)
    assert (await api.client.get(path, headers={"If-None-Match": first})).status_code == 304
    fake.events = [event("e1", "101", "Review session (moved)"), event("e2", "102", "Tutorial")]
    await api.sync(program_id)
    second = await etag()
    assert second != first
    await api.call("PATCH", f"/courses/{course_b}/lms-link", json={"sync_enabled": False})
    assert await etag() != second


async def test_announcements_and_events_are_cleaned_before_the_write_lock(
    api: Api, app: FastAPI, fake: FakeProvider, monkeypatch: pytest.MonkeyPatch
):
    """Cleaning their HTML is the slowest part of writing one: done while the stage holds the
    write lock, every other write waits on it; done on the event loop, every request does."""
    program_id, _, _ = await _two_courses(api)
    fake.events = [event("e1", "101", "Review session", html="<p>Room <b>5</b></p>")]
    path = make_url(app.state.settings.database_url).database
    assert path is not None
    locked: list[bool] = []
    on_loop: list[bool] = []
    clean = html.clean

    def watched(raw: str | None, **kw: Any) -> str | None:
        if not raw or not ("Room" in raw or "Hi <script>" in raw):
            return clean(raw, **kw)  # other reads of the round (the course's front page)
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)
        probe = sqlite3.connect(path, timeout=0)
        try:
            probe.execute("BEGIN IMMEDIATE")
            probe.rollback()
            locked.append(False)
        except sqlite3.OperationalError:
            locked.append(True)
        finally:
            probe.close()
        return clean(raw, **kw)

    monkeypatch.setattr(html, "clean", watched)
    await api.sync(program_id)
    # Each course's "Welcome" and the event, all cleaned, none under the lock.
    assert len(locked) >= 3
    assert not any(locked)
    assert not any(on_loop)
