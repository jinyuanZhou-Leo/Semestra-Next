"""Backups made before a migration that changed what M09 exports, read as that migration changed
the tables (M13's reshape steps, `portability.register_reshape`): the backup versions stayed
(lms 2, settings 2; owner 2026-11-18), so each step is named by its migration and runs only for
backups made before it. A step depends on nothing that may change later: what it needs of the
code of its time (`_synced_name`, the materials settings' defaults) is copied here, as in the
migration.

Since 2.1.0 the materials have a table of their own: a backup up to 2.0 has none (its refs are
assignments), so the materials steps only read backups of unreleased builds in between, and
those of 2.1.0 (0057 on) and 2.2.0 (0061 on).
"""

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from semestra.modules.lms import rules
from semestra.modules.portability.registry import OlderArchive, payload_rows, register_reshape
from semestra.modules.settings.portability import move_rows

Row = dict[str, Any]


def _material_row(ref: Row) -> Row:
    """A material ref (its state in `snapshot`) as a row of `lms_materials`, as migration 0056
    moves it."""
    snap = ref.get("snapshot") or {}
    checked = snap.get("checked")
    return {
        "link_id": ref.get("link_id"),
        "kind": ref.get("external_kind"),
        "external_id": ref.get("external_id"),
        "item_id": ref.get("target_id"),
        "title": snap.get("title"),
        "version": snap.get("version"),
        "name": snap.get("name"),
        "type": snap.get("type"),
        "is_list": bool(snap.get("list")),
        "links": snap.get("links") or [],
        "checked_at": datetime.fromisoformat(checked) if isinstance(checked, str) else None,
        "imported_at": ref.get("imported_at"),
        "deleted_at": ref.get("dismissed_at"),
    }


def _0056(lms: Row, archive: OlderArchive) -> Row:
    """The materials leave the refs for a table of their own; the refs keep the assignments
    (the type folders the sync kept among them went to the files in 0054)."""
    del archive
    refs = payload_rows(lms, "refs")
    moved = [_material_row(r) for r in refs if r.get("external_kind") in ("file", "page", "link")]
    kept = [
        {k: v for k, v in r.items() if k != "external_kind"}
        for r in refs
        if r.get("external_kind", "assignment") == "assignment"
    ]
    return {**lms, "refs": kept, "materials": [*payload_rows(lms, "materials"), *moved]}


def _0057(lms: Row, archive: OlderArchive) -> Row:
    """A material's state, from whether the user deleted it and whether it only lists others
    (one with a state already is from a backup that names an older version than it was made
    by, `upgrade.RELEASE_REVISIONS`)."""
    del archive
    materials = [
        r
        if "state" in r
        else {
            **{k: v for k, v in r.items() if k not in ("deleted_at", "is_list")},
            "state": "list"
            if r.get("is_list")
            else "dismissed"
            if r.get("deleted_at")
            else "synced",
            "state_at": r.get("deleted_at"),
        }
        for r in payload_rows(lms, "materials")
    ]
    return {**lms, "materials": materials}


def _0060(lms: Row, archive: OlderArchive) -> Row:
    """The sync no longer files materials by type: one it had filed was put in its course's type
    folder (the files' `type_folders`), the folder it is offered back from."""
    folders = {
        (f.get("course_id"), f.get("type")): f.get("folder_id")
        for f in payload_rows(archive.payload("files"), "type_folders")
    }
    courses = {k.get("id"): k.get("course_id") for k in payload_rows(lms, "links")}
    materials: list[Row] = []
    for r in payload_rows(lms, "materials"):
        kind = r.get("type")
        r = {k: v for k, v in r.items() if k not in ("type", "sorted_by_model")}
        if r.get("state") == "synced" and kind is not None:
            r["placed_folder_id"] = folders.get((courses.get(r.get("link_id")), kind))
        materials.append(r)
    return {**lms, "materials": materials}


_UNSAFE_NAME = re.compile(r"[\x00-\x1f\x7f]")


def _synced_name(kind: object, title: str) -> str:
    """How the sync named an item until 2.2 (M07's `safe_name` of then for a file or page, its
    `clean_name` for a link)."""
    if kind == "link":
        return _UNSAFE_NAME.sub("", title).strip()
    name = _UNSAFE_NAME.sub("", title.replace("\\", "/").rsplit("/", 1)[-1]).strip()
    return name[:255] or "file"


def _0061(lms: Row, archive: OlderArchive) -> Row:
    """Four states: what is no longer in the files (restored, gone, handed over) is `absent`,
    which backups leave out (it comes in again if the platform shows it), as are pages that
    only list others. A followed material's `name` is the one the sync gave its item (it was the
    item's current name, whoever gave it), so a name the user gave reads as theirs."""
    del archive
    materials = [
        {**r, "name": _synced_name(r.get("kind"), r["title"])}
        if r.get("state") == "synced" and isinstance(r.get("title"), str)
        else r
        for r in payload_rows(lms, "materials")
        if r.get("state") in ("synced", "dismissed")
    ]
    return {**lms, "materials": materials}


def _0063(lms: Row, archive: OlderArchive) -> Row:
    """A file made the user's own in 2.1.0 (its `source_ref` cleared) while its material stayed
    `synced`: the user's now, and the platform's not brought in beside it, as if deleted
    (`dismissed`, listed so it can be restored)."""
    own = {
        i.get("id"): i.get("updated_at")
        for i in payload_rows(archive.payload("files"), "items")
        if i.get("kind") == "file" and i.get("source_ref") is None
    }
    materials = [
        {**r, "state": "dismissed", "state_at": own[r["item_id"]], "item_id": None}
        if r.get("state") == "synced" and r.get("item_id") in own
        else r
        for r in payload_rows(lms, "materials")
    ]
    return {**lms, "materials": materials}


# The providers' names at 0066 (`LmsProvider.display_name`).
_PROVIDER_NAMES = {"canvas": "Canvas"}


def _saved_in_2_0(files: Row | None, lms: Row | None) -> dict[str, tuple[str, Row | None]]:
    """The files 2.0's Canvas tab saved (`lms:<provider>:<connection>:file:<id>`, no material),
    as migration 0066 reads them: each file's id → its provider and the link whose material it
    becomes (oldest first; None: it is the user's own)."""
    links = {(r.get("course_id"), r.get("connection_id")): r for r in payload_rows(lms, "links")}
    taken = {
        (r.get("link_id"), r.get("external_id"))
        for r in payload_rows(lms, "materials")
        if r.get("kind") == "file" and r.get("state") == "synced" and r.get("item_id")
    }
    found: dict[str, tuple[str, Row | None]] = {}
    items = sorted(
        payload_rows(files, "items"), key=lambda r: (str(r.get("created_at")), str(r.get("id")))
    )
    for item in items:
        ref = item.get("source_ref")
        parts = ref.split(":") if isinstance(ref, str) and item.get("kind") == "file" else []
        if not (len(parts) == 5 and parts[0] == "lms" and parts[3] == "file" and all(parts)):
            continue
        link = links.get((item.get("course_id"), parts[2]))
        key = (link.get("id") if link else None, parts[4])
        if link is None or key in taken:
            found[str(item.get("id"))] = (parts[1], None)
            continue
        taken.add(key)
        found[str(item.get("id"))] = (parts[1], link)
    return found


def _0066(lms: Row, archive: OlderArchive) -> Row:
    """A file 2.0's Canvas tab saved is its material's item, as if saved now, on the course
    still linked through the same connection (unless the material has an item already)."""
    files = {str(r.get("id")): r for r in payload_rows(archive.payload("files"), "items")}
    materials = payload_rows(lms, "materials")
    for item_id, (_, link) in _saved_in_2_0(archive.payload("files"), lms).items():
        if link is None:
            continue
        item, link_id = files[item_id], link.get("id")
        external_id = str(item.get("source_ref")).split(":")[-1]
        row: Row = {
            "link_id": link_id,
            "kind": "file",
            "external_id": external_id,
            "state": "synced",
            "state_at": archive.now,
            "item_id": item_id,
            "title": item.get("display_name"),
            "name": item.get("display_name"),
            "version": None,
            "path": None,
            "placed_folder_id": None,
            "links": [],
            "checked_at": None,
            "imported_at": archive.now,
        }
        materials = [
            r
            for r in materials
            if (r.get("link_id"), r.get("kind"), r.get("external_id"))
            != (link_id, "file", external_id)
        ]
        materials.append(row)
    return {**lms, "materials": materials}


# What a kept row's fields were of the submission (the rest was in `work`), as in 0072.
_SUBMISSION_FIELDS = ("score", "grade", "attempt", "graded_at", "comments", "rubric_scores")


def _kept_to_mirror(row: Row, snapshot: object) -> Row:
    """The mirror columns of a kept assignment (`feedback` up to 2.4), as migration 0072 moves
    them: its `details`, else what its ref's snapshot has."""
    details = dict(row.get("details") or {})
    snap: Row = dict(snapshot) if isinstance(snapshot, dict) else {}
    quiz = details.pop("quiz", None)
    assignment_id = row.get("assignment_id")
    feedback = {name: row.get(name) for name in _SUBMISSION_FIELDS}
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


def _0072(lms: Row, archive: OlderArchive) -> Row:
    """The kept assignments become the mirror: one whose object is still imported from the same
    assignment is its mirror row, the others are held for their object. The refs kept for new
    assignments go (new is worked out from the mirror now); the ignored ones stay. The mirror
    holds only what was imported until a sync reads the whole list, so the courses read their
    assignments from the platform till then (no `read_at` of the area, §3.1)."""
    del archive
    refs = payload_rows(lms, "refs")
    imported = {(r.get("target_kind"), r.get("target_id")): r for r in refs if r.get("target_id")}
    assignments = payload_rows(lms, "assignments")
    for row in payload_rows(lms, "feedback"):
        kind, target = (
            ("assessment", row.get("assessment_id"))
            if row.get("assessment_id")
            else ("task", row.get("task_id"))
        )
        ref = imported.get((kind, target))
        tied = ref is not None and ref.get("external_id") == row.get("assignment_id")
        assignments.append(
            {
                "link_id": ref.get("link_id") if tied and ref is not None else None,
                "held_for_kind": None if tied else kind,
                "held_for_id": None if tied else target,
                "course_id": row.get("course_id"),
                "provider": row.get("provider"),
                "external_id": row.get("assignment_id"),
                **_kept_to_mirror(row, ref.get("snapshot") if ref is not None else None),
                "seen_at": row.get("read_at"),
            }
        )
    return {
        **{k: v for k, v in lms.items() if k != "feedback"},
        "links": [
            {
                **li,
                # Read from the platform until a sync fills the mirror, unless the area is
                # closed (the platform would refuse them; as 0072).
                "area_reads": {
                    k: v
                    for k, v in (li.get("area_reads") or {}).items()
                    if k != "assignments" or rules.area_closed(li.get("area_reads"), k)
                },
            }
            for li in payload_rows(lms, "links")
        ],
        "refs": [r for r in refs if r.get("target_id") or r.get("dismissed_at")],
        "assignments": assignments,
    }


def _files_0066(files: Row, archive: OlderArchive) -> Row:
    """The files 2.0's Canvas tab saved: followed as their material's item (`_0066`), else the
    user's own (their copy's hash back from `source_version`, where 0062 put it)."""
    saved = _saved_in_2_0(files, archive.payload("lms"))
    items: list[Row] = []
    for item in payload_rows(files, "items"):
        got = saved.get(str(item.get("id")))
        if got is not None:
            provider, link = got
            if link is not None:
                external_id = str(item.get("source_ref")).split(":")[-1]
                item = {
                    **item,
                    "source_ref": f"lms:file:{external_id}",
                    "source_name": _PROVIDER_NAMES.get(provider),
                    "keep_copy": True,
                }
            else:
                item = {
                    **item,
                    **dict.fromkeys(_SOURCE_SIDE),
                    "sha256": item.get("sha256") or item.get("source_version"),
                }
        items.append(item)
    return {**files, "items": items}


def follow_once_0070(items: Sequence[Row], materials: Sequence[Row]) -> tuple[list[Row], list[Row]]:
    """Items and materials as migration 0070 leaves them (M09 §4.6), from what they were before
    it: which source keeps an item is only its `source_kind` (`lms` where `source_ref` named the
    LMS, none for uploads, files Sem saved and files handed over; `source_ref` and `source_name`
    are gone); a followed link's version is its item's; only materials with no followed item
    keep a version; and each followed item is exactly one `synced` material's. What broke that
    is mended as the migration does: of materials sharing an item the latest stays; one whose
    item is gone is the user's delete (`dismissed`); one whose item was handed over is
    `absent`; a followed item no material names is handed over (a link, a stored file) or goes (a
    file read online: nothing is left to open)."""
    by_id = {str(i.get("id")): i for i in items}

    def followed(item: Row | None) -> bool:
        return item is not None and str(item.get("source_ref") or "").startswith("lms:")

    synced = sorted(
        (m for m in materials if m.get("state") == "synced"),
        key=lambda m: str(m.get("state_at") or ""),
        reverse=True,
    )
    owner: dict[str, int] = {}  # item id -> the material following it (rows have no id)
    fixed: dict[int, Row] = {}
    for m in synced:
        item_id = str(m.get("item_id") or "")
        item = by_id.get(item_id)
        if item_id in owner:
            fixed[id(m)] = _forgotten(m, item_id=None)
        elif item is None:
            fixed[id(m)] = {**m, "state": "dismissed", "item_id": None, "version": None}
        elif not followed(item):
            fixed[id(m)] = _forgotten(m, item_id=item_id)
        else:
            owner[item_id] = id(m)
            if m.get("kind") == "link" and m.get("version"):
                version = hashlib.sha256(str(m.get("version")).encode()).hexdigest()
                by_id[item_id] = {**item, "source_version": version}
            fixed[id(m)] = {**m, "version": None}
    out_materials = [fixed.get(id(m), m) for m in materials]
    out_items: list[Row] = []
    for item in items:
        item_id = str(item.get("id"))
        item = by_id[item_id]
        kept = followed(item) and item_id in owner
        if (
            followed(item)
            and not kept
            and item.get("kind") == "file"
            and not item.get("storage_key")
        ):
            continue  # followed by nothing, and nothing kept of it to open
        item = {k: v for k, v in item.items() if k not in ("source_ref", "source_name")}
        if kept:
            item["source_kind"] = "lms"
        else:
            if followed(by_id[item_id]) and item.get("kind") == "link":  # the user's link now
                item = {**item, "source_version": None}
            elif followed(by_id[item_id]):  # handed over now
                item = {**item, **dict.fromkeys(_SOURCE_SIDE), "url": None}
                item = {k: v for k, v in item.items() if k not in ("source_ref", "source_name")}
            elif item.get("source_kind") == "lms" and item.get("kind") == "file":
                item["url"] = None  # handed over before 0070: the platform's address stayed
            item["source_kind"] = None
        out_items.append(item)
    return out_items, out_materials


def _forgotten(m: Row, *, item_id: str | None) -> Row:
    """`absent`, nothing applied (`materials.enter`)."""
    return {
        **m,
        "state": "absent",
        "item_id": item_id,
        "quiet": False,
        "version": None,
        "name": None,
        "placed_folder_id": None,
        "links": [],
    }


def _0070(lms: Row, archive: OlderArchive) -> Row:
    _, materials = follow_once_0070(
        payload_rows(archive.payload("files"), "items"), payload_rows(lms, "materials")
    )
    return {**lms, "materials": materials}


def _files_0070(files: Row, archive: OlderArchive) -> Row:
    items, _ = follow_once_0070(
        payload_rows(files, "items"), payload_rows(archive.payload("lms"), "materials")
    )
    return {**files, "items": items}


# What a file the user owns has none of.
_SOURCE_SIDE = (
    "source_ref", "source_name", "keep_copy", "source_version", "source_mime", "source_size",
    "copy_version", "copy_modified_at", "copy_error_code",
)  # fmt: skip


# The materials settings and their defaults when they left the Program (2.2.0).
_MATERIAL_DEFAULTS: dict[str, Any] = {"sync": True, "store": "online"}


def materials_from_programs(
    programs: Mapping[str, Mapping[str, Any]],
    courses: Mapping[str, Sequence[str]],
    own: Mapping[str, Mapping[str, Any]],
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """The materials settings set per Program (`programs`: each Program → its values, `{}` when
    it set none) as account and course values: what every Program had alike goes to the account;
    what they had apart goes to their courses (`courses`: Program → its courses) that do not set
    it themselves (`own`). Returns the account's values and each course's values to add."""
    keys = {k for values in programs.values() for k in values if k in _MATERIAL_DEFAULTS}
    account: dict[str, Any] = {}
    per_course: dict[str, dict[str, Any]] = {}
    for key in sorted(keys):
        seen = {p: values.get(key, _MATERIAL_DEFAULTS[key]) for p, values in programs.items()}
        if len({json.dumps(v) for v in seen.values()}) == 1:
            value = next(iter(seen.values()))
            if value != _MATERIAL_DEFAULTS[key]:
                account[key] = value
            continue
        for program_id, value in seen.items():
            if value == _MATERIAL_DEFAULTS[key]:
                continue
            for course_id in courses.get(program_id, ()):
                if key not in own.get(course_id, {}):
                    per_course.setdefault(course_id, {})[key] = value
    return account, per_course


def _settings_0060(settings: Row, archive: OlderArchive) -> Row:
    """The materials settings leave the Program for the account and the course: what every
    Program had alike as the account's (its courses' when the account's settings are not
    imported), the rest on courses."""
    academics = archive.payload("academics")

    def read(rows: list[Row]) -> list[Row]:
        programs_rows = [r for r in rows if r.get("scope_type") == "program"]
        if not programs_rows:
            return rows
        set_ = {str(r.get("scope_id")): dict(r.get("data") or {}) for r in programs_rows}
        programs = {
            str(p.get("id")): set_.get(str(p.get("id")), {})
            for p in payload_rows(academics, "programs")
        }
        courses: dict[str, list[str]] = {}
        for c in payload_rows(academics, "courses"):
            courses.setdefault(str(c.get("program_id")), []).append(str(c.get("id")))
        kept = [r for r in rows if r.get("scope_type") != "program"]
        own = {
            str(r.get("scope_id")): dict(r.get("data") or {})
            for r in kept
            if r.get("scope_type") == "course"
        }
        found, per_course = materials_from_programs(programs, courses, own)
        if found and not archive.preferences:
            for program_courses in courses.values():
                for course_id in program_courses:
                    missing = {k: v for k, v in found.items() if k not in own.get(course_id, {})}
                    if missing:
                        per_course[course_id] = {**missing, **per_course.get(course_id, {})}
            found = {}
        template = programs_rows[0]
        out = [
            {**r, "data": {**per_course.pop(str(r.get("scope_id")), {}), **(r.get("data") or {})}}
            if r.get("scope_type") == "course"
            else r
            for r in kept
        ]
        made = [("course", course_id, values) for course_id, values in per_course.items()]
        if found:
            made.append(("account", "", found))
        for scope_type, scope_id, values in made:
            out.append(
                {
                    **{k: v for k, v in template.items() if k != "id"},
                    "id": f"{template.get('id')}:{scope_type}:{scope_id}",
                    "scope_type": scope_type,
                    "scope_id": scope_id,
                    "data": values,
                }
            )
        return out

    return move_rows(settings, "lms.materials", read)


def _settings_0064(settings: Row, archive: OlderArchive) -> Row:
    """How platform HTML is shown was the Canvas tab's account setting (`plugin.canvas-tab`) in
    2.0; it is `lms.display` (the backup's own `lms` rows win)."""
    del archive
    return move_rows(
        settings,
        "plugin.canvas-tab",
        lambda rows: [
            {**r, "namespace": "lms", "data": {"display": display}}
            for r in rows
            if r.get("scope_type") == "account"
            and (display := (r.get("data") or {}).get("display")) is not None
        ],
    )


# --- 0094: Programs never share a to-do made from a source ---------------------------------

_ASSIGNMENT_REF = re.compile(r"^lms:[^:]+:assignment:(?P<id>.+)$")


def _assessment_courses_0094(archive: OlderArchive) -> dict[Any, Any]:
    return {
        a.get("id"): a.get("course_id")
        for a in payload_rows(archive.payload("grading"), "assessments")
    }


def _course_programs_0094(archive: OlderArchive) -> dict[Any, Any]:
    return {
        c.get("id"): c.get("program_id")
        for c in payload_rows(archive.payload("academics"), "courses")
    }


def _program_of_0094(task: Row, archive: OlderArchive) -> Any:
    """The Program a to-do is in after the migration: its assessment's, when it has one."""
    course = _assessment_courses_0094(archive).get(task.get("assessment_id"))
    return _course_programs_0094(archive).get(course) or task.get("program_id")


def _other_program_0094(lms: Mapping[str, Any] | None, archive: OlderArchive) -> set[Any]:
    """The records (by course link and assignment) that point at a to-do of another Program than
    their course's."""
    programs = {
        t.get("id"): _program_of_0094(t, archive)
        for t in payload_rows(archive.payload("tasks"), "items")
    }
    links = {k.get("id"): k.get("program_id") for k in payload_rows(lms, "links")}
    return {
        _record(r)
        for r in payload_rows(lms, "refs")
        if r.get("target_kind") == "task"
        and r.get("target_id") in programs
        and programs[r.get("target_id")] != links.get(r.get("link_id"))
    }


def _record(ref: Row) -> tuple[Any, Any]:
    return (ref.get("link_id"), ref.get("external_id"))


def _course_refs(
    rows: list[Row], scope: str, course_of: Mapping[Any, Any], followed: set[Any]
) -> list[Row]:
    """Assignment refs name the course (`course_of` by id): where two rows of a `scope` (a to-do's
    Program, an assessment's course) would get the same one, the row a record follows gets it,
    else the newest (UUIDv7 ids sort by creation); the others keep their old one (as 0094)."""
    wanted: dict[tuple[Any, str], list[tuple[bool, str]]] = {}
    for row in rows:
        ref, course = row.get("source_ref"), course_of.get(row.get("id"))
        if row.get("source_kind") != "lms" or not isinstance(ref, str) or not course:
            continue
        if (m := _ASSIGNMENT_REF.match(ref)) is not None:
            new = f"lms:{course}:assignment:{m.group('id')}"
            wanted.setdefault((row.get(scope), new), []).append(
                (row.get("id") in followed, str(row.get("id")))
            )
    claimed = {max(found)[1]: ref for (_, ref), found in wanted.items()}
    return [
        {**row, "source_ref": claimed[str(row.get("id"))]} if str(row.get("id")) in claimed else row
        for row in rows
    ]


def _0094(lms: Row, archive: OlderArchive) -> Row:
    """A record that points at a to-do of another Program goes: the assignment is new again in
    its course (migration 0094; the sync's changes are not in backups)."""
    other = _other_program_0094(lms, archive)
    return {**lms, "refs": [r for r in payload_rows(lms, "refs") if _record(r) not in other]}


def _term_0094(course_id: Any, due: Any, academics: Row | None) -> Any:
    """The course term that holds the due date, else the course's earliest (as the migration)."""
    terms = {t.get("id"): t for t in payload_rows(academics, "terms")}
    own = sorted(
        (terms[ct.get("term_id")] for ct in payload_rows(academics, "course_terms")
         if ct.get("course_id") == course_id and ct.get("term_id") in terms),
        key=lambda t: (str(t.get("start_date")), str(t.get("id"))),
    )  # fmt: skip
    holding = [t for t in own if due and str(t.get("start_date")) <= due <= str(t.get("end_date"))]
    return (holding or own or [{}])[0].get("id")


def _tasks_0094(tasks: Row, archive: OlderArchive) -> Row:
    """A to-do taken over by an assessment of another Program goes to that Program (out of its
    list, in the course term that holds its due date); a to-do's ref names the course of the
    record that points at it from its own Program, else its own course."""
    lms = archive.payload("lms")
    courses = {k.get("id"): k.get("course_id") for k in payload_rows(lms, "links")}
    other = _other_program_0094(lms, archive)
    course_of = {
        r.get("target_id"): courses.get(r.get("link_id"))
        for r in payload_rows(lms, "refs")
        if r.get("target_kind") == "task" and _record(r) not in other
    }
    assessment_course = _assessment_courses_0094(archive)
    items: list[Row] = []
    for i in payload_rows(tasks, "items"):
        program = _program_of_0094(i, archive)
        if program != i.get("program_id"):
            course = assessment_course.get(i.get("assessment_id"))
            term = _term_0094(course, i.get("due_date"), archive.payload("academics"))
            i = {**i, "program_id": program, "course_id": course, "list_id": None, "term_id": term}
        items.append(i)
    ref_course = {i.get("id"): course_of.get(i.get("id")) or i.get("course_id") for i in items}
    return {**tasks, "items": _course_refs(items, "program_id", ref_course, set(course_of))}


def _grading_0094(grading: Row, archive: OlderArchive) -> Row:
    """An assessment's ref names its course."""
    assessments = payload_rows(grading, "assessments")
    followed = {
        r.get("target_id")
        for r in payload_rows(archive.payload("lms"), "refs")
        if r.get("target_kind") == "assessment"
    }
    own = {a.get("id"): a.get("course_id") for a in assessments}
    return {**grading, "assessments": _course_refs(assessments, "course_id", own, followed)}


def _0095(lms: Row, archive: OlderArchive) -> Row:
    """An assessment's due date is a date and time in the Program's zone now, like a to-do's, so
    its import record notes the zone the platform's due was read in, as a to-do's does: the
    Program's at the time (as 0095)."""
    academics = archive.payload("academics") or {}
    zones = {p.get("id"): p.get("timezone") for p in payload_rows(academics, "programs")}
    link_zone = {li.get("id"): zones.get(li.get("program_id")) for li in payload_rows(lms, "links")}
    refs: list[Row] = []
    for r in payload_rows(lms, "refs"):
        snap = r.get("snapshot")
        zone = link_zone.get(r.get("link_id"))
        if (
            r.get("target_kind") == "assessment"
            and isinstance(snap, dict)
            and snap.get("due_at")  # pyright: ignore[reportUnknownMemberType]
            and "zone" not in snap
            and isinstance(zone, str)
        ):
            r = {**r, "snapshot": {**snap, "zone": zone}}  # pyright: ignore[reportUnknownVariableType]
        refs.append(r)
    return {**lms, "refs": refs}


register_reshape("0056", "lms", _0056)
register_reshape("0057", "lms", _0057)
register_reshape("0060", "lms", _0060)
register_reshape("0061", "lms", _0061)
register_reshape("0063", "lms", _0063)
register_reshape("0066", "lms", _0066)
register_reshape("0066", "files", _files_0066)
register_reshape("0070", "lms", _0070)
register_reshape("0070", "files", _files_0070)
register_reshape("0072", "lms", _0072)
register_reshape("0060", "settings", _settings_0060)
register_reshape("0064", "settings", _settings_0064)
register_reshape("0094", "lms", _0094)
register_reshape("0094", "tasks", _tasks_0094)
register_reshape("0094", "grading", _grading_0094)
register_reshape("0095", "lms", _0095)
