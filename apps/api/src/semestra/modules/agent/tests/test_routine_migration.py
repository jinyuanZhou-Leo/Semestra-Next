"""Upgrading to routines on events (migrations 0088, 0093): reading announcements for changed
dates becomes a routine the user can see, turn on or off and change; it is on only for the users
who had it on, where a chat model can run it and the account has room among its routines on. A
user who had turned it off keeps it off, also on Programs bound later. Routines from before may
prepare drafts."""

import json
import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config

from semestra.modules.agent.routines.presets import BY_ID, preset_out
from semestra.testing import API_DIR

# The announcement preset's prompt as migration 0088 wrote it.
_PROMPT_THEN = {
    "en": "Read these new announcements and find what they change about deadlines, classes and "
    "exams. Prepare those changes for me to review and give me the link to review them. If "
    "nothing changes, there is nothing to tell me.",
    "zh-CN": "读这些新公告，找出其中改动的截止时间、上课和考试安排，整理好交给我核对，并给出核对的"  # noqa: RUF001
    "链接。没有变化就不用告诉我。",
}


def test_reading_announcements_becomes_a_routine_where_it_was_on(tmp_path: Path):
    path = tmp_path / "m.db"
    cfg = Config(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "migrations"))
    cfg.attributes["database_url"] = f"sqlite:///{path}"
    command.upgrade(cfg, "0087")
    db = sqlite3.connect(path)  # foreign keys are off: only the rows read are needed
    # zh: on by default; en: on, with another LMS setting; off: turned it off; none: no binding;
    # full: already has 10 routines on.
    users = (("zh", "zh-CN"), ("en", "en"), ("off", None), ("none", None), ("full", None))
    for user, locale in users:
        db.execute(
            "INSERT INTO auth_users (id, email, display_name, locale, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01')",
            (user, f"{user}@example.com", user, locale),
        )
    for row_id, user, data in (
        ("s1", "en", {"read_announcements": True, "sync_every": "1d"}),
        ("s2", "off", {"read_announcements": False}),
    ):
        db.execute(
            "INSERT INTO settings_values (id, user_id, namespace, scope_type, scope_id, data, "
            "created_at, updated_at) "
            "VALUES (?, ?, 'lms', 'account', '', ?, '2026-01-01', '2026-01-01')",
            (row_id, user, json.dumps(data)),
        )
    for user, program in (("zh", "p-zh"), ("en", "p-en"), ("off", "p-off"), ("full", "p-full")):
        db.execute(
            "INSERT INTO lms_program_bindings (program_id, connection_id, user_id, created_at, "
            "updated_at) VALUES (?, 'c', ?, '2026-01-01', '2026-01-01')",
            (program, user),
        )
    # zh can chat (a provider that always does); en has a compatible endpoint with no model
    # chosen for chat, which cannot.
    providers = (
        ("ai-zh", "zh", "anthropic"),
        ("ai-en", "en", "openai_compatible"),
        ("ai-off", "off", "anthropic"),
        ("ai-full", "full", "anthropic"),
    )
    for provider, user, kind in providers:
        db.execute(
            "INSERT INTO ai_providers (id, kind, display_name, capabilities, enabled, user_id, "
            "created_at, updated_at) VALUES (?, ?, 'x', '[\"chat\"]', 1, ?, '2026-01-01', "
            "'2026-01-01')",
            (provider, kind, user),
        )
    db.execute(
        'INSERT INTO agent_routines (id, user_id, program_id, title, prompt, "references", '
        "schedule, enabled, created_at, updated_at) VALUES ('r-old', 'none', 'p-none', 'Plan', "
        '\'Plan my day\', \'[]\', \'{"kind": "daily", "time": "08:00"}\', 1, '
        "'2026-01-01', '2026-01-01')"
    )
    for i in range(10):
        db.execute(
            'INSERT INTO agent_routines (id, user_id, program_id, title, prompt, "references", '
            "schedule, enabled, created_at, updated_at) VALUES (?, 'full', 'p-full', 'Plan', "
            '\'Plan my day\', \'[]\', \'{"kind": "daily", "time": "08:00"}\', 1, '
            "'2026-01-01', '2026-01-01')",
            (f"r-full-{i}",),
        )
    db.execute(
        "INSERT INTO academics_courses (id, program_id, title, code, subject_code, credits, "
        "include_in_gpa, instructors, planned_terms, sort_order, user_id, created_at, "
        "updated_at) VALUES ('k1', 'p-zh', 'Programming', 'APS105H1', 'APS', 0.5, 1, '[]', "
        "'[]', 0, 'zh', '2026-01-01', '2026-01-01')"
    )
    db.execute(
        "INSERT INTO lms_course_links (id, course_id, program_id, connection_id, "
        "external_course_id, sync_enabled, user_id, created_at, updated_at) "
        "VALUES ('l1', 'k1', 'p-zh', 'c', '101', 1, 'zh', '2026-01-01', '2026-01-01')"
    )
    for ext, state in (("n1", "failed"), ("n2", "ignored"), ("n3", None)):
        db.execute(
            "INSERT INTO lms_announcements (id, link_id, external_id, title, attachments, "
            "user_id, posted_at, changes_state, changes_error) "
            "VALUES (?, 'l1', ?, ?, '[]', 'zh', '2026-01-01', ?, 'ai.provider_error')",
            (f"a-{ext}", ext, f"Post {ext}", state),
        )
    db.commit()
    db.close()

    command.upgrade(cfg, "head")
    db = sqlite3.connect(path)
    routines = db.execute(
        "SELECT id, user_id, program_id, title, event, schedule, preset, enabled, permission "
        "FROM agent_routines WHERE preset IS NOT NULL ORDER BY user_id"
    ).fetchall()
    assert [(r[1], r[2], r[3], r[6], r[7], r[8]) for r in routines] == [
        ("en", "p-en", "Date changes in announcements", "announcement_changes", 0, "draft"),
        ("full", "p-full", "Date changes in announcements", "announcement_changes", 0, "draft"),
        ("off", "p-off", "Date changes in announcements", "announcement_changes", 0, "draft"),
        ("zh", "p-zh", "公告中的日期变化", "announcement_changes", 1, "draft"),
    ]
    assert db.execute("SELECT permission FROM agent_routines WHERE id = 'r-old'").fetchall() == [
        ("draft",)
    ]
    # Offered once: a deleted one is not added again when the Program is bound anew.
    offers = db.execute("SELECT user_id, program_id, preset FROM agent_preset_offers ORDER BY 1")
    assert offers.fetchall() == [
        ("en", "p-en", "announcement_changes"),
        ("full", "p-full", "announcement_changes"),
        ("off", "p-off", "announcement_changes"),
        ("zh", "p-zh", "announcement_changes"),
    ]
    assert all(json.loads(r[4])["kind"] == "announcement" and r[5] is None for r in routines)
    # As the preset added it then (its prompt has been rewritten since): with the LMS skill.
    for (prompt, references), locale in zip(
        db.execute(
            'SELECT prompt, "references" FROM agent_routines WHERE preset IS NOT NULL '
            "ORDER BY user_id"
        ),
        ("en", "en", "en", "zh-CN"),
        strict=True,
    ):
        preset = preset_out(BY_ID["announcement_changes"], locale)
        [skill] = preset.references
        assert prompt == f"/{skill.label} {_PROMPT_THEN[locale]}"
        assert json.loads(references) == [r.model_dump() for r in preset.references]
    # What had failed to be read (not what the user ignored) is a failed run to run again.
    [run] = db.execute('SELECT routine_id, status, reason, "trigger" FROM agent_routine_runs')
    assert run[:3] == (routines[3][0], "failed", "ai.provider_error")
    assert [t["ref"] for t in json.loads(run[3])] == ["announcement:n1"]
    settings = db.execute("SELECT user_id, data FROM settings_values ORDER BY user_id").fetchall()
    assert [(u, json.loads(d)) for u, d in settings] == [("en", {"sync_every": "1d"}), ("off", {})]
    # The choice stays on the account for Programs bound later.
    assert db.execute("SELECT user_id, preset FROM agent_preset_off").fetchall() == [
        ("off", "announcement_changes")
    ]
    db.close()
    command.downgrade(cfg, "0087")
