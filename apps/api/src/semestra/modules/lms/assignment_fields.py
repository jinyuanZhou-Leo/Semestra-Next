"""The fields of an imported assignment that follow the platform (M09 §4.4): what its object in
Semestra holds, how it differs from the platform, and bringing it up to the platform.

Each field (title, due date, weight, grade; a to-do only title and due date) is decided by
`rules.merge` from its snapshot (the platform value last applied), its Semestra value and the
platform value now. Values the sync writes are logged (`LmsSyncChange`, which the user can put
back); the user answers what it asks in `assignment_answers.py`.

All values are compared in the Program's time zone and kept in one form (`rules.platform_value`),
which is also what the change log and conflicts hold: a due date is `{date, time}` (time null for
a date only), a grade `{points_earned, points_possible}` or `{score_percentage}`, a weight a
number, a title a string.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.grading.models import GradingAssessment
from semestra.modules.imports import deps
from semestra.modules.lms.fit import OUT, OUT_OF_RANGE, set_out
from semestra.modules.lms.imports import ZONE, advance, taken_in
from semestra.modules.lms.models import (
    LmsCourseLink,
    LmsImportedRef,
    LmsSyncChange,
)
from semestra.modules.lms.rules import (
    Action,
    base_value,
    diverged,
    merge,
    platform_value,
    same,
)
from semestra.modules.lms.schemas.sync import SyncField
from semestra.modules.lms.sync.stage import (
    Applied,
)
from semestra.modules.tasks.models import TasksItem

FIELDS: dict[str, tuple[SyncField, ...]] = {
    "assessment": ("title", "due_at", "weight", "score", "dropped"),
    "task": ("title", "due_at"),
}


def _assessment_values(row: GradingAssessment) -> dict[str, Any]:
    due = None
    if row.due_date is not None:
        time = row.due_time.replace(second=0, microsecond=0).isoformat() if row.due_time else None
        due = {"date": row.due_date.isoformat(), "time": time}
    if row.points_earned is not None and row.points_possible is not None:
        score: dict[str, float] | None = {
            "points_earned": row.points_earned,
            "points_possible": row.points_possible,
        }
    elif row.score_percentage is not None:
        score = {"score_percentage": row.score_percentage}
    else:
        score = None
    return {
        "title": row.title,
        "due_at": due,
        "weight": row.weight,
        "score": score,
        "dropped": row.dropped,
    }


def _task_values(row: TasksItem) -> dict[str, Any]:
    due = None
    if row.due_date is not None:
        time = row.due_time.replace(second=0, microsecond=0).isoformat() if row.due_time else None
        due = {"date": row.due_date.isoformat(), "time": time}
    return {"title": row.title, "due_at": due}


type Target = GradingAssessment | TasksItem


def targets_of(ctx: SyncCtx, refs: list[LmsImportedRef]) -> dict[str, Target]:
    """The imported objects by ref id, in at most one read per kind."""
    assessments = grading.find_assessment_rows(
        ctx, [r.target_id for r in refs if r.target_kind == "assessment" and r.target_id]
    )
    task_ids = [r.target_id for r in refs if r.target_kind == "task" and r.target_id]
    tasks = (
        {
            t.id: t
            for t in ctx.db.scalars(
                select(TasksItem).where(
                    TasksItem.user_id == ctx.user_id, TasksItem.id.in_(task_ids)
                )
            )
        }
        if task_ids
        else {}
    )
    out: dict[str, Target] = {}
    for ref in refs:
        if ref.target_kind == "assessment" and ref.target_id in assessments:
            out[ref.id] = assessments[ref.target_id]
        elif ref.target_kind == "task" and ref.target_id in tasks:
            out[ref.id] = tasks[ref.target_id]
    return out


def values_of(row: Target) -> dict[str, Any]:
    return _assessment_values(row) if isinstance(row, GradingAssessment) else _task_values(row)


def local_values(ctx: SyncCtx, refs: list[LmsImportedRef]) -> dict[str, dict[str, Any]]:
    """The Semestra values of each imported ref's object, by ref id (missing objects left out)."""
    return {key: values_of(row) for key, row in targets_of(ctx, refs).items()}


@dataclass(frozen=True)
class Difference:
    """A field of an imported object set apart from the platform (`differences`)."""

    field: SyncField
    mine: Any
    platform: Any
    # The platform's value is out of what the object takes (M09 表 5c): it can't be taken.
    out_of_range: bool = False


def differences(ref: LmsImportedRef, local: dict[str, Any], tz: ZoneInfo) -> list[Difference]:
    """The fields of an imported object that the user set apart from the platform and nobody is
    asked about, the platform value being the last one seen. A field the platform leaves empty
    (no due date, no grade yet, no weight) is the user's to fill in. One whose platform value is
    out of the object's range is always listed, with the platform's own value."""
    out: list[Difference] = []
    kind = ref.target_kind
    for name in FIELDS[kind or "task"]:
        if name in ref.conflicts:
            continue
        raw, mine = ref.snapshot.get(name), local.get(name)
        out_of_range = ref.snapshot.get(OUT_OF_RANGE) or {}
        if name in out_of_range:
            out.append(Difference(name, mine, out_of_range[name], out_of_range=True))
            continue
        p = platform_value(name, raw, tz, kind)
        # Its base is the value as taken, in the zone it was read in (`rezone` reads it again
        # when the Program's zone changes).
        base = base_value(name, raw, taken_in(ref, tz), kind)
        if diverged(name, base, mine, p):
            out.append(Difference(name, mine, p))
    return out


# What an object refuses because of its own other fields, not the value's range (`fit`).
REFUSED_BY_OBJECT = frozenset({"tasks.repeat_ends_before_due"})


def _args(name: str, value: Any) -> dict[str, Any]:
    """The update arguments that set one field to a value in the common form."""
    if name == "due_at":
        return {
            "due_date": value["date"] if value else None,
            "due_time": value["time"] if value else None,
        }
    if name == "score":
        if value is None:
            return {"points_earned": None, "points_possible": None, "score_percentage": None}
        return dict(value)
    return {name: value}


def write(ctx: SyncCtx, ref: LmsImportedRef, name: str, value: Any) -> None:
    """Sets one field of the ref's object, through its module's capability."""
    kind = ref.target_kind
    capability = "grading.assessment.update" if kind == "assessment" else "tasks.item.update"
    deps.call(ctx, capability, {f"{kind}_id": ref.target_id, **_args(name, value)})


def rezone(ctx: SyncCtx, refs: Iterable[LmsImportedRef], tz: ZoneInfo) -> bool:
    """Reads the imported deadlines again in the Program's new zone (M09 §4.4). Changing the
    zone changes how the platform's moment reads, not the platform: a due date the object holds
    as taken moves to the day and time it reads as now, without a change record or a question,
    and one the user set apart stays theirs. A question about the due date is put in the new
    zone. A deadline the object refuses where it now reads (past a repeating to-do's end) keeps
    the zone it was taken in, so the next sync asks about it. Returns whether anything changed."""
    refs = [r for r in refs if r.target_id is not None]
    stale = [r for r in refs if r.snapshot.get(ZONE) not in (None, tz.key)]
    local = local_values(ctx, stale)
    changed = False
    for ref in stale:
        raw = ref.snapshot.get("due_at")
        before = base_value("due_at", raw, taken_in(ref, tz), ref.target_kind)
        after = base_value("due_at", raw, tz, ref.target_kind)
        mine = local.get(ref.id, {}).get("due_at")
        if ref.id in local and same("due_at", mine, before) and not same("due_at", mine, after):
            try:
                write(ctx, ref, "due_at", after)
            except AppError as e:
                if e.code not in REFUSED_BY_OBJECT:
                    raise
                continue
        ref.snapshot = {**ref.snapshot, ZONE: tz.key}
        changed = True
    for ref in refs:
        asked = ref.conflicts.get("due_at")
        if asked is None:
            continue
        value = platform_value("due_at", asked.get("raw"), tz, ref.target_kind)
        if not same("due_at", value, asked.get("value")):
            ref.conflicts = {**ref.conflicts, "due_at": {**asked, "value": value}}
            changed = True
    ctx.db.flush()
    return changed


def rezone_program(ctx: SyncCtx, program_id: str) -> bool:
    """`rezone` for every imported object of a Program's linked courses."""
    program = academics.get_program_row(ctx, program_id)
    refs = ctx.db.scalars(
        select(LmsImportedRef)
        .join(LmsCourseLink, LmsCourseLink.id == LmsImportedRef.link_id)
        .where(LmsCourseLink.user_id == ctx.user_id, LmsCourseLink.program_id == program_id)
    )
    return rezone(ctx, list(refs), ZoneInfo(program.timezone))


def log_change(
    ctx: SyncCtx, ref: LmsImportedRef, name: str, old: Any, new: Any, title: str
) -> Applied:
    change = LmsSyncChange(
        user_id=ctx.user_id, ref_id=ref.id, field=name, old=old, new=new, at=ctx.now
    )
    ctx.db.add(change)
    ctx.db.flush()
    return Applied(
        change_id=change.id, ref_id=ref.id, name=title, field=name, external_id=ref.external_id
    )


def follow_platform(
    ctx: SyncCtx,
    ref: LmsImportedRef,
    platform: dict[str, Any],
    local: dict[str, Any],
    tz: ZoneInfo,
    title: str,
    follow: frozenset[str],
) -> list[Applied]:
    """Brings one imported object's fields up to the platform, as `rules.merge` decides.
    `follow` holds the fields whose automatic update is on."""
    applied: list[Applied] = []
    snap, conflicts = dict(ref.snapshot), dict(ref.conflicts)
    for name in FIELDS[ref.target_kind or "task"]:
        if name not in platform:
            continue
        p = platform_value(name, platform[name], tz, ref.target_kind)
        if p is OUT:
            # Out of what the object takes (M09 表 5c): not written, not followed, not asked
            # about; the field's snapshot keeps what the object last took, and the panel lists
            # the platform's value as set apart.
            set_out(snap, name, platform[name])
            conflicts.pop(name, None)
            continue
        set_out(snap, name, None)
        s = base_value(name, snap.get(name), taken_in(ref, tz), ref.target_kind)
        mine = local.get(name)
        match merge(name, s, mine, p, name in follow):
            case Action.CLEAR:
                # Nothing to follow, and nothing left to offer of what the platform had before.
                snap[name] = None
                conflicts.pop(name, None)
            case Action.AGREE:
                advance(snap, name, platform[name], tz)
                conflicts.pop(name, None)
            case Action.KEEP:
                # A question about a platform value since taken back has nothing left to ask.
                conflicts.pop(name, None)
            case Action.CONFLICT | Action.ASK as action:
                edited = action is Action.CONFLICT
                conflicts[name] = {"value": p, "raw": platform[name], "edited": edited}
            case Action.APPLY:
                try:
                    write(ctx, ref, name, p)
                except AppError as e:
                    if e.code not in REFUSED_BY_OBJECT:
                        raise
                    # The object can't take it as it stands (a repeating to-do's date past the
                    # repeat's end): asked about instead; taking it then says why.
                    conflicts[name] = {
                        "value": p,
                        "raw": platform[name],
                        "edited": False,
                        "refused": e.code,
                    }
                    continue
                applied.append(log_change(ctx, ref, name, mine, p, title))
                advance(snap, name, platform[name], tz)
                conflicts.pop(name, None)
    if snap != ref.snapshot:
        ref.snapshot = snap
    if conflicts != ref.conflicts:
        ref.conflicts = conflicts
    return applied
