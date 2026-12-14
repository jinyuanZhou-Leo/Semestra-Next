"""What Sem's cards show before a routine is added, changed or deleted (M12 自动任务)."""

from typing import Any

from sqlalchemy import func, select

from semestra.core.context import SyncCtx
from semestra.modules.agent.models import AgentRoutine
from semestra.modules.agent.routines import editing, views
from semestra.modules.agent.routines.rules import EventTrigger, Schedule, next_run
from semestra.modules.agent.routines.schemas import (
    RoutineCreateInput,
    RoutineRef,
    RoutineUpdateInput,
    named,
)


def _link(program_id: str, routine_id: str | None = None) -> dict[str, str]:
    to = f"/p/{program_id}/assistant/routines"
    return {"to": f"{to}/{routine_id}" if routine_id else to}


def _next_change(
    ctx: SyncCtx, program_id: str, schedule: Schedule | None, enabled: bool
) -> list[Any]:
    if not enabled or schedule is None:
        return []
    when = next_run(schedule, views.zone_of(ctx, program_id), ctx.now)
    return [{"field": "next_run_at", "after": when.isoformat()}] if when else []


def _event_value(ctx: SyncCtx, event: EventTrigger) -> dict[str, Any]:
    """An event as the card shows it: with the courses' names."""
    from semestra.modules.academics import service as academics

    names: list[str] = []
    for course_id in event.course_ids or []:
        course = academics.get_course_row(ctx, course_id)
        names.append(course.alias or course.code or course.title)
    return {**event.model_dump(mode="json"), "courses": names}


def _trigger_change(
    ctx: SyncCtx, schedule: Schedule | None, event: EventTrigger | None
) -> dict[str, Any]:
    if schedule is not None:
        return {"field": "schedule", "after": schedule.model_dump(mode="json")}
    assert event is not None
    return {"field": "event", "after": _event_value(ctx, event)}


def preview_create(ctx: SyncCtx, inp: RoutineCreateInput) -> dict[str, Any]:
    enabled = editing.created_on(ctx, inp)
    changes: list[Any] = [
        _trigger_change(ctx, inp.schedule, inp.event),
        *_next_change(ctx, inp.program_id, inp.schedule, enabled),
        {"field": "prompt", "after": inp.prompt},
        {"field": "permission", "after": inp.permission},
    ]
    if not enabled:
        # Off because the account is at its limit, not because it was asked: the card says so.
        reason = {"reason": "routine_limit"} if inp.enabled is None else {}
        changes.append({"field": "enabled", "after": False, **reason})
    return {
        "target": named(inp.title, inp.prompt, inp.references),
        "changes": changes,
        "link": _link(inp.program_id),
    }


def _new_title(row: AgentRoutine, inp: RoutineUpdateInput) -> str:
    prompt = row.prompt if inp.prompt is None else inp.prompt
    references = row.references if inp.references is None else inp.references
    return named(inp.title, prompt, references)


def preview_update(ctx: SyncCtx, inp: RoutineUpdateInput) -> dict[str, Any]:
    row = views.get_row(ctx, inp.id)
    old, old_event = views.schedule_of(row), views.event_of(row)
    changes: list[Any] = []
    title = None if inp.title is None else _new_title(row, inp)
    if title is not None and title != row.title:
        changes.append({"field": "title", "before": row.title, "after": title})
    if (inp.schedule is not None and inp.schedule != old) or (
        inp.event is not None and inp.event != old_event
    ):
        before = _trigger_change(ctx, old, old_event)
        after = _trigger_change(ctx, inp.schedule, inp.event)
        if before["field"] == after["field"]:
            changes.append({**after, "before": before["after"]})
        else:
            changes += [{"field": before["field"], "before": before["after"]}, after]
    if inp.prompt is not None and inp.prompt != row.prompt:
        changes.append({"field": "prompt", "before": row.prompt, "after": inp.prompt})
    if inp.permission is not None and inp.permission != row.permission:
        changes.append({"field": "permission", "before": row.permission, "after": inp.permission})
    if inp.enabled is not None and inp.enabled != row.enabled:
        changes.append({"field": "enabled", "before": row.enabled, "after": inp.enabled})
    enabled = row.enabled if inp.enabled is None else inp.enabled
    if inp.schedule is not None or (inp.enabled and inp.event is None):
        changes += _next_change(ctx, row.program_id, inp.schedule or old, enabled)
    return {
        "target": title or row.title,
        "changes": changes,
        "link": _link(row.program_id, row.id),
    }


def preview_delete(ctx: SyncCtx, inp: RoutineRef) -> dict[str, Any]:
    """The routine as its page shows it: when it runs and what it may do; and how many of its
    runs' conversations are archived with it (`editing.delete_routine`)."""
    row = views.get_row(ctx, inp.id)
    changes = [
        _trigger_change(ctx, views.schedule_of(row), views.event_of(row)),
        {"field": "permission", "after": row.permission},
    ]
    archived = ctx.db.scalar(
        select(func.count()).select_from(views.listed_conversations([row.id]).subquery())
    )
    if archived:
        changes.append({"field": "archived_conversations", "after": archived})
    return {"target": row.title, "changes": changes, "link": _link(row.program_id)}
