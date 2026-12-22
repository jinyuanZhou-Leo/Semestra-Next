"""The user's answers to what the sync of assignments asks (M09 §4.4): a field by field choice
(`answer`), keeping or deleting an assignment gone from the platform (`resolve`), putting a change
back (`revert`), ignoring a new assignment (`dismiss`).
"""

from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.core.errors import not_found
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.imports import deps
from semestra.modules.lms import assignment_refs
from semestra.modules.lms.assignment_fields import (
    FIELDS,
    differences,
    local_values,
    log_change,
    write,
)
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.imports import advance
from semestra.modules.lms.models import (
    LmsAssignment,
    LmsCourseLink,
    LmsImportedRef,
    LmsSyncChange,
)
from semestra.modules.lms.rules import (
    same,
)
from semestra.modules.lms.sync.stage import ASSIGNMENTS_UPDATED, UPDATED, hold


def _ref(ctx: SyncCtx, ref_id: str) -> tuple[LmsImportedRef, LmsCourseLink]:
    """The item an answer is about, read again once the write lock is held (`hold`), so a sync
    of the course committing meanwhile is seen rather than written over."""
    ref = ctx.get_owned(LmsImportedRef, ref_id)
    if ref is None:
        raise not_found("lms_item", ref_id)
    link = ctx.db.get(LmsCourseLink, ref.link_id)
    assert link is not None
    hold(ctx, link)
    ref = ctx.db.get(LmsImportedRef, ref_id)  # as of the lock: None if deleted meanwhile
    if ref is None:
        raise not_found("lms_item", ref_id)
    return ref, link


def _changed(ctx: SyncCtx, link: LmsCourseLink) -> None:
    events.publish(ctx, UPDATED, {"program_id": link.program_id})
    events.publish(ctx, "lms.course.imports_recorded", {"course_id": link.course_id})


def resolve(ctx: SyncCtx, ref_id: str, choice: str) -> str:
    """Settles an imported item gone from the platform: `delete` deletes its object, `keep`
    keeps it as made by hand."""
    ref, link = _ref(ctx, ref_id)
    if ref.target_id is None or ref.removed_at is None or choice not in ("delete", "keep"):
        raise lms_error("lms.sync_nothing_to_resolve")
    kind, target_id, ext = ref.target_kind, ref.target_id, ref.external_id
    if choice == "delete":
        name = "grading.assessment.delete" if kind == "assessment" else "tasks.item.delete"
        assignment_refs.enter(ctx, ref, "delete", link=link, external_id=ext)
        deps.call(ctx, name, {f"{kind}_id": target_id})
    else:
        # The object stays as made by hand; the assignment's content stays with it (§3.2).
        assignment_refs.enter(ctx, ref, "keep", link=link, external_id=ext, hold=True)
        if kind == "assessment":
            grading.set_source(ctx, target_id, None)
    # The assignment is gone from the platform: its mirror row waited for this answer.
    row = ctx.db.scalar(
        select(LmsAssignment).where(
            LmsAssignment.link_id == link.id, LmsAssignment.external_id == ext
        )
    )
    if row is not None:
        ctx.db.delete(row)
    ctx.db.flush()
    events.publish(
        ctx, ASSIGNMENTS_UPDATED, {"course_id": link.course_id, "program_id": link.program_id}
    )
    _changed(ctx, link)
    return link.program_id


def answer(ctx: SyncCtx, ref_id: str, name: str, choice: str) -> str:
    """Answers about one field of an imported item. Asked about (a conflict): `platform` takes
    the platform's value, `mine` keeps the user's (the platform's next change asks again). Set
    apart from the platform (`differences`): `platform` takes the platform's value back.
    A value taken from the platform is logged like a sync change, so it can be put back."""
    ref, link = _ref(ctx, ref_id)
    if ref.target_id is None or ref.removed_at is not None:
        raise lms_error("lms.sync_nothing_to_resolve")
    program = academics.get_program_row(ctx, link.program_id)
    tz = ZoneInfo(program.timezone)
    local = (local_values(ctx, [ref])).get(ref.id)
    if local is None:
        raise lms_error("lms.sync_nothing_to_resolve")
    title = str(ref.snapshot.get("title") or "")
    conflict = ref.conflicts.get(name)
    if conflict is not None:
        if choice == "platform":
            write(ctx, ref, name, conflict["value"])
            log_change(ctx, ref, name, local.get(name), conflict["value"], title)
        snap = dict(ref.snapshot)
        advance(snap, name, conflict["raw"], tz)
        ref.snapshot = snap
        ref.conflicts = {f: c for f, c in ref.conflicts.items() if f != name}
    else:
        found = {d.field: d for d in differences(ref, local, tz) if not d.out_of_range}
        if choice != "platform" or name not in found:
            raise lms_error("lms.sync_nothing_to_resolve")
        mine, p = found[name].mine, found[name].platform
        write(ctx, ref, name, p)
        log_change(ctx, ref, name, mine, p, title)
    ctx.db.flush()
    _changed(ctx, link)
    return link.program_id


def toggleable(ctx: SyncCtx, changes: list[tuple[LmsSyncChange, LmsImportedRef]]) -> set[str]:
    """The changes that can still be put back, or applied again once put back: a field's value
    (not new feedback, `sync_kept`), the newest of their field, no question open about the
    field, and the field still holding what the change (or putting it back) left there, so no
    later sync or edit is overwritten."""
    newest: dict[tuple[str, str], LmsSyncChange] = {}
    for change, _ in changes:
        key = (change.ref_id, change.field)
        if key not in newest or change.at > newest[key].at:
            newest[key] = change
    refs = {ref.id: ref for _, ref in changes if ref.target_id is not None}
    if not refs:
        return set()
    local = local_values(ctx, list(refs.values()))
    return {
        change.id
        for change in newest.values()
        if change.ref_id in local
        and change.field in FIELDS[refs[change.ref_id].target_kind or "task"]
        and change.field not in refs[change.ref_id].conflicts
        and same(
            change.field,
            local[change.ref_id].get(change.field),
            change.old if change.reverted_at is not None else change.new,
        )
    }


def revert(ctx: SyncCtx, change_id: str, *, undone: bool = True) -> str:
    """Puts back what the sync changed (`undone`), or applies it again. Put back, the field
    counts as the user's own: the platform's next change to it asks instead of replacing it.
    Only the newest change of a field, while the field still holds what the last step left."""
    change = ctx.get_owned(LmsSyncChange, change_id)
    if change is None:
        raise not_found("lms_change", change_id)
    ref, link = _ref(ctx, change.ref_id)
    change = ctx.db.get(LmsSyncChange, change_id)  # as of the lock (`hold` in `_ref`)
    if change is None:
        raise not_found("lms_change", change_id)
    if (change.reverted_at is not None) == undone:
        return link.program_id
    if ref.target_id is None:
        raise lms_error("lms.sync_nothing_to_resolve")
    later = ctx.db.scalar(
        select(LmsSyncChange.id).where(
            LmsSyncChange.ref_id == ref.id,
            LmsSyncChange.field == change.field,
            LmsSyncChange.at > change.at,
        )
    )
    if later is not None or change.id not in toggleable(ctx, [(change, ref)]):
        raise lms_error("lms.sync_change_outdated")
    write(ctx, ref, change.field, change.old if undone else change.new)
    change.reverted_at = ctx.now if undone else None
    ctx.db.flush()
    _changed(ctx, link)
    return link.program_id


def dismiss(ctx: SyncCtx, program_id: str, assignment_ids: list[str], dismissed: bool) -> None:
    """Ignores new assignments, by mirror row (no longer offered, still listed as ignored), or
    offers them again (M09 table 3e, 4b)."""
    changed = False
    for row_id in assignment_ids:
        row = ctx.get_owned(LmsAssignment, row_id)
        if row is None or row.link_id is None:
            raise not_found("lms_assignment", row_id)
        link = ctx.db.get(LmsCourseLink, row.link_id)
        assert link is not None
        if link.program_id != program_id:
            continue  # another Program's
        hold(ctx, link)
        ref = assignment_refs.ref_of(ctx, link.id, row.external_id)
        state = assignment_refs.state_of(ref)
        if state in ("imported", "removed"):
            continue  # imported meanwhile
        if dismissed == (state == "ignored"):
            continue
        event = "ignore" if dismissed else "remind"
        assignment_refs.enter(ctx, ref, event, link=link, external_id=row.external_id)
        changed = True
    if changed:
        ctx.db.flush()
        events.publish(ctx, UPDATED, {"program_id": program_id})
