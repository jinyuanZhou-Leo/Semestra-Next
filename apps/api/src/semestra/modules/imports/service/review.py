"""Reviewing an import: editing, deciding and discarding items (M08 §4)."""

import contextlib
from collections.abc import Sequence
from typing import Any

from sqlalchemy import select

from semestra.core.capability import Conflict, withheld_fields
from semestra.core.context import SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.pagination import cursor_offset
from semestra.modules.academics import service as academics
from semestra.modules.imports import deps
from semestra.modules.imports.models import ImportsItem, ImportsSession
from semestra.modules.imports.schemas import (
    STRICT_MODELS,
    BulkDecideInput,
    ImportSession,
    ImportSessionDetail,
    ImportSessionPage,
    ItemUpdateInput,
    NewItem,
)
from semestra.modules.imports.service.context import revalidate, target_of
from semestra.modules.imports.service.create import (
    check_course_refs,
    check_new_items,
    require_open,
    validated_data,
)
from semestra.modules.imports.service.rows import (
    detail,
    for_agent,
    get_session_row,
    session_items,
    session_out,
)
from semestra.modules.imports.service.uploads import delete_uploads, session_uploads
from semestra.modules.imports.states import can_move, move


def update_item(ctx: SyncCtx, inp: ItemUpdateInput) -> ImportSessionDetail:
    row = get_session_row(ctx, inp.session_id)
    items = session_items(ctx, row.id)
    item = next((i for i in items if i.id == inp.item_id), None)
    if item is None:
        raise not_found()
    before = {i.id: (i.decision, list(i.issues or [])) for i in items}
    # After a commit only the items that failed can still be fixed and retried.
    failed = bool(item.result and item.result.get("error_code"))
    if not (row.status == "committed" and failed):
        require_open(row)
    if inp.type is not None and inp.type != item.type:
        item.type, item.data = inp.type, _switched(item, inp.type)
        item.confidence = {}
    if inp.data is not None:
        # Nulls are dropped before validation below, so a misspelt field set to null is caught here.
        model = STRICT_MODELS[item.type]
        fields = model.model_fields.keys() - (
            withheld_fields(model, "agent") if for_agent(ctx) else set()
        )
        unknown = [name for name in inp.data if name not in fields]
        if unknown:
            errors = [{"loc": ["data", name], "code": "extra_forbidden"} for name in unknown]
            raise AppError("common.validation", 422, errors=errors)
        merged = {**item.data, **inp.data}
        if item.type.endswith("_patch") and "changes" in inp.data:
            merged["changes"] = _merged_changes(item.data.get("changes", {}), inp.data["changes"])
        if "before" in item.data:
            merged["before"] = item.data["before"]  # what it was read against stays as read
        for name in ("course_ref", "category_ref"):
            ref = merged.get(name)
            if (
                isinstance(ref, str)
                and ref.startswith("item:")
                and ref.removeprefix("item:") not in {i.id for i in items}
            ):
                raise AppError("import.course_ref_missing", 422, ref=ref)
        if inp.data.get("course_ref") is not None:
            # Only a ref the edit sets is checked: one left stale by a deleted course shows as an
            # item problem (`import.course_ref_missing`), so the item stays editable.
            check_course_refs(ctx, row, [{"course_ref": merged["course_ref"]}])
        # Fields set to null are dropped (the drafts store only what is known).
        item.data = validated_data(
            item.type, {k: v for k, v in merged.items() if v is not None}, strict=True
        )
        # Edited by hand: the model's certainty no longer applies to those fields.
        item.confidence = {k: v for k, v in item.confidence.items() if k not in inp.data}
        if item.result and item.result.get("error_code"):
            item.result = None  # a fixed failure can be retried
    if inp.confirmed:
        item.confidence = {k: v for k, v in item.confidence.items() if k not in inp.confirmed}
    if inp.decision is not None:
        for each in _with_contents(items, [item]) if inp.decision == "reject" else [item]:
            if each is item or not _written(each):
                each.decision = inp.decision
    revalidate(ctx, row, items)
    # The edited item and those whose decision or issues changed with it (a rejected course
    # takes its items along; a weight fixes its course's total): a review list merges these.
    touched = {item.id} | {
        i.id for i in items if before[i.id] != (i.decision, list(i.issues or []))
    }
    return detail(ctx, row, item_ids=touched if inp.only_touched or for_agent(ctx) else None)


def _with_contents(items: list[ImportsItem], chosen: list[ImportsItem]) -> list[ImportsItem]:
    """The chosen items and what belongs to the courses among them (their meetings,
    assessments, ...): rejecting a course leaves those out too, whichever tool rejected it.
    Accepting does not cascade: a course's items rejected one by one stay rejected."""
    courses = {f"item:{i.id}" for i in chosen if i.type == "course"}
    picked = {i.id for i in chosen}
    return chosen + [i for i in items if i.id not in picked and i.data.get("course_ref") in courses]


def _written(item: ImportsItem) -> bool:
    return bool(item.result and not item.result.get("error_code"))


def _merged_changes(
    stored: dict[str, dict[str, Any]], edits: dict[str, Any]
) -> dict[str, dict[str, Any]]:
    """A change's fields as edited, its old value as it was read: the commit writes it only over
    that value (M08 §6.2), so a change can only be made to a field the item already changes."""
    unknown = [name for name in edits if name not in stored]
    if unknown:
        errors = [{"loc": ["data", "changes", n], "code": "invalid"} for n in unknown]
        raise AppError("common.validation", 422, errors=errors)
    merged = dict(stored)
    for name, edit in edits.items():
        merged[name] = {**stored[name], **(edit or {}), "old": stored[name].get("old")}
    return merged


def _switched(item: ImportsItem, to: str) -> dict[str, Any]:
    """The same draft as the other kind: an assessment of a course ↔ a task (M09 lets the user
    pick for each LMS assignment). Fields the other kind lacks are held, so switching back
    restores them."""
    if item.type not in ("assessment", "task"):
        raise AppError("common.validation", 422, errors=[{"loc": ["type"], "code": "invalid"}])
    data = item.data
    common = {k: data[k] for k in ("course_ref", "title", "due_date", "due_time", "due_text",
                                    "source_ref") if data.get(k) is not None}  # fmt: skip
    restored = data.get("held") or {}
    if to == "task":
        if data.get("note"):
            common["notes"] = data["note"]
        held = {
            k: data[k]
            for k in ("category_ref", "weight", "points_earned", "points_possible")
            if data.get(k) is not None
        }
        return validated_data("task", {**restored, **common, "held": held or None})
    if not str(common.get("course_ref", "")).startswith(("course:", "item:")):
        raise AppError("import.course_ref_missing", 422)
    if data.get("notes"):
        common["note"] = str(data["notes"])[:2000]
    held = {"priority": data["priority"]} if data.get("priority", "none") != "none" else {}
    return validated_data("assessment", {**restored, **common, "held": held or None})


def _decided(items: list[ImportsItem], inp: BulkDecideInput) -> list[ImportsItem]:
    """The items `bulk_decide` changes: those matching every filter (a rejected course takes
    its contents along), not written yet and not already decided that way."""
    chosen = [
        item
        for item in items
        if (inp.types is None or item.type in inp.types)
        and (inp.item_ids is None or item.id in inp.item_ids)
        and (inp.issue_codes is None or any(i["code"] in inp.issue_codes for i in item.issues))
    ]
    if inp.decision == "reject":
        chosen = _with_contents(items, chosen)
    return [i for i in chosen if not _written(i) and i.decision != inp.decision]


def _label(data: dict[str, Any]) -> str | None:
    found = data.get("code") or data.get("title") or data.get("name") or data.get("section_code")
    return str(found) if found else None


def _by_type(drafts: Sequence[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
    """How many items of each type (`import_<type>`), the courses by name."""
    changes: list[dict[str, Any]] = []
    courses = [n for t, data in drafts if t == "course" and (n := _label(data))]
    if courses:
        changes.append({"field": "import_course", "after": courses[:10], "count": len(courses)})
    counts: dict[str, int] = {}
    for t, _ in drafts:
        if t != "course":
            counts[t] = counts.get(t, 0) + 1
    return changes + [{"field": f"import_{t}", "after": n} for t, n in counts.items()]


def preview_bulk_decide(ctx: SyncCtx, inp: BulkDecideInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): how many items of each type it keeps or
    leaves out (the same selection as `bulk_decide`)."""
    row = get_session_row(ctx, inp.session_id)
    items = _decided(session_items(ctx, row.id), inp)
    changes = [
        {"field": "decision", "after": inp.decision},
        *_by_type([(i.type, i.data) for i in items]),
    ]
    if not items:
        changes.append({"field": "import_items", "after": 0})
    return {"target": _files(row), "changes": changes}


def preview_update_item(ctx: SyncCtx, inp: ItemUpdateInput) -> dict[str, Any]:
    """The item's fields before → after (null clears one), its type and its decision."""
    row = get_session_row(ctx, inp.session_id)
    items = session_items(ctx, row.id)
    item = next((i for i in items if i.id == inp.item_id), None)
    if item is None:
        raise not_found()
    changes: list[dict[str, Any]] = []
    if inp.type is not None and inp.type != item.type:
        changes.append({"field": "type", "before": item.type, "after": inp.type})
    for key, value in (inp.data or {}).items():
        if key in ("source_ref", "held"):
            continue
        before = item.data.get(key)
        if key.endswith("_ref"):
            key = key.removesuffix("_ref")
            before, value = _ref_name(ctx, items, before), _ref_name(ctx, items, value)
        if before != value:
            changes.append({"field": key, "before": before, "after": value})
    if inp.decision is not None and inp.decision != item.decision:
        changes.append({"field": "decision", "before": item.decision, "after": inp.decision})
    return {
        "target": " · ".join(p for p in (_label(item.data), _files(row)) if p),
        "changes": changes,
    }


def preview_add_items(ctx: SyncCtx, session_id: str, new: Sequence[NewItem]) -> dict[str, Any]:
    """Counts per type of what is added, new courses by name."""
    row = get_session_row(ctx, session_id)
    check_new_items(ctx, row, new, {i.id for i in session_items(ctx, row.id)})
    return {"target": _files(row), "changes": _by_type([(n.type, n.data) for n in new])}


def _files(row: ImportsSession) -> str | None:
    return ", ".join(str(r["filename"]) for r in row.source_refs if r.get("filename")) or None


def _ref_name(ctx: SyncCtx, items: Sequence[ImportsItem], ref: Any) -> str | None:
    """A `course_ref`/`category_ref` by name: an item of the session, a course or a term."""
    if not isinstance(ref, str):
        return None
    kind, _, id_ = ref.partition(":")
    with contextlib.suppress(AppError):
        if kind == "item":
            found = next((i for i in items if i.id == id_), None)
            return _label(found.data) if found is not None else None
        if kind == "course":
            course = academics.get_course_row(ctx, id_)
            return course.code or course.title
        if kind == "term":
            return academics.get_term_row(ctx, id_).name
    return None


def bulk_decide(ctx: SyncCtx, inp: BulkDecideInput) -> tuple[int, ImportSessionDetail]:
    row = get_session_row(ctx, inp.session_id)
    require_open(row)
    items = session_items(ctx, row.id)
    changed = 0
    for item in _decided(items, inp):
        item.decision = inp.decision
        changed += 1
    revalidate(ctx, row, items)
    return changed, detail(ctx, row, item_ids=set() if for_agent(ctx) else None)


# Imports the user can still go back to: reading, read and waiting for review, or failed and not
# seen yet (the user discards a failure once they have seen why).
UNFINISHED = ("extracting", "waiting_files", "ready", "failed")


def list_sessions(
    ctx: SyncCtx, program_id: str, cursor: str | None, limit: int, *, unfinished: bool = False
) -> ImportSessionPage:
    academics.get_program_row(ctx, program_id)
    query = select(ImportsSession).where(
        ImportsSession.user_id == ctx.user_id, ImportsSession.program_id == program_id
    )
    if unfinished:
        query = query.where(ImportsSession.status.in_(UNFINISHED))
    rows = (
        ctx.db.scalars(query.order_by(ImportsSession.created_at.desc(), ImportsSession.id.desc()))
    ).all()
    offset = cursor_offset(cursor)
    page = rows[offset : offset + limit]
    more = offset + limit < len(rows)
    return ImportSessionPage(
        items=[session_out(r) for r in page], next_cursor=str(offset + limit) if more else None
    )


def preview_discard(ctx: SyncCtx, session_id: str) -> dict[str, Any]:
    """What goes with an import: the items read from it and the files uploaded for it."""
    row = get_session_row(ctx, session_id)
    files = sorted((u.filename for u in session_uploads(ctx, row.id)), key=str.lower)
    changes: list[dict[str, Any]] = []
    if items := len(session_items(ctx, row.id)):
        changes.append({"field": "import_items", "after": items})
    if files:
        changes.append({"field": "files", "before": files[:10], "after": None, "count": len(files)})
    return {"changes": changes}


def discard(ctx: SyncCtx, session_id: str) -> ImportSession:
    row = get_session_row(ctx, session_id)
    if row.status == "discarded":
        return session_out(row)
    if not can_move(row.status, "discarded"):
        raise AppError("import.session_closed", 409, state=row.status)
    # Discarded before the job is cancelled, so the job's end leaves the session as it is.
    move(ctx, row, "discarded")
    delete_uploads(ctx, session_uploads(ctx, row.id))
    if row.job_id is not None and deps.has_capability("core.job.cancel"):
        with contextlib.suppress(AppError):
            deps.call(ctx, "core.job.cancel", {"job_id": row.job_id})
    row.text = None
    row.updated_at = ctx.now
    ctx.db.flush()
    return session_out(row)


def commit_preview(ctx: SyncCtx, session_id: str) -> dict[str, Any]:
    row = get_session_row(ctx, session_id)
    items = session_items(ctx, row.id)
    waiting = [
        i
        for i in items
        if i.decision == "accept" and not (i.result and not i.result.get("error_code"))
    ]
    changes = _by_type([(i.type, i.data) for i in waiting])
    rejected = sum(1 for i in items if i.decision == "reject")
    if rejected:
        changes.append({"field": "import_rejected", "after": rejected})
    pending = sum(1 for i in items if i.decision == "pending")
    if pending:
        changes.append({"field": "import_pending", "after": pending})
    issues = sum(len(i.issues) for i in waiting)
    if issues:
        changes.append({"field": "import_issues", "after": issues})
    target = target_of(row)
    into: str | None = None
    with contextlib.suppress(AppError):
        if target.course_id is not None:
            course = academics.get_course_row(ctx, target.course_id)
            into = course.code or course.title
        elif target.term_id is not None:
            into = academics.get_term_row(ctx, target.term_id).name
    target_text = " → ".join(p for p in (_files(row), into) if p)
    return {"target": target_text, "changes": changes}


# --- conflicts an MCP client lets the user settle before the commit (M12 §5 "forms") -------

_DUPLICATES = ("import.duplicate_course", "import.duplicate_assessment")


def commit_conflicts(
    ctx: SyncCtx, session_id: str, item_ids: Sequence[str] | None
) -> list[Conflict]:
    """Where the commit would meet what the user has: each field of an accepted change to an
    existing course (keep it or take the import's value), and each item that is already there
    (leave it out or add it anyway). Written items and undecided ones are left out."""
    row = get_session_row(ctx, session_id)
    out: list[Conflict] = []
    for item in session_items(ctx, row.id):
        if _written(item) or item.decision == "pending":
            continue
        if item_ids is not None and item.id not in item_ids:
            continue
        if item.type.endswith("_patch"):
            if item.decision != "accept":
                continue
            subject = item.data.get("label")
            if item.type == "course_patch":
                try:
                    course = academics.get_course_row(ctx, item.data["course_id"])
                except AppError:
                    continue
                subject = course.code or course.title
            for name, change in item.data.get("changes", {}).items():
                out.append(
                    Conflict(
                        key=f"{item.id}:{name}",
                        subject=str(subject or ""),
                        kind="overwrite",
                        field=name,
                        before=change.get("old"),
                        after=change.get("new"),
                        keep=not change.get("apply", True),
                    )
                )
        elif any(issue["code"] in _DUPLICATES for issue in item.issues):
            subject = item.data.get("code") or item.data.get("title") or ""
            out.append(
                Conflict(
                    key=item.id,
                    subject=str(subject),
                    kind="duplicate",
                    keep=item.decision == "reject",
                )
            )
    return out


def resolve_commit_conflicts(ctx: SyncCtx, session_id: str, keep: dict[str, bool]) -> None:
    """Records the user's choices (conflict key → keep what is there) as review edits."""
    changes: dict[str, dict[str, bool]] = {}
    for key, kept in keep.items():
        item_id, _, field = key.partition(":")
        if field:
            changes.setdefault(item_id, {})[field] = not kept
        else:
            decision = "reject" if kept else "accept"
            update_item(
                ctx, ItemUpdateInput(session_id=session_id, item_id=item_id, decision=decision)
            )
    by_id = {i.id: i for i in session_items(ctx, session_id)}
    for item_id, applied in changes.items():
        item = by_id.get(item_id)
        if item is None:
            continue
        current = item.data.get("changes", {})
        data = {
            "changes": {
                name: {**current[name], "apply": apply}
                for name, apply in applied.items()
                if name in current
            }
        }
        update_item(ctx, ItemUpdateInput(session_id=session_id, item_id=item_id, data=data))
