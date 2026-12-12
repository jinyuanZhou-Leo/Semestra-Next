"""Row rules a migration applies to the database and the matching reshape step applies to a
backup made before it (`modules/lms/older_backups.py`, M13 `register_reshape`): one function for
both, so a database and a backup of the same version come out the same (two copies once
disagreed on which row keeps a ref, and restoring such a backup broke a unique index).

Each rule is named for its migration (`synced_name_0061`) and is frozen with it: a migration must
do tomorrow what it did when it was written, so a rule depends on the standard library only, never
on the application's code, and it changes only to mend what the migration and the backup step got
wrong alike. A later change of the same rule is a new function for the new migration.
`tests/test_migration_rules.py` checks that each migration and one of its reshape steps call the
rule named for it, and that nothing here imports the application.
"""

import hashlib
import json
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import datetime
from typing import Any, Literal

# --- 0060: the materials settings leave the Program --------------------------------------------

# The materials settings and their defaults when they left the Program (2.2.0).
MATERIAL_DEFAULTS_0060: dict[str, Any] = {"sync": True, "store": "online"}


def materials_from_programs_0060(
    programs: Mapping[str, Mapping[str, Any]],
    courses: Mapping[str, Sequence[str]],
    own: Mapping[str, Mapping[str, Any]],
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """The materials settings set per Program (`programs`: each Program → its values, `{}` when
    it set none) as account and course values: what every Program had alike goes to the account;
    what they had apart goes to their courses (`courses`: Program → its courses) that do not set
    it themselves (`own`). Returns the account's values and each course's values to add."""
    defaults = MATERIAL_DEFAULTS_0060
    keys = {k for values in programs.values() for k in values if k in defaults}
    account: dict[str, Any] = {}
    per_course: dict[str, dict[str, Any]] = {}
    for key in sorted(keys):
        seen = {p: values.get(key, defaults[key]) for p, values in programs.items()}
        if len({json.dumps(v) for v in seen.values()}) == 1:
            value = next(iter(seen.values()))
            if value != defaults[key]:
                account[key] = value
            continue
        for program_id, value in seen.items():
            if value == defaults[key]:
                continue
            for course_id in courses.get(program_id, ()):
                if key not in own.get(course_id, {}):
                    per_course.setdefault(course_id, {})[key] = value
    return account, per_course


# --- 0061: a followed material's name is the one the sync gave its item ------------------------

_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f]")


def synced_name_0061(kind: object, title: str) -> str:
    """How the sync named an item until 2.2 (M07's `safe_name` of then for a file or page, its
    `clean_name` for a link)."""
    if kind == "link":
        return _UNSAFE_NAME.sub("", title).strip()
    name = _UNSAFE_NAME.sub("", title.replace("\\", "/").rsplit("/", 1)[-1]).strip()
    return name[:255] or "file"


# --- 0066: the files 2.0's Canvas tab saved ----------------------------------------------------

# The providers' names at 0066 (`LmsProvider.display_name`).
PROVIDER_NAMES_0066 = {"canvas": "Canvas"}


def saved_in_2_0_0066(ref: object) -> tuple[str, str, str] | None:
    """(provider, connection, file id) of a `source_ref` 2.0's Canvas tab wrote."""
    parts = ref.split(":") if isinstance(ref, str) else []
    if len(parts) == 5 and parts[0] == "lms" and parts[3] == "file" and all(parts):
        return parts[1], parts[2], parts[4]
    return None


# --- 0070: each followed item is exactly one `synced` material's -------------------------------

# What becomes of a `synced` material: it follows its item; another, later material follows the
# same item (`absent`, no item); its item is gone, the user's delete (`dismissed`); its item is
# no longer the LMS's, handed over (`absent`, its item kept).
Following = Literal["follows", "shared", "gone", "handed_over"]


def following_0070(
    synced: Sequence[tuple[str, str | None, str | None]], followed: Mapping[str, bool]
) -> list[Following]:
    """What becomes of each `synced` material (its own id, its item's id and its `state_at` as
    stored), in the order given: of materials sharing an item the latest stays (none set counts
    as oldest; equal `state_at` goes by the larger id, so the order given does not matter).
    `followed` holds each item there is, by id → whether the LMS keeps it."""
    latest_first = sorted(
        range(len(synced)), key=lambda i: (synced[i][2] or "", synced[i][0]), reverse=True
    )
    owned: set[str] = set()
    out: list[Following] = ["follows"] * len(synced)
    for i in latest_first:
        item_id = synced[i][1] or ""
        if item_id in owned:
            out[i] = "shared"
        elif item_id not in followed:
            out[i] = "gone"
        elif not followed[item_id]:
            out[i] = "handed_over"
        else:
            owned.add(item_id)
    return out


def link_version_0070(version: object) -> str:
    """A followed link's version, as its item keeps it."""
    return hashlib.sha256(str(version).encode()).hexdigest()


# --- 0072: the kept assignments become the mirror ----------------------------------------------

# What a kept row's columns were of the submission (the rest was in `work`).
SUBMISSION_FIELDS_0072 = ("score", "grade", "attempt", "graded_at", "comments", "rubric_scores")


def assignments_closed_0072(entry: Mapping[str, Any]) -> bool:
    """Whether the assignments area is closed to the user (`rules.area_closed`, as of 0071)."""
    read_at, hidden_at = entry.get("read_at"), entry.get("hidden_at")
    return entry.get("result") == "hidden" or (
        bool(hidden_at)
        and (not read_at or datetime.fromisoformat(hidden_at) > datetime.fromisoformat(read_at))
    )


def _iso(value: Any) -> Any:
    return value.isoformat() if hasattr(value, "isoformat") else value


def kept_to_mirror_0072(row: Mapping[str, Any], snapshot: object) -> dict[str, Any]:
    """The mirror columns (`assignment`, `submission`, `quiz`) of a kept assignment: its
    `details`, else what its ref's snapshot has."""
    details = dict(row.get("details") or {})
    snap: dict[str, Any] = dict(snapshot) if isinstance(snapshot, dict) else {}  # pyright: ignore[reportUnknownArgumentType]
    quiz = details.pop("quiz", None)
    assignment_id = row.get("assignment_id")
    feedback = {name: _iso(row.get(name)) for name in SUBMISSION_FIELDS_0072}
    submission = None
    if row.get("work") is not None or any(feedback[n] not in (None, []) for n in feedback):
        submission = {
            **(row.get("work") or {}),
            **feedback,
            "comments": feedback["comments"] or [],
            "rubric_scores": feedback["rubric_scores"] or [],
            "external_id": assignment_id,
            "assignment_id": assignment_id,
        }
    return {
        "assignment": {
            **details,
            "external_id": assignment_id,
            "name": details.get("name") or snap.get("title") or "",
            "due_at": details.get("due_at", snap.get("due_at")),
            "web_url": row.get("web_url"),
            "points": row.get("points") if row.get("points") is not None else snap.get("points"),
            "rubric": row.get("rubric") or [],
        },
        "submission": submission,
        "quiz": quiz,
    }


# --- 0094: assignment refs name the course -----------------------------------------------------

_ASSIGNMENT_REF = re.compile(r"^lms:[^:]+:assignment:(?P<id>.+)$")


def claimed_refs_0094(rows: Iterable[tuple[str, Any, Any, bool, str]]) -> dict[str, str]:
    """The new ref of each row (id, scope, course, followed, old ref) that gets one
    (`lms:<course>:assignment:<id>`): in a scope (the to-do's Program, the assessment's course)
    where two rows would get the same one, the row a record follows gets it, else the newest
    (UUIDv7 ids sort by creation); the others keep their old one."""
    wanted: dict[tuple[Any, str], list[tuple[bool, str]]] = {}
    for id_, scope, course, followed, ref in rows:
        if course and (m := _ASSIGNMENT_REF.match(ref)):
            new = f"lms:{course}:assignment:{m['id']}"
            wanted.setdefault((scope, new), []).append((bool(followed), id_))
    return {max(found)[1]: ref for (_, ref), found in wanted.items()}


# --- 0114: the first day of the week is stored on the account ----------------------------------


def week_start_0114(locale: str | None, account_locale: str | None) -> int:
    """The week start (1 Monday, 7 Sunday) of a preference that followed the language, as 2.16.1
    read it: by the preference's language, else (it followed the browser) by the account's
    (`auth_users.locale`, the language last chosen; empty once "follow the browser" was chosen),
    which feeds and reminders used. Monday for Chinese, else Sunday. An account that chose "follow
    the browser" has neither, so it gets Sunday (the browser's language is not in the database)."""
    language = locale or account_locale
    return 1 if language is not None and language.startswith("zh") else 7


# --- 0115: every Program has its scale and built-in class types, every course its grading row --

# The default preset (uoft_4_0) and the built-in categories and class types, as of 0115.
_BANDS_0115 = (
    (90, 100, 4.0, "A+"),
    (85, 89, 4.0, "A"),
    (80, 84, 3.7, "A-"),
    (77, 79, 3.3, "B+"),
    (73, 76, 3.0, "B"),
    (70, 72, 2.7, "B-"),
    (67, 69, 2.3, "C+"),
    (63, 66, 2.0, "C"),
    (60, 62, 1.7, "C-"),
    (57, 59, 1.3, "D+"),
    (53, 56, 1.0, "D"),
    (50, 52, 0.7, "D-"),
    (0, 49, 0.0, "F"),
)
_CATEGORIES_0115 = (
    ("quiz", "Quiz", "subject-8"),
    ("exam", "Exam", "subject-3"),
    ("assignment", "Assignment", "subject-5"),
    ("project", "Project", "subject-9"),
    ("lab", "Lab", "subject-7"),
    ("presentation", "Presentation", "subject-11"),
    ("participation", "Participation", "subject-12"),
)
_TYPES_0115 = (
    ("LEC", "Lecture", "presentation"),
    ("PRA", "Practical", "flask-conical"),
    ("TUT", "Tutorial", "users"),
    ("OH", "Office hours", "door-open"),
)


def default_scale_0115() -> dict[str, Any]:
    """The columns of the scale a Program without one gets: the default preset (the preset
    picked when the Program was made is not known any more)."""
    return {
        "bands": [
            {"min": lo, "max": hi, "points": points, "letter": letter}
            for lo, hi, points, letter in _BANDS_0115
        ],
        "max_points": 4.0,
        "year_course_attribution": "end_term",
        "default_forecast_model": "auto",
        "default_categories": [
            {"key": key, "name": name, "color": color} for key, name, color in _CATEGORIES_0115
        ],
        "hide_grades": False,
        "round_before_lookup": True,
    }


def course_grading_0115(
    scale: Mapping[str, Any], taken: Collection[object]
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """What a course without its grading row gets from its Program's scale: the row's columns,
    and its categories (`key`, `name`, `color`, `position`, `archived`) from the scale's
    templates, leaving out a template whose key a category the user made since has (`taken`)."""
    result = {
        "basis": "percentage",
        "forecast_model": scale.get("default_forecast_model") or "auto",
    }
    categories = [
        {
            "key": template["key"],
            "name": template["name"],
            "color": template["color"],
            "position": position,
            "archived": False,
        }
        for position, template in enumerate(scale.get("default_categories") or [])
        if isinstance(template, dict) and template.get("key") not in taken
    ]
    return result, categories


def missing_types_0115(
    types: Iterable[tuple[str, str, int]], programs: Iterable[str]
) -> list[dict[str, Any]]:
    """The built-in class types each of `programs` lacks (by code), after its own types
    (`types`: program, code, position of each there is), in order: each `program_id`, `code`,
    `name`, `color`, `icon`, `builtin` and `position`."""
    codes: dict[str, set[str]] = {}
    last: dict[str, int] = {}
    for program_id, code, position in types:
        codes.setdefault(program_id, set()).add(code)
        last[program_id] = max(last.get(program_id, -1), position)
    missing: list[dict[str, Any]] = []
    for program_id in programs:
        for code, name, icon in _TYPES_0115:
            if code in codes.get(program_id, set()):
                continue
            last[program_id] = last.get(program_id, -1) + 1
            missing.append(
                {
                    "program_id": program_id,
                    "code": code,
                    "name": name,
                    "color": None,
                    "icon": icon,
                    "builtin": True,
                    "position": last[program_id],
                }
            )
    return missing
