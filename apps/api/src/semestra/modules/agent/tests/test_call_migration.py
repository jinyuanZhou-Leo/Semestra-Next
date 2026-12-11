"""Upgrading to one row per tool call (migration 0116): every call of a stored conversation
becomes an `agent_calls` row with its result, a card keeps its id, and the call blocks, the
citation blocks and the late marks leave the messages. Call ids that repeat across answers pair
as the old code paired them."""

import json
import sqlite3
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config

from semestra.testing import API_DIR


def _cfg(path: Path) -> Config:
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    return cfg


def _message(
    db: sqlite3.Connection, id: str, role: str, at: str, content: list[Any], parts: Any = None
) -> None:
    db.execute(
        "INSERT INTO agent_messages (id, session_id, role, content, created_at, user_id, "
        "model_parts) VALUES (?, 's1', ?, ?, ?, 'u1', ?)",
        (id, role, json.dumps(content), at, None if parts is None else json.dumps(parts)),
    )


def _card(db: sqlite3.Connection, id: str, message: str, call: str, cap: str, **row: Any) -> None:
    db.execute(
        "INSERT INTO agent_proposals (id, session_id, message_id, call_id, capability, args, "
        "preview, status, result, decided_at, executed_at, created_at, user_id, display) "
        "VALUES (?, 's1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'u1', ?)",
        (
            id,
            message,
            call,
            cap,
            json.dumps(row.get("args", {})),
            json.dumps(row.get("preview")),
            row["status"],
            json.dumps(row.get("result")),
            row.get("decided_at"),
            row.get("decided_at"),
            row["created_at"],
            json.dumps(row.get("display")),
        ),
    )


def _returned(*results: tuple[str, list[Any]]) -> list[Any]:
    """A tool row's model parts: what the model got for each call, with its citations."""
    parts = [
        {
            "part_kind": "tool-return",
            "tool_name": "x",
            "tool_call_id": call_id,
            "content": "found",
            "metadata": {"ok": True, "citations": citations},
        }
        for call_id, citations in results
    ]
    return [{"kind": "request", "parts": parts}]


def _before(path: Path) -> sqlite3.Connection:
    command.upgrade(_cfg(path), "0114")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    db.execute(
        "INSERT INTO agent_sessions (id, pinned, state, created_at, updated_at, user_id) "
        "VALUES ('s1', 0, '{}', '2026-12-01', '2026-12-01', 'u1')"
    )
    return db


def _after(path: Path) -> sqlite3.Connection:
    command.upgrade(_cfg(path), "0116")
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    return db


def test_calls_cards_and_late_notes_become_call_rows(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = _cfg(path)
    db = _before(path)
    cited = [{"id": "i1:p1-1", "title": "Syllabus.pdf"}]
    _message(db, "m1", "user", "2026-12-01 10:00", [{"type": "text", "text": "hi"}])
    # Two reads, the second cited a file.
    _message(db, "m2", "assistant", "2026-12-01 10:01", [
        {"type": "text", "text": "Looking"},
        {"type": "tool_call", "id": "c1", "name": "academics__term__list", "args": {"x": 1}},
        {"type": "tool_call", "id": "c2", "name": "files__document__search", "args": {}},
        {"type": "timing", "thinking_ms": 5},
    ])  # fmt: skip
    _message(db, "m3", "tool", "2026-12-01 10:02", [
        {"type": "tool_result", "call_id": "c1", "name": "academics__term__list",
         "content": "[]", "is_error": False, "display": {"count": 2}},
        {"type": "tool_result", "call_id": "c2", "name": "files__document__search",
         "content": "found", "is_error": False},
        {"type": "citation", "id": "i1:p1-1", "title": "Syllabus.pdf"},
    ], _returned(("c1", []), ("c2", cited)))  # fmt: skip
    # The next answer uses `c1` again (the provider's ids repeat): a card, approved.
    _message(db, "m4", "assistant", "2026-12-01 10:03", [
        {"type": "tool_call", "id": "c1", "name": "grading__assessment__update", "args": {}},
    ])  # fmt: skip
    _card(db, "p1", "m4", "c1", "grading.assessment.update", status="executed",
          result={"score": 9}, display={"target": ["Lab 3"]},
          created_at="2026-12-01 10:03", decided_at="2026-12-01 10:04")  # fmt: skip
    _message(db, "m5", "tool", "2026-12-01 10:04", [
        {"type": "tool_result", "call_id": "c1", "name": "grading__assessment__update",
         "content": "{}", "is_error": False, "changed": True, "write": True},
    ], _returned(("c1", [])))  # fmt: skip
    # A card approved after the user wrote again: its note carried a late mark. And one left
    # pending, already marked expired.
    _message(db, "m6", "assistant", "2026-12-01 10:05", [
        {"type": "tool_call", "id": "c3", "name": "tasks__item__create", "args": {}},
        {"type": "tool_call", "id": "c4", "name": "tasks__item__delete", "args": {}},
    ])  # fmt: skip
    _card(db, "p2", "m6", "c3", "tasks.item.create", status="executed",
          created_at="2026-12-01 10:05", decided_at="2026-12-01 10:08")  # fmt: skip
    _card(db, "p3", "m6", "c4", "tasks.item.delete", status="expired",
          created_at="2026-12-01 10:05")  # fmt: skip
    _message(db, "m7", "user", "2026-12-01 10:06", [{"type": "text", "text": "never mind"}])
    late = {"capability": "tasks.item.create", "args": {}, "ran": True, "ok": True}
    _message(db, "m8", "user", "2026-12-01 10:08", [
        {"type": "note", "text": "It was created.", "late": late},
    ])  # fmt: skip
    db.commit()
    db.close()

    command.upgrade(cfg, "0116")

    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    rows = db.execute("SELECT * FROM agent_calls ORDER BY message_id, position").fetchall()
    got = [
        (r["id"] if r["card"] else "-", r["message_id"], r["position"], r["call_id"],
         r["capability"], r["status"], bool(r["changed"]), r["note_id"])
        for r in rows
    ]  # fmt: skip
    assert got == [
        ("-", "m2", 0, "c1", "academics.term.list", "executed", False, None),
        ("-", "m2", 1, "c2", "files.document.search", "executed", False, None),
        ("p1", "m4", 0, "c1", "grading.assessment.update", "executed", True, None),
        ("p2", "m6", 0, "c3", "tasks.item.create", "executed", True, "m8"),
        ("p3", "m6", 1, "c4", "tasks.item.delete", "pending", False, None),
    ]
    by_call = {(r["message_id"], r["call_id"]): r for r in rows}
    assert json.loads(by_call["m2", "c1"]["args"]) == {"x": 1}
    assert json.loads(by_call["m2", "c1"]["display"]) == {"count": 2}
    assert json.loads(by_call["m2", "c2"]["citations"]) == cited
    assert json.loads(by_call["m4", "c1"]["display"]) == {"target": ["Lab 3"]}

    content = {
        r["id"]: json.loads(r["content"])
        for r in db.execute("SELECT id, content FROM agent_messages")
    }
    assert content["m2"] == [
        {"type": "text", "text": "Looking"},
        {"type": "timing", "thinking_ms": 5},
    ]
    assert content["m3"] == content["m5"] == content["m6"] == []
    assert content["m8"] == [{"type": "note", "text": "It was created."}]
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert "agent_proposals" not in tables
    db.close()

    # Going back restores the cards and the call blocks.
    command.downgrade(cfg, "0114")
    db = sqlite3.connect(path)
    cards = db.execute("SELECT id, call_id, status FROM agent_proposals ORDER BY id").fetchall()
    assert cards == [("p1", "c1", "executed"), ("p2", "c3", "executed"), ("p3", "c4", "pending")]
    m2, m3 = (
        json.loads(
            db.execute("SELECT content FROM agent_messages WHERE id = ?", (m,)).fetchone()[0]
        )
        for m in ("m2", "m3")
    )
    assert [(b["type"], b.get("id")) for b in m2] == [
        ("text", None), ("tool_call", "c1"), ("tool_call", "c2"), ("timing", None)
    ]  # fmt: skip
    assert [(b["type"], b["call_id"]) for b in m3] == [("tool_result", "c1"), ("tool_result", "c2")]


def test_a_result_answers_the_latest_call_with_its_id(tmp_path: Path):
    # The stream was cut before `cX` of the first answer got a result; the next answer used `cX`
    # again and got one. The result is the second answer's; the first call stays unanswered.
    path = tmp_path / "m.db"
    db = _before(path)
    find = {"type": "tool_call", "id": "cX", "name": "grading__assessment__find", "args": {}}
    _message(db, "m1", "user", "2026-12-01 10:00", [{"type": "text", "text": "lab 3?"}])
    _message(db, "m2", "assistant", "2026-12-01 10:01", [find])
    _message(db, "m3", "user", "2026-12-01 10:02", [{"type": "text", "text": "again"}])
    _message(db, "m4", "assistant", "2026-12-01 10:03", [find])
    _message(db, "m5", "tool", "2026-12-01 10:04", [
        {"type": "tool_result", "call_id": "cX", "name": "grading__assessment__find",
         "content": "[]", "is_error": False, "display": {"count": 1}},
    ], _returned(("cX", [])))  # fmt: skip
    db.commit()
    db.close()

    rows = (
        _after(path)
        .execute("SELECT message_id, status, display FROM agent_calls ORDER BY message_id")
        .fetchall()
    )
    got = [(r["message_id"], r["status"], json.loads(r["display"])) for r in rows]
    assert got == [("m2", "called", None), ("m4", "executed", {"count": 1})]


def test_late_notes_find_their_card_by_its_arguments(tmp_path: Path):
    # Two cards of one capability approved together after the user wrote again: each note goes
    # with the card whose arguments it names, not the one decided last.
    path = tmp_path / "m.db"
    db = _before(path)
    _message(db, "m1", "assistant", "2026-12-01 10:00", [
        {"type": "tool_call", "id": "c1", "name": "tasks__item__create", "args": {"title": "A"}},
        {"type": "tool_call", "id": "c2", "name": "tasks__item__create", "args": {"title": "B"}},
    ])  # fmt: skip
    for card, call_id, title in (("p1", "c1", "A"), ("p2", "c2", "B")):
        _card(db, card, "m1", call_id, "tasks.item.create", status="executed",
              args={"title": title}, created_at="2026-12-01 10:00",
              decided_at="2026-12-01 10:05")  # fmt: skip
    _message(db, "m2", "user", "2026-12-01 10:01", [{"type": "text", "text": "later"}])
    for note, title in (("n1", "B"), ("n2", "A")):
        late = {"capability": "tasks.item.create", "args": {"title": title}, "ran": True}
        _message(db, note, "user", "2026-12-01 10:05", [
            {"type": "note", "text": f"{title} was created.", "late": late},
        ])  # fmt: skip
    db.commit()
    db.close()

    rows = _after(path).execute("SELECT id, note_id FROM agent_calls ORDER BY id").fetchall()
    assert [tuple(r) for r in rows] == [("p1", "n2"), ("p2", "n1")]
