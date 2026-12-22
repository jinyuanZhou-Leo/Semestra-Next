"""The assignments stage of the course sync (M09 §4.4, §4.5), and the user's answers to what it
asks.

The stage keeps the mirror (`LmsAssignment`): every assignment of the course with the user's
submission and the teacher's feedback, read once per round (`assignment_facts`). A row is written
only when its facts change; one gone from the platform (table 3c) goes, except an imported one
waiting for the user's answer. New feedback on an imported assignment is a recent update; the
to-dos of assignments handed in for the first time are finished (`submissions.complete`).

Imported assignments follow the platform field by field (title, due date, weight, grade; a to-do
only title and due date), each field decided by `rules.merge` from its snapshot (the platform
value last applied), its Semestra value and the platform value now. Values the sync writes are
logged (`LmsSyncChange`, which the user can put back); the user answers what it asks field by
field (`answer`), and keeps or deletes an assignment gone from the platform (`resolve`).
New assignments are worked out from the mirror (`rules.is_new`), not kept; the ones the user
ignored have a ref (table 4b, `assignment_refs`).

All values are compared in the Program's time zone and kept in one form (`rules.platform_value`),
which is also what the change log and conflicts hold: a due date is `{date, time}` (time null for
a date only), a grade `{points_earned, points_possible}` or `{score_percentage}`, a weight a
number, a title a string.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any
from zoneinfo import ZoneInfo

import structlog
from sqlalchemy import select

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.modules.academics import service as academics
from semestra.modules.grading import service as grading
from semestra.modules.grading.models import GradingAssessment
from semestra.modules.imports import deps
from semestra.modules.lms import assignment_facts as facts
from semestra.modules.lms import assignment_refs, submissions
from semestra.modules.lms import settings as lms_settings
from semestra.modules.lms.answers import SIDE_PARTS
from semestra.modules.lms.assignment_facts import Facts, Side, Source, facts_of
from semestra.modules.lms.connection import calls
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.fit import OUT, OUT_OF_RANGE, set_out
from semestra.modules.lms.imports import ZONE, advance, snapshot, taken_in, weights_of
from semestra.modules.lms.models import (
    LmsAssignment,
    LmsCourseLink,
    LmsImportedRef,
    LmsSyncChange,
)
from semestra.modules.lms.providers import Call
from semestra.modules.lms.rules import (
    Action,
    Presence,
    base_value,
    diverged,
    is_new,
    merge,
    platform_value,
    same,
)
from semestra.modules.lms.schemas.sync import SyncField
from semestra.modules.lms.settings import completes_submitted
from semestra.modules.lms.sync import (
    ASSIGNMENTS_UPDATED,
    UPDATED,
    Applied,
    Notice,
    Shared,
    StageResult,
    hold,
    one_item,
    register_sync_stage,
)
from semestra.modules.lms.sync_round import Asked, SyncRound, one_by_one
from semestra.modules.tasks.models import TasksItem

log = structlog.get_logger()

FIELDS: dict[str, tuple[SyncField, ...]] = {
    "assessment": ("title", "due_at", "weight", "score", "dropped"),
    "task": ("title", "due_at"),
}


# --- values ----------------------------------------------------------------------------------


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


type _Target = GradingAssessment | TasksItem


def _targets(ctx: SyncCtx, refs: list[LmsImportedRef]) -> dict[str, _Target]:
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
    out: dict[str, _Target] = {}
    for ref in refs:
        if ref.target_kind == "assessment" and ref.target_id in assessments:
            out[ref.id] = assessments[ref.target_id]
        elif ref.target_kind == "task" and ref.target_id in tasks:
            out[ref.id] = tasks[ref.target_id]
    return out


def _values(row: _Target) -> dict[str, Any]:
    return _assessment_values(row) if isinstance(row, GradingAssessment) else _task_values(row)


def local_values(ctx: SyncCtx, refs: list[LmsImportedRef]) -> dict[str, dict[str, Any]]:
    """The Semestra values of each imported ref's object, by ref id (missing objects left out)."""
    return {key: _values(row) for key, row in _targets(ctx, refs).items()}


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
    """Reads the imported deadlines again in the Program's new zone (M09 §4.1). Changing the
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


# --- the stage -------------------------------------------------------------------------------


def _log(ctx: SyncCtx, ref: LmsImportedRef, name: str, old: Any, new: Any, title: str) -> Applied:
    change = LmsSyncChange(
        user_id=ctx.user_id, ref_id=ref.id, field=name, old=old, new=new, at=ctx.now
    )
    ctx.db.add(change)
    ctx.db.flush()
    return Applied(
        change_id=change.id, ref_id=ref.id, name=title, field=name, external_id=ref.external_id
    )


def _follow(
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
                applied.append(_log(ctx, ref, name, mine, p, title))
                advance(snap, name, platform[name], tz)
                conflicts.pop(name, None)
    if snap != ref.snapshot:
        ref.snapshot = snap
    if conflicts != ref.conflicts:
        ref.conflicts = conflicts
    return applied


def _theirs(comments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The comments that are feedback: not the user's own."""
    return [c for c in comments if not c.get("own")]


def _comment_key(comment: dict[str, Any]) -> tuple[Any, ...]:
    return (
        (comment.get("id"),)
        if comment.get("id")
        else (comment.get("created_at"), comment.get("comment"))
    )


def news(before: dict[str, Any] | None, after: dict[str, Any] | None) -> dict[str, Any] | None:
    """What is new in the teacher's feedback (M09 §4.5): someone else's comments not there
    before, a rubric assessed for the first time. None when nothing is, or when the submission
    is read for the first time (what it already had is not news)."""
    if before is None or after is None:
        return None
    seen = {_comment_key(c) for c in before.get("comments") or []}
    comments = sum(1 for c in _theirs(after.get("comments") or []) if _comment_key(c) not in seen)
    rubric = bool(after.get("rubric_scores")) and not before.get("rubric_scores")
    return {"comments": comments, "rubric": rubric} if comments or rubric else None


def _notices(
    ext: str, a: dict[str, Any], f: Facts, row: LmsAssignment | None, first: bool
) -> list[Notice]:
    """What is new about an assignment for the user's routines (M12 自动任务): it is new on the
    platform, it got a grade or feedback, its due date moved. Nothing on the course's first
    read, nor for a submission read for the first time."""
    name = str(a.get("name") or "")
    if row is None:
        return [] if first else [Notice("assignment", ext, name)]
    found: list[Notice] = []
    before, after = row.submission, f.submission
    if before is not None and after is not None:
        graded = after.get("score") is not None or after.get("grade") is not None
        moved = any(before.get(k) != after.get(k) for k in ("score", "grade"))
        if (graded and moved) or news(before, after) is not None:
            found.append(Notice("grade", ext, name))
    due = f.assignment.get("due_at")
    if due is not None and row.assignment.get("due_at") != due:
        found.append(Notice("due_changed", ext, name))
    return found


def has_feedback(submission: dict[str, Any] | None) -> bool:
    """Whether the teacher left feedback: someone else's comments, or rubric scores."""
    s = submission or {}
    return bool(_theirs(s.get("comments") or []) or s.get("rubric_scores"))


def _columns(f: Facts) -> dict[str, Any]:
    return {"assignment": f.assignment, "submission": f.submission, "quiz": f.quiz}


async def run(ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> StageResult:
    got = await sync_round.area(
        ctx,
        link,
        b,
        AREA,
        lambda: facts.read_list(ctx, link, b, refresh=True),
        truncated=lambda r: r[1],
    )
    # What the course has before its list is first read whole is not news (a list cut short
    # leaves some out), nor an assignment the last round could not write: it was there before.
    first = (link.area_reads.get(AREA) or {}).get("whole_at") is None
    failed = {
        str(x.get("external_id"))
        for x in (link.sync_problems.get("assignments") or {}).get("items") or []
        if x.get("kind") == KIND
    }
    listed = got[0] if got is not None else []
    by_id = {str(a["external_id"]): a for a in listed}
    side = Side()
    if got is not None:
        side = await facts.read_side(ctx, link, b, listed, refresh=True)
        for part, (result, error) in side.reads.items():
            sync_round.part(part, result, error)
    else:
        # Not read when the list gave nothing: they are read with it (M09 表 5c).
        for part in SIDE_PARTS:
            sync_round.like(part, AREA)
    # Only what has a state to change is read on its own (table 3c, row 10): an imported or
    # ignored assignment. The others stay in the mirror until a list read whole leaves them out.
    tracked = await ctx.run(_tracked, link)
    presences = await _presences(ctx, link, b, sync_round, tracked.items(), listed=by_id)
    return await ctx.run(_apply, link, b, sync_round, listed, side, presences, first, failed)


def _tracked(ctx: SyncCtx, link: LmsCourseLink) -> dict[str, bool]:
    """Each external id of the course's mirror and import records, and whether it has an import
    record: all `_presences` needs. The records themselves are read in `_apply`, under the lock."""
    tracked = {
        ext: True
        for ext in ctx.db.scalars(
            select(LmsImportedRef.external_id).where(LmsImportedRef.link_id == link.id)
        )
    }
    for ext in ctx.db.scalars(
        select(LmsAssignment.external_id).where(LmsAssignment.link_id == link.id)
    ):
        tracked.setdefault(ext, False)
    return tracked


def _apply(
    ctx: SyncCtx,
    link: LmsCourseLink,
    b: Bound,
    sync_round: SyncRound,
    listed: list[dict[str, Any]],
    side: Side,
    presences: dict[str, Presence],
    first: bool,
    failed: set[str],
) -> StageResult:
    """What the stage read, written under the write lock."""
    by_id = {str(a["external_id"]): a for a in listed}
    hold(ctx, link, b.row)
    sync_round.save(ctx, link, [KIND])
    refs = {
        r.external_id: r
        for r in ctx.db.scalars(select(LmsImportedRef).where(LmsImportedRef.link_id == link.id))
    }
    rows = {r.external_id: r for r in facts.mirror_rows(ctx, link.id)}
    result = StageResult()
    # The course total is the stage's own record (table 5b, row 8): what shows it refreshes.
    changed = False
    if side.total_read:
        total = side.total or {}
        if (link.total_score, link.total_grade) != (total.get("score"), total.get("grade")):
            link.total_score, link.total_grade = total.get("score"), total.get("grade")
            changed = True

    def zone(c: SyncCtx) -> ZoneInfo:
        return ZoneInfo(academics.get_program_row(c, link.program_id).timezone)

    def weights(c: SyncCtx) -> dict[str, Any]:
        del c
        return weights_of(listed)

    def follow(c: SyncCtx) -> frozenset[str]:
        return lms_settings.followed(lms_settings.account(c))

    # Load under the write lock. Keep the session's rows, not a snapshot of their values:
    # a time zone correction or another item's writes may change them before comparison.
    try:
        targets = _targets(ctx, [ref for ext, ref in refs.items() if ext in by_id])
    except Exception:
        # A row that cannot be read must fail only its own item (table 5b, row 7).
        log.exception(
            "lms.sync_target_batch_failed", course_id=link.course_id, request_id=ctx.request_id
        )
        targets = None
    s = _Shared(Shared(zone), Shared(weights), Shared(follow), Shared(completes_submitted), targets)
    for ext in dict.fromkeys([*by_id, *refs, *rows]):
        out = _Done()
        title = _title(by_id.get(ext), refs.get(ext), rows.get(ext))
        with one_item(ctx, link, result, KIND, ext, title) as item:
            _one(ctx, link, b, ext, by_id.get(ext), refs.get(ext), rows.get(ext), side,
                 presences.get(ext, "unknown"), s, out, first or ext in failed)  # fmt: skip
        if item.ok:
            changed |= out.changed
            result.applied += out.applied
            result.pending += out.pending
            result.notices += out.notices
    if changed:
        events.publish(
            ctx, ASSIGNMENTS_UPDATED, {"course_id": link.course_id, "program_id": link.program_id}
        )
    if result.applied:
        events.publish(ctx, "lms.course.imports_recorded", {"course_id": link.course_id})
    return result


def _title(a: dict[str, Any] | None, ref: LmsImportedRef | None, row: LmsAssignment | None) -> str:
    """An assignment's name: as listed this round, else as last kept."""
    if a is not None:
        return str(a.get("name") or "")
    if row is not None:
        return str(row.assignment.get("name") or "")
    return str(ref.snapshot.get("title") or "") if ref is not None else ""


@dataclass
class _Shared:
    """What the assignments of a course share (M09 table 5b, row 6)."""

    zone: Shared[ZoneInfo]
    weights: Shared[dict[str, Any]]
    follow: Shared[frozenset[str]]
    completes: Shared[bool]
    targets: dict[str, _Target] | None


@dataclass
class _Done:
    """What one assignment's writes add to the stage's result."""

    changed: bool = False
    applied: list[Applied] = field(default_factory=lambda: [])
    pending: int = 0
    notices: list[Notice] = field(default_factory=lambda: [])


def _one(
    ctx: SyncCtx,
    link: LmsCourseLink,
    b: Bound,
    ext: str,
    a: dict[str, Any] | None,
    ref: LmsImportedRef | None,
    row: LmsAssignment | None,
    side: Side,
    verdict: Presence,
    s: _Shared,
    out: _Done,
    first: bool = False,
) -> None:
    """One assignment of the round, all its writes (M09 table 5b, row 7): its mirror row, new
    feedback, where it stands (table 4b), the fields its object follows, its to-do finished."""
    source = Source("mirror", ctx.now)
    f = facts_of(a, side, row, b.row.provider, source) if a is not None else None
    if a is not None and f is not None:
        out.notices += _notices(ext, a, f, row, first)
        if row is None:
            ctx.db.add(
                LmsAssignment(
                    user_id=ctx.user_id,
                    link_id=link.id,
                    course_id=link.course_id,
                    provider=b.row.provider,
                    external_id=ext,
                    **_columns(f),
                )
            )
            out.changed = True
        else:
            if ref is not None and ref.target_id is not None:
                new = news(row.submission, f.submission)
                if new is not None:
                    change = LmsSyncChange(
                        user_id=ctx.user_id, ref_id=ref.id, field=FEEDBACK, old=None, new=new,
                        at=ctx.now,
                    )  # fmt: skip
                    ctx.db.add(change)
                    ctx.db.flush()
                    out.applied.append(
                        Applied(
                            change_id=change.id,
                            ref_id=ref.id,
                            name=str(a.get("name") or ""),
                            field=FEEDBACK,
                            external_id=ext,
                        )
                    )
            for name, value in _columns(f).items():
                if getattr(row, name) != value:
                    setattr(row, name, value)
                    out.changed = True
            if row.provider != b.row.provider:
                row.provider = b.row.provider
                out.changed = True
    if ref is not None:
        if verdict == "gone":
            ref = assignment_refs.enter(ctx, ref, "gone", link=link, external_id=ext)
        elif verdict == "present":
            ref = assignment_refs.enter(ctx, ref, "back", link=link, external_id=ext)
    imported = ref is not None and ref.target_id is not None
    if ref is not None and imported:
        if a is None:
            # Not listed (the list closed, or cut short): its fields wait for a round that
            # lists it, as a single read gives no group weights.
            out.pending += ref.removed_at is not None
        else:
            tz = s.zone.get(ctx)
            # Normally done when the zone changed (`rezone_program`); here for a sync that read
            # the import record before that.
            rezone(ctx, [ref], tz)
            targets = s.targets if s.targets is not None else _targets(ctx, [ref])
            if (target := targets.get(ref.id)) is not None:  # else its object is being deleted
                local = _values(target)
                platform = snapshot(a, s.weights.get(ctx).get(ext))
                if ref.target_kind != "assessment":
                    platform.pop("score", None)
                    platform.pop("dropped", None)
                follow = s.follow.get(ctx)
                out.applied += _follow(ctx, ref, platform, local, tz, str(a["name"]), follow)
                out.pending += len(ref.conflicts)
    # Gone from the platform, its mirror row goes (table 3c), but an imported one waits for the
    # user's answer (table 4b): keeping the object keeps its content (`resolve`).
    if (
        row is not None
        and a is None
        and verdict == "gone"
        and not (ref is not None and imported and ref.removed_at is not None)
    ):
        ctx.db.delete(row)
        out.changed = True
    handed_in = f is not None and (f.submission or {}).get("submitted_at") is not None
    first_hand_in = ref is not None and imported and handed_in and ref.submitted_at is None
    if first_hand_in and ref is not None and s.completes.get(ctx):
        submissions.complete(ctx, ref)
    offered = ref is None or not (imported or ref.dismissed_at)
    if a is not None and f is not None and offered:
        out.pending += is_new(a, f.submission, imported=False, dismissed=False, now=ctx.now)
    ctx.db.flush()


async def _presences(
    ctx: Ctx,
    link: LmsCourseLink,
    b: Bound,
    sync_round: SyncRound,
    refs: Iterable[tuple[str, bool]],
    *,
    listed: Mapping[str, Any],
) -> dict[str, Presence]:
    """Whether each assignment (with whether it may be read on its own) is still on the
    platform (M09 table 3c, `SyncRound.judge`)."""
    ext = link.external_course_id

    async def one(kind: str, aid: str) -> object:
        del kind
        got, _ = await calls.call(
            ctx, b, lambda i: b.provider.assignment(i, b.cfg, b.creds, ext, aid)
        )
        return got

    asked = [Asked(KIND, e, listed=e in listed, readable=readable) for e, readable in refs]
    judged = await sync_round.judge(ctx, link, b, asked, areas=[AREA], read=one_by_one(one))
    return {e: verdict for (_, e), verdict in judged.verdicts.items()}


def _enabled(ctx: SyncCtx, link: LmsCourseLink, b: Bound) -> bool:
    del ctx, link
    return "assignments" in b.provider.features


AREA = facts.AREA
KIND = "assignment"
# The field of the change logged for new feedback (never put back: nothing in Semestra to undo).
FEEDBACK = "feedback"


def _reads(link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> list[Call]:
    """The lists `run` reads of every course (`facts.read_list`, `facts.read_side`; the quizzes
    only when an assignment is one)."""
    del sync_round
    ext = link.external_course_id
    features = b.provider.features
    calls = [Call("assignments", (ext,))]
    if "submissions" in features:
        calls.append(Call("submissions", (ext,)))
    if "grades" in features:
        calls.append(Call("course_total", (ext,)))
    return calls


register_sync_stage(
    "assignments",
    run,
    order=20,
    enabled=_enabled,
    parts=(AREA, *SIDE_PARTS),
    reads=_reads,
)


# --- the user's answers ----------------------------------------------------------------------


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
            _log(ctx, ref, name, local.get(name), conflict["value"], title)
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
        _log(ctx, ref, name, mine, p, title)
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
