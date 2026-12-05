"""What Sem's cards show before a routine is added, changed or deleted (M12 自动任务)."""

from typing import Any

from semestra.core.context import Ctx
from semestra.modules.agent.routines import views
from semestra.modules.agent.routines.rules import EventTrigger, Schedule, next_run
from semestra.modules.agent.routines.schemas import (
    RoutineCreateInput,
    RoutineRef,
    RoutineUpdateInput,
)


def _link(program_id: str, routine_id: str | None = None) -> dict[str, str]:
    to = f"/p/{program_id}/assistant/routines"
    return {"to": f"{to}/{routine_id}" if routine_id else to}


async def _next_change(
    ctx: Ctx, program_id: str, schedule: Schedule | None, enabled: bool
) -> list[Any]:
    if not enabled or schedule is None:
        return []
    when = next_run(schedule, await views.zone_of(ctx, program_id), ctx.now)
    return [{"field": "next_run_at", "after": when.isoformat()}] if when else []


async def _event_value(ctx: Ctx, event: EventTrigger) -> dict[str, Any]:
    """An event as the card shows it: with the courses' names."""
    from semestra.modules.academics import service as academics

    names: list[str] = []
    for course_id in event.course_ids or []:
        course = await ctx.run(academics.get_course_row, course_id)
        names.append(course.alias or course.code or course.title)
    return {**event.model_dump(mode="json"), "courses": names}


async def _trigger_change(
    ctx: Ctx, schedule: Schedule | None, event: EventTrigger | None
) -> dict[str, Any]:
    if schedule is not None:
        return {"field": "schedule", "after": schedule.model_dump(mode="json")}
    assert event is not None
    return {"field": "event", "after": await _event_value(ctx, event)}


async def preview_create(ctx: Ctx, inp: RoutineCreateInput) -> dict[str, Any]:
    changes: list[Any] = [
        await _trigger_change(ctx, inp.schedule, inp.event),
        *await _next_change(ctx, inp.program_id, inp.schedule, inp.enabled),
        {"field": "prompt", "after": inp.prompt},
        {"field": "permission", "after": inp.permission},
    ]
    if not inp.enabled:
        changes.append({"field": "enabled", "after": False})
    return {"target": inp.title, "changes": changes, "link": _link(inp.program_id)}


async def preview_update(ctx: Ctx, inp: RoutineUpdateInput) -> dict[str, Any]:
    row = await views.get_row(ctx, inp.id)
    old, old_event = views.schedule_of(row), views.event_of(row)
    changes: list[Any] = []
    if inp.title is not None and inp.title != row.title:
        changes.append({"field": "title", "before": row.title, "after": inp.title})
    if (inp.schedule is not None and inp.schedule != old) or (
        inp.event is not None and inp.event != old_event
    ):
        before = await _trigger_change(ctx, old, old_event)
        after = await _trigger_change(ctx, inp.schedule, inp.event)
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
        changes += await _next_change(ctx, row.program_id, inp.schedule or old, enabled)
    return {
        "target": inp.title or row.title,
        "changes": changes,
        "link": _link(row.program_id, row.id),
    }


async def preview_delete(ctx: Ctx, inp: RoutineRef) -> dict[str, Any]:
    row = await views.get_row(ctx, inp.id)
    return {"target": row.title, "changes": [], "link": _link(row.program_id)}
