"""How a write's values read on its confirmation (`shown.py`): the rules Sem's card and the MCP
form share."""

import json
import typing
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from semestra.modules.agent import mcp_elicit
from semestra.modules.agent.shown import (
    _EMPTY,  # pyright: ignore[reportPrivateUsage]
    _WORDS,  # pyright: ignore[reportPrivateUsage]
    ShownValue,
    edit_schema,
    present,
    shape,
)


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
        "key": "tasks_view_inbox",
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


def test_a_value_that_reads_as_another_is_worded_and_offered_as_that_one() -> None:
    assert shape("urgent", "priority") == {"k": "word", "key": "tasks_priority_high", "v": "urgent"}

    class Update(BaseModel):
        priority: typing.Literal["none", "low", "medium", "high", "urgent"] | None = None
        title: str | None = Field(default=None)

    options = edit_schema(Update)["properties"]["priority"]["x-options"]
    assert [(o["v"], o["shown"]["key"], o["same"]) for o in options] == [
        ("none", "tasks_priority_none", []),
        ("low", "tasks_priority_low", []),
        ("medium", "tasks_priority_medium", []),
        ("high", "tasks_priority_high", ["urgent"]),
    ]


def test_a_repeat_reads_as_the_tasks_page_words_it() -> None:
    def key(rule: dict[str, Any]) -> tuple[Any, ...]:
        tok = shape({"interval": 1, "weekdays": [], "until": None} | rule, "repeat")
        return tok["key"], tok["count"], tok["on"], tok["weekdays"]

    assert key({"frequency": "weekly"}) == ("tasks_repeat_weekly", None, None, [])
    assert key({"frequency": "weekly", "weekdays": ["fr", "mo", "tu", "we", "th"]}) == (
        "tasks_repeat_weekdays",
        None,
        None,
        [],
    )
    assert key({"frequency": "weekly", "interval": 2}) == ("tasks_repeat_biweekly", None, None, [])
    assert key({"frequency": "weekly", "weekdays": ["we", "mo"]}) == (
        "tasks_repeat_weekly",
        None,
        "tasks_repeat_weekly_on",
        [1, 3],
    )
    assert key({"frequency": "monthly", "interval": 3, "weekdays": ["sa"]}) == (
        "tasks_repeat_every_months",
        3,
        "tasks_repeat_on",
        [6],
    )


# One of each kind of token, as `present` makes them.
_SAMPLES: list[dict[str, Any]] = [
    {"k": "text", "v": "Lab"},
    {"k": "word", "key": "tasks_priority_high", "v": "high"},
    {"k": "none"},
    {"k": "date", "v": "2026-12-09"},
    {"k": "time", "v": "23:59"},
    {"k": "moment", "v": "2026-12-05T17:00:00-05:00"},
    {"k": "color", "v": "subject-3"},
    {"k": "dates", "from": "2026-09-07", "to": "2026-12-31"},
    {"k": "day_time", "date": "2026-12-09", "time": "23:59"},
    {"k": "moments", "from": "2026-12-05T17:00:00-05:00", "to": "2026-12-05T18:00:00-05:00"},
    {"k": "weekday", "v": 2},
    {"k": "weekly", "weekday": 2, "from": "17:00", "to": "18:00"},
    {"k": "weeks", "from": 1, "to": 6},
    shape(
        {"frequency": "weekly", "interval": 2, "weekdays": ["mo", "we"], "until": "2026-12-31"},
        "repeat",
    ),
    {"k": "error", "code": "tasks.not_found"},
    {"k": "usage", "items": [{"kind": "schedule.meetings", "count": 3}]},
    {"k": "list", "items": [{"k": "text", "v": "Lab 1"}], "more": 4},
    shape({"title": "Quiz", "priority": "low", "meetings": [{"weekday": 2}]}),
    {"k": "records", "records": [shape({"title": "Quiz"})], "count": 1},
]


def _kinds() -> set[str]:
    union = typing.get_args(ShownValue.model_fields["root"].annotation)
    return {kind for model in union for kind in typing.get_args(model.model_fields["k"].annotation)}


def _keys(tok: Any) -> set[str]:
    """The message keys a token names."""
    if isinstance(tok, list):
        return {k for t in tok for k in _keys(t)}  # pyright: ignore[reportUnknownVariableType]
    if not isinstance(tok, dict):
        return set()
    own = {tok[f] for f in ("key", "on") if isinstance(tok.get(f), str)}
    if tok.get("k") == "repeat" and tok.get("until"):
        own.add("tasks_repeat_until")
    return own | {k for v in tok.values() for k in _keys(v)}  # pyright: ignore[reportUnknownVariableType]


def test_each_kind_of_token_is_typed_and_worded_on_the_mcp_form() -> None:
    """The web app words the published type (`ShownValue`), the MCP form `token_text`: a kind
    added to one of them fails here until the other words it too."""
    assert {s["k"] for s in _SAMPLES} == _kinds()
    for sample in _SAMPLES:
        assert ShownValue.model_validate(sample).model_dump(by_alias=True, exclude_unset=True)
        for locale in ("en", "zh-CN"):
            text = mcp_elicit.token_text(locale, sample)
            assert text, sample
            assert "{" not in text, text


def test_the_words_it_names_are_the_web_app_s() -> None:
    labels = json.loads(
        (Path(mcp_elicit.__file__).parent / "mcp_texts" / "labels.json").read_text("utf-8")
    )
    named = _keys(_SAMPLES) | set(_EMPTY.values()) | {"assistant_value_cleared"}
    for locale in ("en", "zh-CN"):
        assert named <= set(labels[locale]), named - set(labels[locale])
        for prefix in _WORDS.values():
            assert any(key.startswith(prefix) for key in labels[locale]), prefix
