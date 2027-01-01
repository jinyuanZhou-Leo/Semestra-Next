"""Dates lie between 1900 and 2199 and times of day are the Program's (`core/when.py`, M00 §3.6):
every input refuses anything else, and what was stored before the limits still opens."""

import io
import json
import sqlite3
import zipfile
from collections.abc import Awaitable, Callable, Iterator
from datetime import date, datetime, time
from pathlib import Path
from typing import Annotated, Any, get_args, get_origin

import pytest
from alembic import command
from alembic.config import Config
from httpx import AsyncClient
from pydantic import AfterValidator, BaseModel

from semestra.core.capability import registry
from semestra.core.when import check_clock_time, check_day, check_moment
from semestra.main import create_app
from semestra.testing import API_DIR, MakeUser, UserHandle

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]
RunJobs = Callable[[], Awaitable[Any]]

CHECKS: dict[object, object] = {date: check_day, datetime: check_moment, time: check_clock_time}
# Only compared with stored moments, never stored or computed with.
FILTERS = {"due_from", "due_to", "due_after", "due_before", "since", "after", "before"}
# Stored with the input's own model and read back with it, so it takes what older versions stored;
# what computes with them uses `nearest_day`.
STORED = {"schedule.date", "target.start_date", "target.end_date"}


def _values(annotation: Any, checks: tuple[object, ...] = ()) -> Iterator[tuple[object, Any]]:
    """Every (type, its validators) in an annotation, nested models included."""
    if get_origin(annotation) is Annotated:
        inner, *metadata = get_args(annotation)
        own = tuple(m.func for m in metadata if isinstance(m, AfterValidator))
        yield from _values(inner, (*checks, *own))
    elif get_args(annotation):
        for arg in get_args(annotation):
            yield from _values(arg, checks)
    else:
        yield annotation, checks


def _unchecked(model: type[BaseModel], path: str, seen: set[type[BaseModel]]) -> Iterator[str]:
    if model in seen:
        return
    seen.add(model)
    # These check every field at once.
    whole_model = "_dates_and_times" in dir(model)
    for name, info in model.model_fields.items():
        own = tuple(m.func for m in info.metadata if isinstance(m, AfterValidator))
        for kind, checks in _values(info.annotation, own):
            if isinstance(kind, type) and issubclass(kind, BaseModel):
                yield from _unchecked(kind, f"{path}.{name}", seen)
            elif (
                kind in CHECKS
                and CHECKS[kind] not in checks
                and not whole_model
                and name not in FILTERS
                and f"{path}.{name}".split(".", 3)[-1] not in STORED
            ):
                yield f"{path}.{name}"


def test_every_input_checks_its_dates_and_times():
    create_app()
    found = [
        field for cap in registry.list() for field in _unchecked(cap.input_model, cap.name, set())
    ]
    assert found == []


class Api:
    def __init__(self, client: AsyncClient) -> None:
        self.client = client

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()


@pytest.fixture
async def api(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> Api:
    await login_as(client, await make_user())
    return Api(client)


async def _program(api: Api) -> tuple[str, str, str]:
    program = await api.call(
        "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto"}
    )
    term = await api.call(
        "POST",
        f"/programs/{program['id']}/terms",
        json={"name": "Winter", "start_date": "2026-01-05", "end_date": "2026-04-24"},
    )
    course = await api.call(
        "POST",
        f"/programs/{program['id']}/courses",
        json={"title": "Programming", "term_ids": [term["term"]["id"]]},
    )
    return program["id"], term["term"]["id"], course["id"]


@pytest.mark.parametrize("day", ["0001-01-01", "1899-12-31", "2200-01-01", "9999-12-31"])
async def test_a_date_no_calendar_shows_is_refused(api: Api, day: str):
    pid, tid, _ = await _program(api)
    for method, path, body in (
        ("POST", f"/programs/{pid}/terms", {"name": "T", "start_date": day, "end_date": day}),
        ("PATCH", f"/terms/{tid}", {"end_date": day}),
        ("POST", f"/programs/{pid}/tasks", {"title": "T", "due_date": day}),
        (
            "POST",
            f"/programs/{pid}/events",
            {"title": "E", "start_at": f"{day}T10:00:00Z", "end_at": f"{day}T11:00:00Z"},
        ),
    ):
        error = (await api.call(method, path, 422, json=body))["error"]
        assert error["code"] == "common.validation"
        assert {e["code"] for e in error["params"]["errors"]} == {"date_out_of_range"}


async def test_the_first_and_last_terms_allowed_open(api: Api):
    pid, _, _ = await _program(api)
    for day in ("1900-01-01", "2199-12-31"):
        made = await api.call(
            "POST",
            f"/programs/{pid}/terms",
            json={"name": day, "start_date": day, "end_date": day},
        )
        weeks = await api.call("GET", f"/terms/{made['term']['id']}/calendar-info")
        assert len(weeks["weeks"]) == 1


@pytest.mark.parametrize("at", ["10:00:00+05:00", "10:00:00Z"])
async def test_a_time_of_day_with_an_offset_is_refused(api: Api, at: str):
    pid, tid, cid = await _program(api)
    section = {
        "term_id": tid,
        "type_code": "LEC",
        "section_code": "LEC0101",
        "meetings": [{"weekday": 1, "start_time": at, "end_time": "11:00"}],
    }
    for path, body in (
        (f"/courses/{cid}/sections:batch", {"sections": [section]}),
        (f"/programs/{pid}/tasks", {"title": "T", "due_date": "2026-02-02", "due_time": at}),
    ):
        error = (await api.call("POST", path, 422, json=body))["error"]
        [field] = error["params"]["errors"]
        assert field["code"] == "time_with_offset"


def _config(path: Path) -> Config:
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    return cfg


def test_upgrading_moves_stored_dates_into_the_range(tmp_path: Path):
    path = tmp_path / "m.db"
    command.upgrade(_config(path), "0125")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    for id, start, end in (
        ("wide", "0001-01-01", "9999-12-31"),
        ("late", "3000-01-01", "3000-04-01"),
        ("early", "0800-01-01", "0800-04-01"),
        ("usual", "2026-01-05", "2026-04-24"),
    ):
        db.execute(
            "INSERT INTO academics_terms (id, program_id, name, start_date, end_date, breaks, "
            "count_break_weeks, user_id, created_at, updated_at) VALUES (?, 'p', 'T', ?, ?, '[]', "
            "0, 'u', '2026-01-01', '2026-01-01')",
            (id, start, end),
        )
        db.execute(
            "INSERT INTO schedule_events (id, program_id, title, start_at, end_at, all_day, "
            "user_id, created_at, updated_at) VALUES (?, 'p', 'E', ?, ?, 0, 'u', '2026-01-01', "
            "'2026-01-01')",
            (id, f"{start} 10:00:00.000000", f"{end} 10:00:00.000000"),
        )
    # Two changes of one meeting (one per class day) that would both land on the last day.
    for original, new in (
        ("3000-01-01", None),
        ("4000-01-01", None),
        ("0001-01-01", "2026-01-06"),
        ("2026-01-12", "4000-01-01"),
    ):
        db.execute(
            "INSERT INTO schedule_meeting_exceptions (id, meeting_id, original_date, kind, "
            "new_date, user_id, updated_at) VALUES (?, 'm', ?, 'moved', ?, 'u', '2026-01-01')",
            (original, original, new),
        )
    db.commit()
    db.close()

    command.upgrade(_config(path), "0126")
    db = sqlite3.connect(path)
    terms = {i: d for i, *d in db.execute("SELECT id, start_date, end_date FROM academics_terms")}
    assert terms == {
        "wide": ["1900-01-01", "2199-12-31"],
        "late": ["2199-12-31", "2199-12-31"],
        "early": ["1900-01-01", "1900-01-01"],
        "usual": ["2026-01-05", "2026-04-24"],
    }
    events = {i: d for i, *d in db.execute("SELECT id, start_at, end_at FROM schedule_events")}
    assert events == {
        "wide": ["1900-01-01 00:00:00.000000", "2199-12-31 23:59:59.999999"],
        "late": ["2199-12-31 23:59:59.999999", "2199-12-31 23:59:59.999999"],
        "early": ["1900-01-01 00:00:00.000000", "1900-01-01 00:00:00.000000"],
        "usual": ["2026-01-05 10:00:00.000000", "2026-04-24 10:00:00.000000"],
    }
    exceptions = db.execute("SELECT original_date, new_date FROM schedule_meeting_exceptions")
    assert exceptions.fetchall() == [("2026-01-12", "2199-12-31")]


async def test_an_older_backup_with_such_dates_restores_and_can_be_corrected(
    api: Api, run_jobs: RunJobs
):
    pid, tid, cid = await _program(api)
    times = [{"weekday": 1, "start_time": "09:00", "end_time": "10:00"}]
    section = {"term_id": tid, "type_code": "LEC", "meetings": times}
    added = await api.call("POST", f"/courses/{cid}/sections:batch", json={"sections": [section]})
    meeting = added["items"][0]["meetings"][0]["id"]
    for day in ("2026-01-12", "2026-01-19", "2026-01-26"):
        await api.call("PUT", f"/meetings/{meeting}/exceptions/{day}", json={"kind": "cancelled"})
    await api.call(
        "POST",
        f"/programs/{pid}/events",
        json={"title": "E", "start_at": "2026-03-01T23:00:00Z", "end_at": "2026-03-02T01:00:00Z"},
    )
    await api.call(
        "POST",
        f"/programs/{pid}/tasks",
        json={
            "title": "Water the plants",
            "due_date": "2026-02-02",
            "repeat": {"frequency": "weekly", "until": "2026-03-02"},
        },
    )
    job = await api.call("POST", "/me/exports", json={"include_files": False})
    await run_jobs()
    r = await api.client.get(f"/me/exports/{job['id']}/download")
    assert r.status_code == 200, r.text
    source, out = zipfile.ZipFile(io.BytesIO(r.content)), io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name in source.namelist():
            text = source.read(name)
            if name == "data/academics.json":
                text = text.replace(b"2026-01-05", b"0001-01-01")
                text = text.replace(b"2026-04-24", b"9999-12-31")
            elif name == "data/schedule.json":
                text = text.replace(b"2026-01-19", b"3000-01-01")
                text = text.replace(b"2026-01-26", b"4000-01-01")
                text = text.replace(b"2026-03-0", b"3000-03-0")
            elif name == "data/tasks.json":
                text = text.replace(b"2026-02-02", b"9999-12-31")
                text = text.replace(b"20260302", b"99991231")
            z.writestr(name, text)
    up = await api.client.post("/me/imports", files={"file": ("b.zip", out.getvalue())})
    assert up.status_code in (200, 201), up.text
    upload = up.json()["id"]
    await api.call(
        "POST",
        f"/me/imports/{upload}:start",
        json={"mode": "merge", "include_preferences": False},
    )
    await run_jobs()
    done = await api.call("GET", f"/me/imports/{upload}")
    assert done["status"] == "imported", json.dumps(done)

    programs = (await api.call("GET", "/programs"))["items"]
    [program] = [p for p in programs if p["id"] != pid]
    [term] = (await api.call("GET", f"/programs/{program['id']}/terms"))["items"]
    assert (term["start_date"], term["end_date"]) == ("1900-01-01", "2199-12-31")
    [task] = (await api.call("GET", f"/programs/{program['id']}/tasks"))["items"]
    assert (task["due_date"], task["repeat"]["until"]) == ("2199-12-31", "2199-12-31")
    [course] = (await api.call("GET", f"/programs/{program['id']}/courses"))["items"]
    [restored] = (await api.call("GET", f"/courses/{course['id']}/sections"))["items"]
    exceptions = restored["meetings"][0]["exceptions"]
    assert [e["original_date"] for e in exceptions] == ["2026-01-12"]
    await api.call("GET", f"/terms/{term['id']}/calendar-info")
    fixed = await api.call(
        "PATCH",
        f"/terms/{term['id']}",
        json={"start_date": "2026-01-05", "end_date": "2026-04-24"},
    )
    assert fixed["end_date"] == "2026-04-24"
