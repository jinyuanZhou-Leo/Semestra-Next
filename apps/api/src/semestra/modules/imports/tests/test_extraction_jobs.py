"""The extraction job around the model: course files still being processed, passing errors."""

from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import update

from semestra.core.context import system_ctx
from semestra.core.errors import AppError
from semestra.core.events import Event, events
from semestra.modules import ai
from semestra.modules.files.models import FilesItem
from semestra.modules.imports import extraction
from semestra.modules.imports.models import ImportsSession
from semestra.modules.imports.tests.test_imports import SYLLABUS, Api


class ModelCalls(list[str]):
    """Each extraction call; error codes (or exceptions) in `failures` make the next calls
    fail."""

    def __init__(self) -> None:
        super().__init__()
        self.failures: list[str | Exception] = []


@pytest.fixture
def model_calls(monkeypatch: pytest.MonkeyPatch) -> ModelCalls:
    calls = ModelCalls()

    def available(ctx: Any, purpose: str) -> bool:
        return True

    async def run_extract(ctx: Any, purpose: str, schema: Any, **kwargs: Any) -> Any:
        calls.append(purpose)
        if calls.failures:
            failure = calls.failures.pop(0)
            raise failure if isinstance(failure, Exception) else AppError(failure, 504)
        return ai.Extraction(value=schema.model_validate(SYLLABUS))

    monkeypatch.setattr(ai, "available", available)
    monkeypatch.setattr(extraction, "run_extract", run_extract)
    return calls


async def _course_file(app: FastAPI, api: Api, run_jobs, course_id: str) -> str:
    from semestra.modules.files.tests.conftest import make_pdf

    pdf = make_pdf(["APS105 Computer Fundamentals", "Midterm 30%"])
    r = await api.call(
        "POST",
        f"/courses/{course_id}/files",
        files={"files": ("syllabus.pdf", pdf, "application/pdf")},
    )
    item_id = r["items"][0]["id"]
    await run_jobs()
    return item_id


async def _set_status(app: FastAPI, item_id: str, status: str) -> None:
    async with system_ctx(app.state) as ctx:
        await ctx.run(
            lambda c: c.db.execute(
                update(FilesItem).where(FilesItem.id == item_id).values(doc_status=status)
            )
        )
        await ctx.commit()


async def test_a_course_file_still_processing_is_waited_for(
    app: FastAPI, api: Api, model_calls: ModelCalls, run_jobs
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    item_id = await _course_file(app, api, run_jobs, course["id"])
    await _set_status(app, item_id, "processing")
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        file_item_ids=[item_id],
    )  # fmt: skip
    await run_jobs()
    waiting = await api.call("GET", f"/imports/{session['id']}")
    assert waiting["status"] == "waiting_files"
    assert waiting["source_refs"][0]["status"] == "waiting"
    assert model_calls == []  # nothing read or paid for yet

    await _set_status(app, item_id, "ready")
    me = await api.call("GET", "/account/me")
    await events.dispatch(app.state, Event("files.document.ready", {"item_id": item_id}, me["id"]))
    await run_jobs()
    done = await api.call("GET", f"/imports/{session['id']}")
    assert done["status"] == "ready"
    assert done["source_refs"][0]["status"] == "done"
    assert len(model_calls) == 1


async def test_a_job_that_runs_again_does_not_read_its_files_again(
    app: FastAPI, api: Api, model_calls: ModelCalls, run_jobs, clock
):
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    uploads = [
        (
            await api.call(
                "POST",
                "/imports/uploads",
                files={"file": (f"s{n}.txt", b"APS105 Midterm 30%", "text/plain")},
            )
        )["id"]
        for n in range(2)
    ]
    model_calls.failures.extend(["ai.request_rejected", RuntimeError("crash")])
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=uploads,
    )  # fmt: skip
    await run_jobs()  # the second file crashes the job; the first one's failure is kept
    clock.advance(minutes=10)
    await run_jobs()
    done = await api.call("GET", f"/imports/{session['id']}")
    assert done["status"] == "ready"
    assert [r["status"] for r in done["source_refs"]] == ["failed", "done"]
    assert len(model_calls) == 3  # the first file once, the second twice
    async with system_ctx(app.state) as ctx:
        row = await ctx.run(lambda c: c.db.get(ImportsSession, session["id"]))
        assert row is not None
        assert row.readings == {}  # kept only while extracting


async def test_a_category_weight_is_shared_by_its_assessments(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    from semestra.modules.imports.tests.test_imports import by_type, ev

    fake_ai.append(
        {
            "course": {"code": ev("APS105H1"), "title": ev("Computer Fundamentals")},
            "grading": {
                "categories": [{"name": ev("Quizzes"), "weight": ev(20)}],
                "assessments": [
                    *[{"title": ev(f"Quiz {n}"), "category": ev("Quizzes")} for n in range(1, 4)],
                    {"title": ev("Final exam"), "weight": ev(80)},
                ],
            },
        }
    )
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    upload = (
        await api.call(
            "POST", "/imports/uploads", files={"file": ("s.txt", b"Quizzes 20%", "text/plain")}
        )
    )["id"]
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    quizzes = [a for a in by_type(session, "assessment") if a["data"]["title"].startswith("Quiz")]
    # 20 / 3 does not round evenly: the last quiz takes the remainder so the total stays 100.
    assert [q["data"]["weight"] for q in quizzes] == [6.67, 6.67, 6.66]
    assert {q["confidence"]["weight"] for q in quizzes} == {"medium"}
    codes = [i["code"] for item in session["items"] for i in item["issues"]]
    assert "import.weights_not_100" not in codes


async def test_an_edit_can_return_only_the_items_it_touched(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    from semestra.modules.imports.tests.test_imports import by_type

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    upload = (
        await api.call(
            "POST", "/imports/uploads", files={"file": ("s.txt", b"APS105", "text/plain")}
        )
    )["id"]
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    assessments = {a["data"]["title"]: a for a in by_type(session, "assessment")}
    final = assessments["Final exam"]
    patched = await api.call(
        "PATCH", f"/imports/{session['id']}/items/{final['id']}",
        json={"data": {"weight": 50}, "only_touched": True},
    )  # fmt: skip
    assert {i["id"] for i in patched["items"]} == {final["id"]}
    # The course's weight total moves with it (the summary, not an item's issue).
    assert patched["summary"] == (await api.call("GET", f"/imports/{session['id']}"))["summary"]
    assert patched["summary"]["weights"] != session["summary"]["weights"]


async def test_no_class_dates_cancel_meetings_and_deadlines_keep_their_source(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    from semestra.modules.imports.tests.test_imports import by_type, ev

    fake_ai.append(
        {
            "course": {"code": ev("APS105H1"), "title": ev("Computer Fundamentals")},
            "meetings": [
                {"type": ev("Lecture"), "weekday": ev(2), "start_time": ev("09:00"),
                 "end_time": ev("10:00")},
            ],
            "important_dates": [
                {"title": ev("No class"), "date": ev("2026-02-17"), "kind": ev("no_class")},
                {"title": ev("Drop deadline"), "date_text": ev("March 9"), "kind": ev("deadline")},
            ],
        }
    )  # fmt: skip
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    upload = (
        await api.call(
            "POST", "/imports/uploads", files={"file": ("s.txt", b"APS105", "text/plain")}
        )
    )["id"]
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        upload_ids=[upload],
    )  # fmt: skip
    await run_jobs()
    session = await api.call("GET", f"/imports/{session['id']}")
    (meeting,) = by_type(session, "meeting")
    assert meeting["data"]["exceptions"] == ["2026-02-17"]
    assert by_type(session, "event") == []
    (task,) = by_type(session, "task")
    assert task["data"]["due_text"] == "March 9"
    assert "due_text" in task["evidence"]


async def test_a_file_ready_before_the_wait_was_saved_still_starts_the_session(
    app: FastAPI, api: Api, model_calls: ModelCalls, run_jobs, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.imports import deps

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    item_id = await _course_file(app, api, run_jobs, course["id"])
    real = deps.course_file_ready
    seen: list[str] = []

    def first_not_ready(ctx, item: str) -> bool:
        # The job saw the file still processing; its ready event fired (and found no waiting
        # session) before the job's "waiting" was committed, so no event will come again.
        seen.append(item)
        return False if len(seen) == 1 else real(ctx, item)

    monkeypatch.setattr(deps, "course_file_ready", first_not_ready)
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        file_item_ids=[item_id],
    )  # fmt: skip
    await run_jobs()
    done = await api.call("GET", f"/imports/{session['id']}")
    assert done["status"] == "ready"
    assert len(model_calls) == 1


async def test_a_gradebook_import_reads_dates_in_the_course_term_and_finds_earlier_ones(
    api: Api, fake_ai: list[dict[str, Any]], run_jobs
):
    from semestra.modules.imports.tests.test_imports import by_type, ev

    answer = {
        "course": {"code": ev("APS105H1"), "title": ev("Computer Fundamentals")},
        "grading": {
            "assessments": [
                {"title": ev("Lab 1"), "weight": ev(40), "due_text": ev("Week 3, Friday")},
                # The model guessed the year of a date the syllabus gave without one.
                {"title": ev("Quiz"), "weight": ev(30), "due_text": ev("March 9"),
                 "due_date": ev("2025-03-09")},
                {"title": ev("Essay"), "weight": ev(30), "due_date": ev("2027-01-15")},
            ]
        },
        "important_dates": [
            {"title": ev("Drop deadline"), "date_text": ev("March 10"), "kind": ev("deadline")},
            {"title": ev("Problem set"), "date_text": ev("Week 4, Friday"), "kind": ev("deadline")},
            {"title": ev("Problem set"), "date_text": ev("Week 6, Friday"), "kind": ev("deadline")},
            {"title": ev("Open house"), "date_text": ev("Week 2, Monday")},
        ],
    }  # fmt: skip
    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)

    async def import_once() -> dict[str, Any]:
        fake_ai.append(answer)
        upload = await api.upload("s.txt", b"APS105", "text/plain")
        # As the gradebook starts it: the course only, no term.
        session = await api.create(
            program_id, source_kind="syllabus",
            target={"kind": "course", "course_id": course["id"]}, upload_ids=[upload],
        )  # fmt: skip
        await run_jobs()
        return await api.call("GET", f"/imports/{session['id']}")

    first = await import_once()
    due = {a["data"]["title"]: a["data"].get("due_date") for a in by_type(first, "assessment")}
    assert due == {"Lab 1": "2026-01-23", "Quiz": "2026-03-09", "Essay": "2027-01-15"}
    (essay,) = [a for a in by_type(first, "assessment") if a["data"]["title"] == "Essay"]
    assert [i["code"] for i in essay["issues"]] == ["import.date_outside_term"]
    assert by_type(first, "event")[0]["data"]["date"] == "2026-01-12"
    await api.commit(first["id"])

    # Read again, the to-dos and the event are found (the two problem sets told apart) and,
    # unchanged, left out.
    second = await import_once()
    assert {i["type"] for i in second["items"]} == {"assessment"}


@pytest.mark.parametrize("pages", [61, 2])
async def test_a_course_file_is_read_however_long_and_indexed_or_not(
    app: FastAPI, api: Api, model_calls: ModelCalls, run_jobs, pages: int
):
    """A long file is read by its relevant pages (an async search), and one added with
    auto-indexing off is indexed first (an async reprocess)."""
    from semestra.modules.files.tests.conftest import make_pdf

    program_id = await api.program()
    term_id = await api.term(program_id)
    course = await api.course(program_id, term_id)
    if pages <= 60:
        await api.call(
            "PATCH",
            "/me/settings/files",
            json={"scope_type": "program", "scope_id": program_id, "values": {"auto_index": False}},
        )
    pdf = make_pdf([f"APS105 page {n}\nMidterm 30%" for n in range(pages)])
    r = await api.call(
        "POST",
        f"/courses/{course['id']}/files",
        files={"files": ("handbook.pdf", pdf, "application/pdf")},
    )
    await run_jobs()
    session = await api.create(
        program_id, source_kind="syllabus",
        target={"kind": "course", "course_id": course["id"], "term_id": term_id},
        file_item_ids=[r["items"][0]["id"]],
    )  # fmt: skip
    await run_jobs()
    done = await api.call("GET", f"/imports/{session['id']}")
    assert done["status"] == "ready"
