"""Class and event types of a Program (M04 §2): LEC/PRA/TUT/OH and custom ones."""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import func, select

from semestra.core.context import SyncCtx
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.modules.academics import service as academics
from semestra.modules.schedule.calendar import unchanged
from semestra.modules.schedule.common import announce, columns
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleSection,
)
from semestra.modules.schedule.schemas import (
    EventType,
    EventTypeCreateInput,
    EventTypeRef,
    EventTypeUpdateInput,
)

BUILTIN_TYPES = (
    ("LEC", "Lecture", "presentation"),
    ("PRA", "Practical", "flask-conical"),
    ("TUT", "Tutorial", "users"),
    ("OH", "Office hours", "door-open"),
)


def create_builtin_types(ctx: SyncCtx, program_id: str) -> None:
    """A new Program's built-in types (`academics.program.created`, in its transaction)."""
    ctx.db.add_all(
        ScheduleEventType(
            id=new_id(),
            user_id=ctx.user_id,
            program_id=program_id,
            code=code,
            name=name,
            icon=icon,
            builtin=True,
            position=i,
        )
        for i, (code, name, icon) in enumerate(BUILTIN_TYPES)
    )
    ctx.db.flush()
    unchanged(ctx, ScheduleEventType)  # a new Program has nothing on its calendar yet


def type_rows(ctx: SyncCtx, program_id: str) -> list[ScheduleEventType]:
    """The Program's types, in order. Reads only: the built-in ones are written once, when the
    Program is created."""
    return list(
        (
            ctx.db.scalars(
                select(ScheduleEventType)
                .where(
                    ScheduleEventType.user_id == ctx.user_id,
                    ScheduleEventType.program_id == program_id,
                )
                .order_by(ScheduleEventType.position, ScheduleEventType.code)
            )
        ).all()
    )


def list_event_types(ctx: SyncCtx, program_id: str) -> list[EventType]:
    academics.get_program_row(ctx, program_id)
    return [EventType.model_validate(columns(r)) for r in type_rows(ctx, program_id)]


def type_row(ctx: SyncCtx, type_id: str) -> ScheduleEventType:
    row = ctx.get_owned(ScheduleEventType, type_id)
    if row is None:
        raise not_found("type", type_id)
    return row


def unknown_type(loc: list[str | int], known: set[str]) -> AppError:
    """Names the codes there are: they are the Program's own, so no schema can list them."""
    return AppError(
        "common.validation",
        422,
        errors=[{"loc": loc, "code": "unknown_type", "ctx": {"expected": sorted(known)}}],
    )


def require_known_type(code: str | None, known: set[str]) -> None:
    """The one rule for a type code: none, or one of the Program's types."""
    if code is not None and code not in known:
        raise unknown_type(["type_code"], known)


def check_type_code(ctx: SyncCtx, program_id: str, code: str | None) -> None:
    if code is not None:
        require_known_type(code, {t.code for t in type_rows(ctx, program_id)})


def create_event_type(ctx: SyncCtx, inp: EventTypeCreateInput) -> EventType:
    academics.get_program_row(ctx, inp.program_id)
    rows = type_rows(ctx, inp.program_id)
    if any(r.code == inp.code for r in rows):
        raise AppError("common.conflict", 409, type_code=inp.code)
    row = ScheduleEventType(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=inp.program_id,
        code=inp.code,
        name=inp.name,
        color=inp.color,
        icon=inp.icon,
        builtin=False,
        position=max((r.position for r in rows), default=-1) + 1,
    )
    ctx.db.add(row)
    ctx.db.flush()
    announce(ctx, row.program_id, "schedule.event_type.created", {"event_type_id": row.id})
    return EventType.model_validate(columns(row))


def update_event_type(ctx: SyncCtx, inp: EventTypeUpdateInput) -> EventType:
    row = type_row(ctx, inp.event_type_id)
    sent = inp.model_fields_set - {"event_type_id"}
    if "name" in sent:
        if inp.name is None or row.builtin:
            # Built-in types are named by the app in the user's language.
            raise AppError("common.validation", 422, errors=[{"loc": ["name"], "code": "fixed"}])
        row.name = inp.name
    if "color" in sent:
        row.color = inp.color
    if "icon" in sent:
        row.icon = inp.icon
    ctx.db.flush()
    announce(ctx, row.program_id, "schedule.event_type.updated", {"event_type_id": row.id})
    return EventType.model_validate(columns(row))


def delete_event_type(ctx: SyncCtx, type_id: str) -> None:
    row = type_row(ctx, type_id)
    if row.builtin:
        raise AppError("common.validation", 422, errors=[{"loc": ["builtin"], "code": "fixed"}])
    sections = ctx.db.scalar(
        select(func.count())
        .select_from(ScheduleSection)
        .where(
            ScheduleSection.user_id == ctx.user_id,
            ScheduleSection.course_id.in_(
                [c.id for c in academics.program_courses(ctx, row.program_id)]
            ),
            ScheduleSection.type_code == row.code,
        )
    )
    used_events = ctx.db.scalar(
        select(func.count())
        .select_from(ScheduleEvent)
        .where(
            ScheduleEvent.user_id == ctx.user_id,
            ScheduleEvent.program_id == row.program_id,
            ScheduleEvent.type_code == row.code,
        )
    )
    count = (sections or 0) + (used_events or 0)
    if count:
        raise AppError("schedule.event_type_in_use", 409, count=count)
    ctx.db.delete(row)
    ctx.db.flush()
    announce(ctx, row.program_id, "schedule.event_type.deleted", {"event_type_id": row.id})


def reorder_event_types(ctx: SyncCtx, program_id: str, ids: Sequence[str]) -> list[EventType]:
    academics.get_program_row(ctx, program_id)
    rows = type_rows(ctx, program_id)
    wanted = [i for i in dict.fromkeys(ids) if i in {r.id for r in rows}]
    rest = [r.id for r in rows if r.id not in wanted]
    position = {type_id: i for i, type_id in enumerate([*wanted, *rest])}
    for r in rows:
        r.position = position[r.id]
    ctx.db.flush()
    announce(ctx, program_id, "schedule.event_type.updated", {"fields": ["position"]})
    return list_event_types(ctx, program_id)


def preview_event_type_delete(ctx: SyncCtx, inp: EventTypeRef) -> dict[str, Any]:
    row = type_row(ctx, inp.event_type_id)
    return {"target": f"{row.code} {row.name}", "changes": []}
