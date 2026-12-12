"""The `tasks.due` calendar source (M05 §4, M04 §3): tasks that have a due date, including the
tasks of assessments (an assessment's due date is shown only through its task). Finished ones
stay on their day marked `done`, so checking one off in the calendar does not make it vanish."""

from datetime import UTC, datetime, time, timedelta

from sqlalchemy import Select

from semestra.core.context import SyncCtx
from semestra.modules.academics import service as academics
from semestra.modules.schedule.calendar import (
    Occurrence,
    OccurrenceMeta,
    OccurrenceQuery,
    OccurrenceRef,
    calendar_source,
    stamp,
)
from semestra.modules.tasks import rules, service
from semestra.modules.tasks.models import TasksItem


def due_version(
    ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame
) -> list[Select[str]]:
    return [
        stamp(ctx, TasksItem).where(
            TasksItem.user_id == ctx.user_id, TasksItem.program_id == q.program_id
        ),
    ]


@calendar_source("tasks.due", kinds=("task",), version=due_version)
def due_source(ctx: SyncCtx, q: OccurrenceQuery, frame: academics.ProgramFrame) -> list[Occurrence]:
    """A task with a time is a point in time; one with only a date is an all-day item. With
    `include_overdue` the unfinished ones before the range come along, marked `overdue`."""
    program = frame.program
    zone = frame.tz
    now_local = ctx.now.astimezone(zone)
    # A day either side of the range covers the zone.
    first = (q.range_start.astimezone(zone) - timedelta(days=1)).date()
    last = (q.range_end.astimezone(zone) + timedelta(days=1)).date()
    plan = service.plan_of(frame.terms, {c.id: c.term_ids for c in frame.courses})
    in_term = service.view_condition(ctx, program.id, q.term_id, plan=plan)
    rows = service.program_rows(ctx, program.id, due_from=first, due_to=last, in_term=in_term)
    if q.include_overdue:
        # Unfinished ones due any time before; finished ones pile up, so they are not loaded.
        rows += service.program_rows(
            ctx, program.id, open_only=True, due_to=first - timedelta(days=1), in_term=in_term
        )
    rows = [r for r in rows if q.wants_course(r.course_id)]
    out: list[Occurrence] = []
    for r in rows:
        assert r.due_date is not None
        midnight = datetime.combine(r.due_date, time(0), tzinfo=zone)
        all_day = r.due_time is None
        start = midnight if all_day else datetime.combine(r.due_date, r.due_time, tzinfo=zone)  # pyright: ignore[reportArgumentType]
        start = start.astimezone(UTC)
        done = r.completed_at is not None
        in_range = q.range_start <= start < q.range_end
        if not in_range and not (q.include_overdue and not done and start < q.range_start):
            continue
        out.append(
            Occurrence(
                id=f"tasks.due:{r.id}",
                source="tasks.due",
                kind="task",
                title=r.title,
                start_at=start,
                end_at=(midnight + timedelta(days=1)).astimezone(UTC) if all_day else None,
                all_day=all_day,
                course_id=r.course_id,
                location=r.location,
                color_ref=_color(frame, r.course_id),
                status="done"
                if done
                else "overdue"
                if rules.is_overdue(r.due_date, r.due_time, False, now_local)
                else None,
                ref=OccurrenceRef(entity="tasks.item", id=r.id),
                meta=OccurrenceMeta(
                    term_id=next(iter(plan.of(r.course_id, r.due_date)), None),
                    assessment_id=r.assessment_id,
                ),
            )
        )
    return out


def _color(frame: academics.ProgramFrame, course_id: str | None) -> str | None:
    course = frame.course(course_id) if course_id else None
    return course.resolved_color if course else None
