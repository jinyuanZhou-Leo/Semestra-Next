"""Grading over HTTP and the agent surface (M03 §8)."""

from collections.abc import Awaitable, Callable
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import func, select

from semestra.core.capability import registry
from semestra.core.context import system_ctx
from semestra.core.errors import AppError
from semestra.modules.grading import models
from semestra.testing import MakeUser, UserHandle, collect_events

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]

FALL = ("Fall 2025", "2025-09-04", "2025-12-20")
WINTER = ("Winter 2026", "2026-01-06", "2026-04-30")


class Api:
    def __init__(self, client: AsyncClient) -> None:
        self.client = client

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()

    async def program(self, **body: Any) -> dict[str, Any]:
        return await self.call(
            "POST", "/programs", json={"name": "BASc", "timezone": "America/Toronto", **body}
        )

    async def term(self, program_id: str, name: str, start: str, end: str) -> dict[str, Any]:
        r = await self.call(
            "POST",
            f"/programs/{program_id}/terms",
            json={"name": name, "start_date": start, "end_date": end},
        )
        return r["term"]

    async def course(self, program_id: str, term_ids: list[str], **body: Any) -> dict[str, Any]:
        return await self.call(
            "POST",
            f"/programs/{program_id}/courses",
            json={"title": "Course", "term_ids": term_ids, **body},
        )

    async def assessment(self, course_id: str, title: str, weight: float, **body: Any) -> Any:
        return await self.call(
            "POST",
            f"/courses/{course_id}/assessments",
            json={"title": title, "weight": weight, **body},
        )

    async def categories(self, course_id: str) -> dict[str, str]:
        """The course's category ids by key."""
        book = await self.gradebook(course_id)
        return {c["key"]: c["id"] for c in book["categories"]}

    async def gradebook(self, course_id: str) -> dict[str, Any]:
        return await self.call("GET", f"/courses/{course_id}/gradebook")


@pytest.fixture
async def api(client: AsyncClient, make_user: MakeUser, login_as: LoginAs) -> Api:
    user = await make_user()
    await login_as(client, user)
    return Api(client)


async def one_course(api: Api, **body: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    program = await api.program()
    term = await api.term(program["id"], *FALL)
    return program, await api.course(program["id"], [term["id"]], **body)


# --- scale ----------------------------------------------------------------------------------


async def test_program_gets_the_default_scale_or_the_chosen_preset(api: Api):
    default = await api.program()
    scale = await api.call("GET", f"/programs/{default['id']}/grading-scale")
    assert scale["max_points"] == 4.0
    assert scale["bands"][0] == {"min": 90, "max": 100, "points": 4.0, "letter": "A+"}
    assert [c["key"] for c in scale["default_categories"]][:2] == ["quiz", "exam"]
    assert (scale["year_course_attribution"], scale["hide_grades"]) == ("end_term", False)

    us = await api.program(name="US", setup={"grading_scale_preset": "us_4_0"})
    bands = (await api.call("GET", f"/programs/{us['id']}/grading-scale"))["bands"]
    assert bands[0]["min"] == 93

    odd = await api.program(name="Odd", setup={"grading_scale_preset": "nonsense"})
    assert (await api.call("GET", f"/programs/{odd['id']}/grading-scale"))["bands"][0]["min"] == 90

    presets = await api.call("GET", "/grading/scale-presets")
    assert [p["id"] for p in presets["items"]] == [
        "uoft_4_0",
        "us_4_0",
        "us_4_33",
        "standard_4_0",
        "cn_100",
        "au_7",
        "kr_4_5",
        "custom",
    ]
    assert {p["id"]: p["max_points"] for p in presets["items"]} == {
        "uoft_4_0": 4.0,
        "us_4_0": 4.0,
        "us_4_33": 4.33,
        "standard_4_0": 4.0,
        "cn_100": 4.0,
        "au_7": 7.0,
        "kr_4_5": 4.5,
        "custom": 4.0,
    }

    au = await api.program(name="AU", setup={"grading_scale_preset": "au_7"})
    au_scale = await api.call("GET", f"/programs/{au['id']}/grading-scale")
    assert au_scale["max_points"] == 7.0
    assert au_scale["bands"][0] == {"min": 85, "max": 100, "points": 7.0, "letter": "HD"}


async def test_scale_update_validates_and_keeps_unsent_fields(api: Api):
    program = await api.program()
    url = f"/programs/{program['id']}/grading-scale"
    updated = await api.call("PUT", url, json={"hide_grades": True})
    assert updated["hide_grades"] is True
    assert updated["bands"][0]["min"] == 90  # untouched

    bands = [
        {"min": 0, "max": 59, "points": 0.0, "letter": "F"},
        {"min": 60, "max": 100, "points": 3.0, "letter": "P"},
    ]
    changed = await api.call("PUT", url, json={"bands": bands, "max_points": 3.0})
    assert [b["min"] for b in changed["bands"]] == [60, 0]  # highest first

    for bad, reason in [
        ([{"min": 0, "max": 60, "points": 0}, {"min": 60, "max": 100, "points": 3}], "overlap"),
        ([{"min": 5, "max": 100, "points": 3}], "not_from_zero"),
        ([{"min": 0, "max": 80, "points": 3}], "not_to_hundred"),
        ([{"min": 0, "max": 100, "points": 3.5}], "points_out_of_range"),
    ]:
        r = await api.call("PUT", url, 422, json={"bands": bad})
        assert r["error"]["code"] == "grading.scale_invalid"
        assert r["error"]["params"]["reason"] == reason
    dup = [{"key": "a", "name": "A", "color": "blue"}] * 2
    r = await api.call("PUT", url, 422, json={"default_categories": dup})
    assert r["error"]["params"]["reason"] == "category_key_duplicate"
    await api.call("PUT", url, 422, json={"hide_grades": None})


async def test_lowering_the_scale_maximum_drops_targets_above_it(api: Api):
    program = await api.program()
    term = await api.term(program["id"], "Fall", "2025-09-01", "2025-12-31")
    high = await api.course(program["id"], [term["id"]])
    low = await api.course(program["id"], [term["id"]])
    await api.call("PATCH", f"/courses/{high['id']}/grade", json={"target_points": 3.9})
    await api.call("PATCH", f"/courses/{low['id']}/grade", json={"target_points": 2.5})

    bands = [
        {"min": 0, "max": 59, "points": 0.0, "letter": "F"},
        {"min": 60, "max": 100, "points": 3.0, "letter": "P"},
    ]
    url = f"/programs/{program['id']}/grading-scale"
    await api.call("PUT", url, json={"bands": bands, "max_points": 3.0})
    assert (await api.gradebook(high["id"]))["result"]["target_points"] is None
    assert (await api.gradebook(low["id"]))["result"]["target_points"] == 2.5


# --- gradebook ------------------------------------------------------------------------------


async def test_new_courses_start_with_the_programs_default_categories(api: Api):
    program, course = await one_course(api)
    book = await api.gradebook(course["id"])
    assert [c["key"] for c in book["categories"]] == [
        "quiz", "exam", "assignment", "project", "lab", "presentation", "participation"
    ]  # fmt: skip
    assert book["result"]["basis"] == "percentage"
    assert book["summary"]["status"] == "in_progress"
    assert book["summary"]["weights_ok"] is False  # nothing to weigh yet
    # Changing the Program's template affects courses created afterwards only. Colors are palette
    # slots; a color name saved before 2.x (and in older backups) is still accepted.
    templates = [
        {"key": "hw", "name": "Homework", "color": "subject-4"},
        {"key": "old", "name": "Old", "color": "blue"},
    ]
    await api.call(
        "PUT",
        f"/programs/{program['id']}/grading-scale",
        json={"default_categories": templates},
    )
    term = (await api.call("GET", f"/programs/{program['id']}/terms"))["items"][0]
    later = await api.course(program["id"], [term["id"]])
    later_categories = (await api.gradebook(later["id"]))["categories"]
    assert [(c["key"], c["color"]) for c in later_categories] == [
        ("hw", "subject-4"),
        ("old", "blue"),
    ]
    assert len((await api.gradebook(course["id"]))["categories"]) == 7


async def test_recording_scores_and_the_figures(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    cats = {c["key"]: c["id"] for c in (await api.gradebook(cid))["categories"]}
    quiz = await api.assessment(cid, "Quiz 1", 20, category_id=cats["quiz"])
    hw = await api.assessment(cid, "HW 1", 20, category_id=cats["assignment"])
    mid = await api.assessment(cid, "Midterm", 20, category_id=cats["exam"])
    final = await api.assessment(cid, "Final", 40, category_id=cats["exam"])
    assert quiz["status"] == "pending"

    book = await api.gradebook(cid)
    assert book["summary"]["weights_ok"]
    assert book["summary"]["current_percentage"] is None

    # Percent, points ("18/20") and a later change of the maximum.
    r = await api.call("PATCH", f"/assessments/{quiz['id']}", json={"score_percentage": 90})
    assert (r["score_percentage"], r["points_earned"], r["status"]) == (90, None, "graded")
    r = await api.call(
        "PATCH", f"/assessments/{hw['id']}", json={"points_earned": 14, "points_possible": 20}
    )
    assert (r["score_percentage"], r["points_earned"], r["points_possible"]) == (70, 14, 20)
    r = await api.call("PATCH", f"/assessments/{hw['id']}", json={"points_possible": 28})
    assert r["score_percentage"] == 50
    r = await api.call("PATCH", f"/assessments/{hw['id']}", json={"points_possible": 20})
    await api.call("PATCH", f"/assessments/{mid['id']}", json={"score_percentage": 80})

    summary = (await api.gradebook(cid))["summary"]
    assert summary["current_percentage"] == 80
    assert summary["locked_contribution"] == 48
    assert summary["final_percentage"] is None
    # The target defaults to the scale's 4.0: 85 %, or 84.45 % as percentages round to whole ones
    # (84.45 is shown as 84.5 %, which rounds to 85).
    assert summary["required_average"] == 91.125
    assert (summary["target_percentage"], summary["reachable"]) == (84.45, True)
    assert summary["forecast_percentage"] == 80
    assert summary["predictions"] == {final["id"]: 80}
    assert summary["current_letter"] == "A-"

    # Score three ways of clearing it again.
    r = await api.call("PATCH", f"/assessments/{quiz['id']}", json={"score_percentage": None})
    assert (r["score_percentage"], r["status"]) == (None, "pending")
    r = await api.call("PATCH", f"/assessments/{hw['id']}", json={"points_earned": None})
    assert (r["score_percentage"], r["points_earned"]) == (None, None)
    r = await api.call(
        "PATCH", f"/assessments/{mid['id']}", json={"score_percentage": None, "points_earned": None}
    )
    assert r["score_percentage"] is None

    # Inputs that cannot be a score.
    await api.call("PATCH", f"/assessments/{quiz['id']}", 422, json={"score_percentage": -1})
    await api.call("PATCH", f"/assessments/{quiz['id']}", 422, json={"points_possible": 0})
    r = await api.call("PATCH", f"/assessments/{quiz['id']}", 422, json={"points_earned": 5})
    assert r["error"]["code"] == "grading.points_invalid"
    await api.call("PATCH", f"/assessments/{quiz['id']}", 422, json={"title": None})


async def test_final_grade_override_and_pass_fail(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Everything", 100, score_percentage=79.5)
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["status"], summary["final_percentage"], summary["final_points"]) == (
        "completed",
        79.5,
        3.7,
    )  # fmt: skip  (79.5 rounds to 80: A-)
    assert (summary["final_letter"], summary["final_source"]) == ("A-", "computed")

    result = await api.call(
        "PATCH", f"/courses/{cid}/grade", json={"final_override_percentage": 91}
    )
    assert result["final_override_percentage"] == 91
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["final_percentage"], summary["final_source"], summary["overridden"]) == (
        91, "override", True
    )  # fmt: skip
    await api.call("PATCH", f"/courses/{cid}/grade", json={"final_override_percentage": None})
    assert (await api.gradebook(cid))["summary"]["final_percentage"] == 79.5

    # Pass/fail keeps the gradebook: its percentage against the pass line (the scale's, 50).
    await api.call("PATCH", f"/courses/{cid}/grade", json={"basis": "pass_fail"})
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["status"], summary["final_percentage"], summary["final_points"]) == (
        "passed", 79.5, None
    )  # fmt: skip
    assert summary["pass_threshold"] == 50
    await api.call("PATCH", f"/courses/{cid}/grade", json={"pass_threshold": 85})
    assert (await api.gradebook(cid))["summary"]["status"] == "failed"
    # The official result wins over the gradebook.
    await api.call("PATCH", f"/courses/{cid}/grade", json={"pass_fail_result": "pass"})
    assert (await api.gradebook(cid))["summary"]["status"] == "passed"
    await api.call("PATCH", f"/courses/{cid}/grade", json={"pass_fail_result": None})
    assert (await api.gradebook(cid))["summary"]["status"] == "failed"

    r = await api.call("PATCH", f"/courses/{cid}/grade", 422, json={"target_points": 4.5})
    assert r["error"]["code"] == "grading.points_invalid"
    await api.call("PATCH", f"/courses/{cid}/grade", 422, json={"basis": None})
    await api.call("PATCH", f"/courses/{cid}/grade", 422, json={"pass_fail_result": "maybe"})


async def test_pass_fail_course_forecasts_against_its_pass_line(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Midterm", 40, score_percentage=40)
    await api.assessment(cid, "Final", 60)
    await api.call("PATCH", f"/courses/{cid}/grade", json={"basis": "pass_fail"})
    summary = (await api.gradebook(cid))["summary"]
    # 50 needs 16 more points from the final's 60: an average of 56.7.
    assert (summary["status"], summary["target_percentage"]) == ("in_progress", 49.45)
    assert (summary["required_average"], summary["reachable"]) == (55.75, True)
    assert (summary["current_percentage"], summary["current_points"]) == (40, None)
    terms = await api.call("GET", f"/terms/{course['term_ids'][0]}/grade-summary")
    row = next(c for c in terms["courses"] if c["course_id"] == cid)
    assert (row["status"], row["counts_in_gpa"]) == ("in_progress", False)
    # Suggestions aim at the same line; it takes no other target.
    suggested = await api.call("POST", f"/courses/{cid}/gradebook:suggest", json={})
    assert (suggested["target_percentage"], suggested["reachable"]) == (49.45, True)
    assert [s["score"] for s in suggested["items"]] == [56]
    goal = {"target": {"kind": "percentage", "value": 90}}
    for path in ("suggest", "simulate"):
        r = await api.call("POST", f"/courses/{cid}/gradebook:{path}", 422, json=goal)
        assert (r["error"]["code"], r["error"]["params"]["field"]) == (
            "grading.not_for_basis", "target",
        )  # fmt: skip


async def test_pass_fail_reads_the_pass_line_like_the_scale(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Midterm", 50, score_percentage=49)
    await api.assessment(cid, "Final", 50)
    await api.call("PATCH", f"/courses/{cid}/grade", json={"basis": "pass_fail"})
    book = await api.gradebook(cid)
    summary = book["summary"]
    # With rounding 49.5 shows as 50: the target is the point that rounds up to the line.
    assert (summary["pass_threshold"], summary["target_percentage"]) == (50, 49.45)
    assert (summary["required_average"], book["scale"]["pass_line"]) == (49.9, 50)
    final = next(a for a in book["assessments"] if a["title"] == "Final")
    for score, passing in ((50, True), (49, False)):
        simulated = await api.call(
            "POST", f"/courses/{cid}/gradebook:simulate", json={"scores": {final["id"]: score}}
        )
        assert simulated["forecast_passes"] is passing  # 49.5 shows as 50 and passes
    await api.call("PATCH", f"/courses/{cid}/grade", json={"pass_fail_result": "pass"})
    assert (await api.gradebook(cid))["finished"] is True


async def test_fields_of_the_other_way_of_grading_are_refused_and_cleared(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    r = await api.call("PATCH", f"/courses/{cid}/grade", 422, json={"pass_fail_result": "pass"})
    assert r["error"]["code"] == "grading.not_for_basis"
    await api.call(
        "PATCH", f"/courses/{cid}/grade", json={"final_override_percentage": 88, "target_points": 3}
    )
    await api.call(
        "PATCH", f"/courses/{cid}/grade", json={"basis": "pass_fail", "pass_threshold": 60}
    )
    result = (await api.gradebook(cid))["result"]
    assert (result["final_override_percentage"], result["pass_threshold"]) == (None, 60)
    for field, value in (("final_override_percentage", 90), ("target_points", 2)):
        await api.call("PATCH", f"/courses/{cid}/grade", 422, json={field: value})
    await api.call("PATCH", f"/courses/{cid}/grade", json={"pass_fail_result": "fail"})
    await api.call("PATCH", f"/courses/{cid}/grade", json={"basis": "percentage"})
    result = (await api.gradebook(cid))["result"]
    # Settings stay for when the course switches back; a final result does not.
    assert (result["pass_fail_result"], result["pass_threshold"], result["target_points"]) == (
        None, 60, 3,
    )  # fmt: skip


async def test_a_known_final_grade_needs_no_assessments(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.call("PATCH", f"/courses/{cid}/grade", json={"final_override_percentage": 81})
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["status"], summary["final_percentage"], summary["final_points"]) == (
        "completed", 81, 3.7
    )  # fmt: skip
    assert summary["final_source"] == "override"


async def test_what_if_and_suggestions_need_complete_weights(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    quiz = await api.assessment(cid, "Quiz", 50, score_percentage=60)
    final = await api.assessment(cid, "Final", 30)
    r = await api.call("POST", f"/courses/{cid}/gradebook:simulate", 422, json={"scores": {}})
    assert r["error"]["code"] == "grading.weights_not_100"
    assert r["error"]["params"] == {"weight_total": 80, "weight_gap": 20}
    await api.call("POST", f"/courses/{cid}/gradebook:suggest", 422, json={})

    other = await api.assessment(cid, "Project", 20)
    sim = await api.call(
        "POST",
        f"/courses/{cid}/gradebook:simulate",
        json={"scores": {final["id"]: 70, other["id"]: 90, quiz["id"]: 0, "nope": 50}},
    )
    # The graded quiz keeps 60: 30 + 21 + 18.
    assert (sim["final_percentage"], sim["status"]) == (69, "completed")
    assert sim["ignored"] == [
        {"id": quiz["id"], "reason": "graded"},
        {"id": "nope", "reason": "unknown"},
    ]
    # Nothing was saved.
    assert (await api.gradebook(cid))["summary"]["final_percentage"] is None

    # A target in percent instead of points.
    sim = await api.call(
        "POST",
        f"/courses/{cid}/gradebook:simulate",
        json={"scores": {}, "target": {"kind": "percentage", "value": 70}},
    )
    assert (sim["target_percentage"], sim["required_average"]) == (70, 80)

    suggestion = await api.call(
        "POST",
        f"/courses/{cid}/gradebook:suggest",
        json={"target": {"kind": "points", "value": 3.0}},
    )
    assert suggestion["target_percentage"] == 72.45  # 73 for a B, less what rounds up to it
    assert suggestion["reachable"] is True
    assert {i["assessment_id"] for i in suggestion["items"]} == {final["id"], other["id"]}
    assert suggestion["resulting_percentage"] >= 72.45
    # A target the scale cannot give.
    out = await api.call(
        "POST", f"/courses/{cid}/gradebook:suggest", json={"target": {"kind": "points", "value": 9}}
    )
    assert out["reachable"] is False
    assert all(i["score"] == 100 for i in out["items"])


async def test_dropped_assessments_are_ignored(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Real", 100, score_percentage=88)
    extra = await api.assessment(cid, "Dropped quiz", 20, score_percentage=0)
    assert (await api.gradebook(cid))["summary"]["weights_ok"] is False
    await api.call("PATCH", f"/assessments/{extra['id']}", json={"dropped": True})
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["weights_ok"], summary["final_percentage"]) == (True, 88)


# --- assessments ----------------------------------------------------------------------------


async def test_due_dates_use_the_programs_time_zone(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    # Date only: the end of that day in Toronto (EST, UTC-5) is 04:59 UTC the next day.
    a = await api.assessment(cid, "Essay", 10, due_date="2025-11-10")
    assert a["due_at"] == "2025-11-11T04:59:00Z"
    assert (a["due_date"], a["due_time"]) == ("2025-11-10", None)
    b = await api.assessment(cid, "Quiz", 10, due_date="2025-11-10", due_time="10:30:00")
    assert (b["due_at"], b["due_time"]) == ("2025-11-10T15:30:00Z", "10:30:00")
    # The moment it puts out is derived: sent back, it is refused by name, and nothing changes.
    refused = await api.call(
        "PATCH",
        f"/assessments/{a['id']}",
        status=422,
        json={"due_at": a["due_at"], "title": "Essay 1"},
    )
    assert refused["error"]["params"]["errors"][0]["loc"] == ["body", "due_at"]
    again = next(x for x in (await api.gradebook(cid))["assessments"] if x["id"] == a["id"])
    assert (again["title"], again["due_date"], again["due_time"]) == ("Essay", "2025-11-10", None)
    d = await api.assessment(cid, "Daylight", 10, due_date="2026-07-01", due_time="09:00:00")
    assert d["due_at"] == "2026-07-01T13:00:00Z"  # EDT, UTC-4

    # Moving the date keeps the time; clearing the time makes it a date again; null clears.
    moved = await api.call("PATCH", f"/assessments/{b['id']}", json={"due_date": "2025-11-12"})
    assert (moved["due_at"], moved["due_time"]) == ("2025-11-12T15:30:00Z", "10:30:00")
    dated = await api.call("PATCH", f"/assessments/{b['id']}", json={"due_time": None})
    assert (dated["due_time"], dated["due_at"]) == (None, "2025-11-13T04:59:00Z")
    cleared = await api.call("PATCH", f"/assessments/{b['id']}", json={"due_date": None})
    assert (cleared["due_at"], cleared["due_date"]) == (None, None)


async def test_status_filters(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Old", 10, due_date="2020-01-01")
    await api.assessment(cid, "Future", 10, due_date="2099-01-01")
    await api.assessment(cid, "Done", 10, due_date="2020-01-01", score_percentage=50)
    await api.assessment(cid, "Undated", 10)

    def titles(page: dict[str, Any]) -> list[str]:
        return [i["title"] for i in page["items"]]

    base = f"/courses/{cid}/assessments"
    assert titles(await api.call("GET", base, params={"status": "graded"})) == ["Done"]
    # Past due and ungraded is waiting for its grade, not overdue (that is the to-do's word).
    assert titles(await api.call("GET", base, params={"status": "pending"})) == [
        "Old",
        "Future",
        "Undated",
    ]
    page = await api.call("GET", base, params={"limit": 3})
    assert len(page["items"]) == 3
    assert page["next_cursor"] == "3"
    rest = await api.call("GET", base, params={"limit": 3, "cursor": page["next_cursor"]})
    assert titles(rest) == ["Undated"]
    assert rest["next_cursor"] is None


async def test_batch_import_skips_what_the_course_already_has(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    items = [
        {"title": "A1", "weight": 10, "source_kind": "lms", "source_ref": "101"},
        {"title": "A2", "weight": 10, "source_kind": "lms", "source_ref": "102"},
        {"title": "Manual", "weight": 5},
        {"title": "A1 again", "weight": 10, "source_kind": "lms", "source_ref": "101"},
    ]
    first = await api.call("POST", f"/courses/{cid}/assessments:batch", json={"assessments": items})
    assert [a["title"] for a in first["created"]] == ["A1", "A2", "Manual"]
    assert [(s["source_ref"], s["assessment_id"]) for s in first["skipped"]] == [
        ("101", first["created"][0]["id"])
    ]
    again = await api.call("POST", f"/courses/{cid}/assessments:batch", json={"assessments": items})
    assert again["created"][0]["title"] == "Manual"  # no source: never deduplicated
    assert len(again["skipped"]) == 3
    assert len((await api.call("GET", f"/courses/{cid}/assessments"))["items"]) == 4
    await api.call(
        "POST", f"/courses/{cid}/assessments:batch", 422,
        json={"assessments": [{"title": "x", "source_ref": "1"}]},
    )  # fmt: skip


async def test_categories(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    mid = await api.call(
        "POST", f"/courses/{cid}/grading-categories", json={"name": "Mid Term!", "color": "#112233"}
    )
    assert mid["key"] == "mid-term"
    again = await api.call("POST", f"/courses/{cid}/grading-categories", json={"name": "Mid Term!"})
    assert again["key"] == "mid-term-2"
    r = await api.call(
        "POST", f"/courses/{cid}/grading-categories", 409, json={"name": "x", "key": "quiz"}
    )
    assert r["error"]["code"] == "grading.category_key_conflict"
    await api.call(
        "POST", f"/courses/{cid}/grading-categories", 422, json={"name": "x", "color": "pink"}
    )

    renamed = await api.call(
        "PATCH", f"/grading-categories/{mid['id']}", json={"name": "Midterm", "archived": True}
    )
    assert (renamed["name"], renamed["archived"]) == ("Midterm", True)

    a = await api.assessment(cid, "Test", 10, category_id=mid["id"])
    assert a["category_id"] == mid["id"]
    await api.call("DELETE", f"/grading-categories/{mid['id']}")
    assert (await api.call("GET", f"/courses/{cid}/assessments"))["items"][0]["category_id"] is None

    book = await api.gradebook(cid)
    ids = [c["id"] for c in book["categories"]]
    order = await api.call(
        "PUT", f"/courses/{cid}/grading-category-order", json={"category_ids": ids[::-1][:2]}
    )
    assert [c["id"] for c in order["items"][:2]] == ids[::-1][:2]
    assert len(order["items"]) == len(ids)
    other_course = await api.course((await api.call("GET", "/programs"))["items"][0]["id"],
                                    course["term_ids"])  # fmt: skip
    await api.call(
        "POST", f"/courses/{other_course['id']}/assessments", 404,
        json={"title": "x", "category_id": ids[0]},
    )  # fmt: skip


async def test_deleting_assessments(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    ids = [(await api.assessment(cid, f"A{n}", 10))["id"] for n in range(3)]
    await api.call("DELETE", f"/assessments/{ids[0]}")
    await api.call("DELETE", f"/assessments/{ids[0]}", 404)


async def test_batch_changes_are_all_or_none(api: Api):
    program, course = await one_course(api)
    cid = course["id"]
    labs = [(await api.assessment(cid, f"Lab {n}", 5))["id"] for n in range(3)]
    quiz = (await api.categories(cid))["quiz"]
    url = f"/courses/{cid}/assessments:update"

    r = await api.call(
        "POST", url, json={"assessment_ids": labs, "category_id": quiz, "dropped": True}
    )
    assert {(a["category_id"], a["dropped"], a["weight"]) for a in r["updated"]} == {
        (quiz, True, 5)
    }
    # A total is split to the hundredth and adds up exactly.
    r = await api.call("POST", url, json={"assessment_ids": labs, "total_weight": 20})
    assert [a["weight"] for a in r["updated"]] == [6.67, 6.67, 6.66]
    # Dropped ones are left out of the course grade, so the total goes to the ones that count.
    await api.call("POST", url, json={"assessment_ids": labs[:2], "dropped": False})
    r = await api.call("POST", url, json={"assessment_ids": labs, "total_weight": 15})
    assert [a["weight"] for a in r["updated"]] == [7.5, 7.5, 6.66]
    await api.call("POST", url, 422, json={"assessment_ids": labs, "total_weight": 12.345})
    await api.call("POST", url, 422, json={"assessment_ids": labs, "weight": 1, "total_weight": 20})
    await api.call("POST", url, 422, json={"assessment_ids": labs, "weight": None})

    # An assessment of another course changes nothing, here or when deleting.
    other = await api.course(program["id"], course["term_ids"])
    stranger = (await api.assessment(other["id"], "Elsewhere", 5))["id"]
    await api.call("POST", url, 404, json={"assessment_ids": [*labs, stranger], "weight": 1})
    await api.call(
        "POST", f"/courses/{cid}/assessments:delete", 404,
        json={"assessment_ids": [labs[0], stranger]},
    )  # fmt: skip
    assert [a["weight"] for a in (await api.gradebook(cid))["assessments"]] == [7.5, 7.5, 6.66]

    await api.call("POST", f"/courses/{cid}/assessments:delete", json={"assessment_ids": labs[:2]})
    assert [a["id"] for a in (await api.gradebook(cid))["assessments"]] == labs[2:]


async def test_events_say_what_changed(api: Api, app: FastAPI):
    _, course = await one_course(api)
    user_id = (await api.call("GET", "/programs"))["items"][0]["id"]  # any id; user from the app
    del user_id
    async with app.state.session_factory() as db:
        owner = await db.scalar(select(models.GradingScale.user_id))
    assert owner
    with collect_events(app, owner) as pushed:
        a = await api.assessment(course["id"], "Quiz", 10, due_date="2025-10-01")
        await api.call("PATCH", f"/assessments/{a['id']}", json={"score_percentage": 80})
        points = {"points_earned": 9, "points_possible": 10}
        await api.call("PATCH", f"/assessments/{a['id']}", json=points)
        # 90/100 is the same 90 percent but a different score as typed
        points = {"points_earned": 90, "points_possible": 100}
        await api.call("PATCH", f"/assessments/{a['id']}", json=points)
        await api.call("PATCH", f"/assessments/{a['id']}", json={"due_date": "2025-10-02"})
        # an explicit 23:59 falls on the same moment as "end of day", but now shows a time
        await api.call("PATCH", f"/assessments/{a['id']}", json={"due_time": "23:59:00"})
        await api.call("PATCH", f"/assessments/{a['id']}", json={"note": "same"})
        await api.call("PATCH", f"/assessments/{a['id']}", json={"note": "same"})
        await api.call("PATCH", f"/courses/{course['id']}/grade", json={"target_points": 3.7})
        await api.call("DELETE", f"/assessments/{a['id']}")
    kinds = [
        (e["type"], e["data"].get("changed")) for e in pushed if e["type"].startswith("grading.")
    ]
    assert kinds == [
        ("grading.assessment.created", ["due_date"]),
        ("grading.assessment.updated", ["score_percentage"]),
        ("grading.assessment.updated", ["score_percentage", "points_earned", "points_possible"]),
        ("grading.assessment.updated", ["points_earned", "points_possible"]),
        ("grading.assessment.updated", ["due_date"]),
        ("grading.assessment.updated", ["due_time"]),
        ("grading.assessment.updated", ["note"]),  # the repeated identical note publishes nothing
        ("grading.course_result.updated", None),
        ("grading.assessment.deleted", []),
    ]


async def test_point_scores_obey_the_percentage_limit(api: Api):
    _, course = await one_course(api)
    a = await api.assessment(course["id"], "Quiz", 10)
    r = await api.call(
        "PATCH",
        f"/assessments/{a['id']}",
        422,
        json={"points_earned": 1001, "points_possible": 100},
    )
    assert r["error"]["code"] == "grading.points_invalid"
    bonus = await api.call(
        "PATCH", f"/assessments/{a['id']}", json={"points_earned": 105, "points_possible": 100}
    )
    assert bonus["score_percentage"] == 105


# --- term and Program figures ---------------------------------------------------------------


async def build_program(api: Api) -> dict[str, Any]:
    """The 'program' dataset of `fixtures/grading_cases.json`, through the API."""
    program = await api.program(credit_requirement=10)
    pid = program["id"]
    terms = {
        "T1": (await api.term(pid, "T1", "2024-09-01", "2024-12-20"))["id"],
        "T2": (await api.term(pid, "T2", "2025-01-06", "2025-04-30"))["id"],
        "T3": (await api.term(pid, "T3", "2025-09-01", "2025-12-20"))["id"],
    }
    spec = [
        ("c1", 0.5, True, ["T1"], 85), ("c2", 0.5, True, ["T1"], 72),
        ("c3", 1.0, True, ["T1", "T2"], 77), ("c4", 0.5, True, ["T2"], 60),
        ("c5", 0.5, False, ["T2"], 95), ("c6", 0.5, True, ["T3"], None),
        ("c7", 0.5, True, ["T3"], "pass"),
    ]  # fmt: skip
    courses: dict[str, str] = {}
    for name, credits, in_gpa, term_names, final in spec:
        course = await api.course(
            pid, [terms[t] for t in term_names], code=name.upper(), credits=credits,
            include_in_gpa=in_gpa,
        )  # fmt: skip
        courses[name] = course["id"]
        if final == "pass":
            body: dict[str, Any] = {"basis": "pass_fail", "pass_fail_result": "pass"}
        else:
            body = {"final_override_percentage": final}
        await api.call("PATCH", f"/courses/{course['id']}/grade", json=body)
    return {"program": pid, "terms": terms, "courses": courses}


async def test_term_and_program_summaries(api: Api):
    ids = await build_program(api)
    pid, terms = ids["program"], ids["terms"]

    t1 = await api.call("GET", f"/terms/{terms['T1']}/grade-summary")
    assert (t1["gpa"], t1["average_percentage"], t1["credits_counted"]) == (3.35, 78.5, 1.0)
    assert [c["code"] for c in t1["courses"]] == ["C1", "C2", "C3"]
    c3 = t1["courses"][2]
    assert (c3["year_long"], c3["attributed_credits"], c3["counts_in_gpa"]) == (True, 0.0, True)
    assert t1["credits_total"] == 1.0

    t2 = await api.call("GET", f"/terms/{terms['T2']}/grade-summary")
    assert (t2["gpa"], t2["average_percentage"], t2["excluded_count"]) == (2.767, 71.333, 1)
    assert (t2["credits_total"], t2["credits_earned"]) == (2.0, 2.0)
    t3 = await api.call("GET", f"/terms/{terms['T3']}/grade-summary")
    assert (t3["gpa"], t3["credits_earned"], t3["excluded_count"]) == (None, 0.5, 1)
    assert t3["in_progress_count"] == 1
    assert [c["status"] for c in t3["courses"]] == ["in_progress", "passed"]

    program = await api.call("GET", f"/programs/{pid}/grade-summary")
    assert (program["gpa"], program["average_percentage"]) == (3.0, 74.2)
    assert (program["credits_counted"], program["credits_earned"]) == (2.5, 3.5)
    assert (program["credits_required"], program["progress"]) == (10, 0.35)
    assert (program["term_count"], program["graded_course_count"]) == (3, 4)
    assert [(t["name"], t["gpa"], t["cumulative_gpa"]) for t in program["terms"]] == [
        ("T1", 3.35, 3.35), ("T2", 2.767, 3.0), ("T3", None, 3.0)
    ]  # fmt: skip

    # The user's rule for year-long courses moves the credits between terms.
    await api.call(
        "PUT", f"/programs/{pid}/grading-scale", json={"year_course_attribution": "split_evenly"}
    )
    t1 = await api.call("GET", f"/terms/{terms['T1']}/grade-summary")
    assert (t1["gpa"], t1["credits_counted"]) == (3.333, 1.5)
    t2 = await api.call("GET", f"/terms/{terms['T2']}/grade-summary")
    assert t2["gpa"] == 2.5
    assert (await api.call("GET", f"/programs/{pid}/grade-summary"))["gpa"] == 3.0

    grades = await api.call("GET", f"/programs/{pid}/course-grades")
    assert grades["max_points"] == 4.0
    by_code = {g["code"]: g for g in grades["items"]}
    assert (by_code["C1"]["points"], by_code["C1"]["letter"]) == (4.0, "A")
    assert by_code["C7"]["status"] == "passed"
    assert by_code["C7"]["points"] is None
    assert by_code["C6"]["status"] == "in_progress"


async def test_in_progress_courses_count_when_asked_or_set_for_the_program(api: Api):
    program, course = await one_course(api, credits=1)
    cid = course["id"]
    await api.assessment(cid, "Done", 50, score_percentage=90)
    await api.assessment(cid, "Later", 50)
    term_id = course["term_ids"][0]
    plain = await api.call("GET", f"/terms/{term_id}/grade-summary")
    assert plain["gpa"] is None
    included = await api.call(
        "GET", f"/terms/{term_id}/grade-summary", params={"include_in_progress": True}
    )
    assert included["gpa"] == 4.0
    assert included["courses"][0]["status"] == "in_progress"
    # Without the parameter the Program's setting decides, for the summary and the what-if.
    await api.call(
        "PATCH",
        "/me/settings/grading",
        json={
            "scope_type": "program",
            "scope_id": program["id"],
            "values": {"count_in_progress": True},
        },
    )
    assert (await api.call("GET", f"/terms/{term_id}/grade-summary"))["gpa"] == 4.0
    what_if = await api.call("POST", f"/terms/{term_id}/grade-summary:simulate", json={})
    assert what_if["gpa"] == 4.0
    explicit = await api.call(
        "GET", f"/terms/{term_id}/grade-summary", params={"include_in_progress": False}
    )
    assert explicit["gpa"] is None


async def test_term_what_if_over_http(api: Api):
    ids = await build_program(api)
    t3 = ids["terms"]["T3"]
    c6 = ids["courses"]["c6"]
    result = await api.call(
        "POST", f"/terms/{t3}/grade-summary:simulate", json={"scores": {c6: 86}, "target_gpa": 3.7}
    )
    assert (result["gpa"], result["gap"], result["reachable"]) == (4.0, -0.3, True)
    assert result["ignored"] == []
    result = await api.call(
        "POST", f"/terms/{t3}/grade-summary:simulate", json={"scores": {"nope": 86}}
    )
    assert result["ignored"] == [{"id": "nope", "reason": "unknown"}]
    result = await api.call(
        "POST", f"/terms/{t3}/grade-summary:simulate", json={"scores": {}, "target_gpa": 3.7}
    )
    assert (result["gpa"], result["required_percentage"]) == (None, 79.45)


async def test_hidden_gpa_flag_travels_with_the_figures(api: Api):
    program, course = await one_course(api)
    await api.call("PUT", f"/programs/{program['id']}/grading-scale", json={"hide_grades": True})
    assert (await api.gradebook(course["id"]))["scale"]["hide_grades"] is True
    term_id = course["term_ids"][0]
    assert (await api.call("GET", f"/terms/{term_id}/grade-summary"))["hide_grades"] is True
    assert (await api.call("GET", f"/programs/{program['id']}/grade-summary"))[
        "hide_grades"
    ] is True


# --- clean-up and ownership -----------------------------------------------------------------


async def count(app: FastAPI, model: Any) -> int:
    async with app.state.session_factory() as db:
        return await db.scalar(select(func.count()).select_from(model)) or 0


async def test_deleting_courses_and_programs_removes_their_gradebooks(api: Api, app: FastAPI):
    program, course = await one_course(api)
    other = await api.course(program["id"], course["term_ids"])
    await api.assessment(course["id"], "A", 10)
    await api.assessment(other["id"], "B", 10)
    await api.gradebook(course["id"])
    assert await count(app, models.GradingAssessment) == 2
    assert await count(app, models.GradingCategory) == 14

    await api.call("DELETE", f"/courses/{course['id']}")
    assert await count(app, models.GradingAssessment) == 1
    assert await count(app, models.GradingCategory) == 7
    assert await count(app, models.GradingCourseResult) == 1

    # The last Program cannot go; the other one keeps only its own scale.
    await api.call("POST", "/programs", json={"name": "Other", "timezone": "America/Toronto"})
    await api.call("DELETE", f"/programs/{program['id']}")
    for model in (models.GradingAssessment, models.GradingCategory, models.GradingCourseResult):
        assert await count(app, model) == 0, model
    assert await count(app, models.GradingScale) == 1


async def test_other_peoples_data_is_not_found(
    api: Api, app: FastAPI, client: AsyncClient, make_user: MakeUser, login_as: LoginAs
):
    program, course = await one_course(api)
    term_id = course["term_ids"][0]
    a = await api.assessment(course["id"], "Quiz", 10)
    category = (await api.gradebook(course["id"]))["categories"][0]

    intruder = await make_user(email="intruder@example.com")
    await login_as(client, intruder)
    cid, pid = course["id"], program["id"]
    attempts: list[tuple[str, str, dict[str, Any]]] = [
        ("GET", f"/programs/{pid}/grading-scale", {}),
        ("PUT", f"/programs/{pid}/grading-scale", {"json": {"hide_grades": True}}),
        ("GET", f"/courses/{cid}/gradebook", {}),
        ("PATCH", f"/courses/{cid}/grade", {"json": {"basis": "pass_fail"}}),
        ("POST", f"/courses/{cid}/grading-categories", {"json": {"name": "x"}}),
        ("PATCH", f"/grading-categories/{category['id']}", {"json": {"name": "x"}}),
        ("DELETE", f"/grading-categories/{category['id']}", {}),
        ("PUT", f"/courses/{cid}/grading-category-order", {"json": {"category_ids": []}}),
        ("GET", f"/courses/{cid}/assessments", {}),
        ("POST", f"/courses/{cid}/assessments", {"json": {"title": "x"}}),
        ("POST", f"/courses/{cid}/assessments:batch", {"json": {"assessments": [{"title": "x"}]}}),
        ("PATCH", f"/assessments/{a['id']}", {"json": {"score_percentage": 1}}),
        ("DELETE", f"/assessments/{a['id']}", {}),
        ("POST", f"/courses/{cid}/gradebook:simulate", {"json": {}}),
        ("POST", f"/courses/{cid}/gradebook:suggest", {"json": {}}),
        ("GET", f"/terms/{term_id}/grade-summary", {}),
        ("POST", f"/terms/{term_id}/grade-summary:simulate", {"json": {}}),
        ("GET", f"/programs/{pid}/grade-summary", {}),
        ("GET", f"/programs/{pid}/course-grades", {}),
    ]
    for method, url, kwargs in attempts:
        r = await client.request(method, url, **kwargs)
        assert r.status_code == 404, (method, url, r.text)
        assert r.json()["error"]["code"] == "common.not_found"

    async with system_ctx(app.state, intruder.id) as ctx:
        with pytest.raises(AppError) as info:
            await registry.invoke(
                ctx, "grading.assessment.find", {"query": "quiz", "course_id": cid}, "agent"
            )
        assert info.value.code == "common.not_found"
        # Without a course the search covers only the caller's own Programs: nothing here.
        found = await registry.invoke(ctx, "grading.assessment.find", {"query": "quiz"}, "agent")
        assert candidates(found) == []


def candidates(out: Any) -> list[dict[str, Any]]:
    assert isinstance(out, dict)  # agent output is trimmed JSON
    return out["items"]


# --- agent surface --------------------------------------------------------------------------


async def test_finding_assessments_by_name(api: Api, app: FastAPI):
    program, course = await one_course(api)
    other = await api.course(program["id"], course["term_ids"], code="MAT100")
    labs = await api.call(
        "POST", f"/courses/{course['id']}/grading-categories", json={"name": "Labs"}
    )
    lab3 = await api.assessment(course["id"], "Lab 3", 5, category_id=labs["id"])
    await api.assessment(course["id"], "Lab 4", 5)
    midterm = await api.assessment(course["id"], "Midterm Exam", 20)
    await api.assessment(other["id"], "Lab 3", 5)
    async with app.state.session_factory() as db:
        owner = await db.scalar(select(models.GradingScale.user_id))
    assert owner

    async with system_ctx(app.state, owner) as ctx:
        ctx.actor = "agent"
        got = await registry.invoke(
            ctx, "grading.assessment.find", {"query": "lab3", "course_id": course["id"]}, "agent"
        )
        assert [i["id"] for i in candidates(got)][:1] == [lab3["id"]]
        assert candidates(got)[0]["score"] == 1.0
        assert candidates(got)[0]["category_name"] == "Labs"
        mid = await registry.invoke(
            ctx, "grading.assessment.find", {"query": "midterm", "course_id": course["id"]}, "agent"
        )
        assert candidates(mid)[0]["id"] == midterm["id"]
        nothing = await registry.invoke(
            ctx, "grading.assessment.find", {"query": "zzzz", "course_id": course["id"]}, "agent"
        )
        assert candidates(nothing) == []


async def test_finding_assessments_prefers_the_current_term(api: Api, app: FastAPI):
    program, old = await one_course(api, code="APS105", title="Computer Fundamentals")
    winter = await api.term(program["id"], "Winter", "2027-01-04", "2027-04-30")
    new = await api.course(program["id"], [winter["id"]], code="APS106", title="Programming")
    old_mid = await api.assessment(old["id"], "Midterm", 20, due_date="2026-10-15")
    new_mid = await api.assessment(new["id"], "Midterm", 20, due_date="2027-02-20")
    async with app.state.session_factory() as db:
        owner = await db.scalar(select(models.GradingScale.user_id))
    assert owner

    from semestra.core.context import ScopeRef

    async with system_ctx(app.state, owner) as ctx:
        ctx.scope = ScopeRef(program["id"], winter["id"])
        found = candidates(
            await registry.invoke(ctx, "grading.assessment.find", {"query": "midterm"}, "agent")
        )
    assert [c["id"] for c in found] == [new_mid["id"], old_mid["id"]]
    assert (found[0]["course_code"], found[0]["course_title"], found[0]["in_current_term"]) == (
        "APS106",
        "Programming",
        True,
    )
    assert found[1]["in_current_term"] is False

    # One course asked for by id still says whether it is in the current term.
    async with system_ctx(app.state, owner) as ctx:
        ctx.scope = ScopeRef(program["id"], winter["id"])
        for course, expected in ((new, True), (old, False)):
            one = candidates(
                await registry.invoke(
                    ctx,
                    "grading.assessment.find",
                    {"query": "midterm", "course_id": course["id"]},
                    "agent",
                )
            )
            assert [c["in_current_term"] for c in one] == [expected]


async def test_agent_tools_are_described_and_list_fields_can_be_selected(api: Api, app: FastAPI):
    names = {c.name for c in registry.list(expose="agent") if c.name.startswith("grading.")}
    assert {"grading.gradebook.get", "grading.assessment.find"} <= names
    core = {c.name for c in registry.list() if c.agent_core and c.name.startswith("grading.")}
    assert core == {"grading.assessment.find"}

    _, course = await one_course(api)
    await api.assessment(course["id"], "Quiz", 10, note="private")
    async with app.state.session_factory() as db:
        owner = await db.scalar(select(models.GradingScale.user_id))
    assert owner
    async with system_ctx(app.state, owner) as ctx:
        out = await registry.invoke(
            ctx,
            "grading.assessment.list",
            {"course_id": course["id"], "fields": ["title", "weight"]},
            "agent",
        )
        assert isinstance(out, dict)
        assert set(out["items"][0]) == {"id", "title", "weight"}


# --- calendar (M04) -------------------------------------------------------------------------


async def test_rounding_before_lookup_can_be_turned_off(api: Api):
    program, course = await one_course(api)
    cid = course["id"]
    await api.assessment(cid, "Everything", 100, score_percentage=84.6)
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["final_points"], summary["final_letter"]) == (4.0, "A")
    scale = await api.call(
        "PUT", f"/programs/{program['id']}/grading-scale", json={"round_before_lookup": False}
    )
    assert scale["round_before_lookup"] is False
    summary = (await api.gradebook(cid))["summary"]
    assert (summary["final_points"], summary["final_letter"]) == (3.7, "A-")
    assert summary["target_percentage"] == 85


async def test_a_score_is_a_percentage_or_points_never_both(api: Api):
    _, course = await one_course(api)
    a = await api.assessment(course["id"], "Quiz", 100, points_earned=18, points_possible=20)
    await api.call(
        "PATCH",
        f"/assessments/{a['id']}",
        422,
        json={"score_percentage": 50, "points_possible": 40},
    )
    r = await api.call("PATCH", f"/assessments/{a['id']}", json={"score_percentage": 50})
    assert (r["score_percentage"], r["points_earned"], r["points_possible"]) == (50, None, None)
    # Points possible alone cannot turn a plain percentage into points.
    await api.call("PATCH", f"/assessments/{a['id']}", 422, json={"points_possible": 40})
    r = await api.call("PATCH", f"/assessments/{a['id']}", json={"score_percentage": None})
    assert r["score_percentage"] is None
    # Clearing a points score with a new maximum clears it, keeping the maximum for later.
    b = await api.assessment(course["id"], "Lab", 0, points_earned=18, points_possible=20)
    r = await api.call(
        "PATCH",
        f"/assessments/{b['id']}",
        json={"score_percentage": None, "points_possible": 25},
    )
    assert (r["score_percentage"], r["points_earned"], r["points_possible"]) == (None, None, 25)
    await api.call(
        "PATCH",
        f"/assessments/{b['id']}",
        422,
        json={"score_percentage": None, "points_earned": 10},
    )


async def test_upcoming_assessments(api: Api):
    program, course = await one_course(api)
    cid = course["id"]
    late = await api.assessment(cid, "Late", 10, due_date="2026-12-10")
    soon = await api.assessment(cid, "Soon", 10, due_date="2026-11-01")
    await api.assessment(cid, "Undated", 10)
    await api.assessment(cid, "Done", 10, due_date="2026-10-01", score_percentage=80)
    await api.assessment(cid, "Dropped", 10, due_date="2026-10-02", dropped=True)
    out = await api.call(
        "GET", f"/programs/{program['id']}/upcoming-assessments", params={"course_id": cid}
    )
    assert [a["id"] for a in out["items"]] == [soon["id"], late["id"]]
    out = await api.call(
        "GET", f"/programs/{program['id']}/upcoming-assessments", params={"limit": 1}
    )
    assert [a["title"] for a in out["items"]] == ["Soon"]


async def test_category_figures_in_the_summary(api: Api):
    _, course = await one_course(api)
    cid = course["id"]
    book = await api.gradebook(cid)
    quiz = next(c for c in book["categories"] if c["key"] == "quiz")
    await api.assessment(cid, "Q1", 20, category_id=quiz["id"], score_percentage=80)
    await api.assessment(cid, "Q2", 20, category_id=quiz["id"])
    await api.assessment(cid, "Final", 60)
    summary = (await api.gradebook(cid))["summary"]
    by = {c["category_id"]: c for c in summary["categories"]}
    assert by[quiz["id"]] == {
        "category_id": quiz["id"], "weight": 40, "graded_weight": 20, "average": 80,
        "contribution": 16,
    }  # fmt: skip
    assert by[None]["graded_weight"] == 0


async def test_a_batch_is_one_event_and_the_calendar_hears_only_what_it_shows(
    api: Api, app: FastAPI
):
    _, course = await one_course(api)
    async with app.state.session_factory() as db:
        owner = await db.scalar(select(models.GradingScale.user_id))
    assert owner
    items = [
        {"title": f"Lab {i}", "weight": 5, "due_date": "2026-11-0" + str(i)} for i in (1, 2, 3)
    ]
    with collect_events(app, owner) as pushed:
        out = await api.call(
            "POST", f"/courses/{course['id']}/assessments:batch", json={"assessments": items}
        )
        lab = out["created"][0]["id"]
        await api.call("PATCH", f"/assessments/{lab}", json={"weight": 7})  # not on the calendar
        await api.call("PATCH", f"/assessments/{lab}", json={"title": "Lab one"})
    created = [e for e in pushed if e["type"] == "grading.assessment.created"]
    assert len(created) == 1
    assert created[0]["data"]["assessment_ids"] == [a["id"] for a in out["created"]]
    # Through the tasks: once for the batch (the event is coalesced), then the title; the
    # weight is not on the calendar.
    assert sum(e["type"] == "calendar.changed" for e in pushed) == 2
