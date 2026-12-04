"""How a write's values read on its confirmation (`shown.py`): the rules Sem's card and the MCP
form share."""

from typing import Any

from semestra.modules.agent.shown import present, shape


def _after(change: dict[str, Any]) -> Any:
    out = present({"changes": [change]})
    assert out is not None
    return out["changes"][0]["shown"]["after"]


def test_a_fixed_value_is_worded_only_in_its_own_field() -> None:
    assert shape("accept", "decision") == {
        "k": "word",
        "key": "assistant_value_decision_accept",
        "v": "accept",
    }
    assert shape("accept", "title") == {"k": "text", "v": "accept"}


def test_an_empty_value_says_what_it_means_for_its_field() -> None:
    assert _after({"field": "list", "before": "Errands", "after": None}) == {
        "k": "word",
        "key": "assistant_value_inbox",
    }
    assert _after({"field": "score", "before": 80, "after": None}) == {
        "k": "word",
        "key": "assistant_value_cleared",
    }


def test_a_record_reads_its_name_once_then_its_times_and_fields() -> None:
    section = {
        "type_code": "LEC",
        "section_code": "LEC0101",
        "instructor": "B. Wang",
        "meetings": [
            {"weekday": 2, "start_time": "17:00:00", "end_time": "18:00", "location": "SF"}
        ],
    }
    tok = shape(section)
    # "LEC" is part of "LEC0101": named once.
    assert tok["name"] == "LEC0101"
    assert tok["parts"] == [{"label": "instructor", "v": {"k": "text", "v": "B. Wang"}}]
    meeting = tok["lists"][0]["records"][0]
    assert meeting["parts"] == [
        {"v": {"k": "weekly", "weekday": 2, "from": "17:00", "to": "18:00"}},
        {"v": {"k": "text", "v": "SF"}},  # a location says what it is
    ]


def test_a_day_and_its_time_read_as_one_moment_and_ranges_as_one() -> None:
    task = shape({"title": "Lab", "due_date": "2026-12-09", "due_time": "23:59", "all_day": False})
    assert task["parts"] == [
        {"label": "due_at", "v": {"k": "day_time", "date": "2026-12-09", "time": "23:59"}},
        {"label": "all_day", "v": {"k": "word", "key": "assistant_value_no"}},
    ]
    event = shape({"title": "Review", "start_at": "2026-12-05T17:00", "end_at": "2026-12-05T18:00"})
    assert event["parts"] == [
        {"v": {"k": "moments", "from": "2026-12-05T17:00", "to": "2026-12-05T18:00"}}
    ]


def test_new_records_are_rows_and_a_shortened_list_says_how_many_more() -> None:
    rows = _after({"field": "items", "after": [{"title": "A"}, {"title": "B"}], "count": 5})
    assert rows["k"] == "records"
    assert rows["count"] == 5
    listed = _after({"field": "lms_assignments", "after": ["Lab 1", "Lab 2"], "count": 12})
    assert listed["more"] == 10
