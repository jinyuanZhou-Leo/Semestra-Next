"""Clean-up when courses, terms or Programs go (M04 §4 subscriptions).

Deleting a course or term publishes `calendar.changed` (their reminders are planned from the
calendar, so the plan has to follow), and so does a course leaving some terms
(`unlink_course_terms`). Deleting a Program doesn't: it declares the tables `unchanged`, and its
reminders go with it by foreign key."""

from collections.abc import Sequence

from sqlalchemy import Select, delete, func, select, update

from semestra.core.context import SyncCtx
from semestra.core.events import events
from semestra.modules.schedule.meetings import delete_sections
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleFeed,
    ScheduleMeeting,
    ScheduleMeetingException,
    ScheduleSection,
)


def delete_for_courses(ctx: SyncCtx, course_ids: Sequence[str]) -> None:
    section_ids = (
        ctx.db.scalars(
            select(ScheduleSection.id).where(
                ScheduleSection.user_id == ctx.user_id, ScheduleSection.course_id.in_(course_ids)
            )
        )
    ).all()
    delete_sections(ctx, list(section_ids))
    ctx.db.execute(
        delete(ScheduleEvent).where(
            ScheduleEvent.user_id == ctx.user_id, ScheduleEvent.course_id.in_(course_ids)
        )
    )


def delete_for_terms(ctx: SyncCtx, term_ids: Sequence[str]) -> None:
    section_ids = (
        ctx.db.scalars(
            select(ScheduleSection.id).where(
                ScheduleSection.user_id == ctx.user_id, ScheduleSection.term_id.in_(term_ids)
            )
        )
    ).all()
    delete_sections(ctx, list(section_ids))
    # Events of courses that stay (a full-year course) stay on the course, as when a course
    # leaves a term; the deleted courses' events went with them (`delete_for_courses`).
    ctx.db.execute(
        update(ScheduleEvent)
        .where(
            ScheduleEvent.user_id == ctx.user_id,
            ScheduleEvent.term_id.in_(term_ids),
            ScheduleEvent.course_id.is_not(None),
        )
        .values(term_id=None, updated_at=ctx.now)
    )
    ctx.db.execute(
        delete(ScheduleEvent).where(
            ScheduleEvent.user_id == ctx.user_id, ScheduleEvent.term_id.in_(term_ids)
        )
    )


# The tables `delete_for_program` deletes from.
PROGRAM_TABLES = (ScheduleEvent, ScheduleEventType, ScheduleFeed)


def delete_for_program(ctx: SyncCtx, program_id: str) -> None:
    for model in PROGRAM_TABLES:
        ctx.db.execute(
            delete(model).where(model.user_id == ctx.user_id, model.program_id == program_id)
        )


def _leaving_sections(ctx: SyncCtx, course_id: str, kept_term_ids: Sequence[str]) -> Select[str]:
    """The course's sections outside the terms it keeps: what leaving terms deletes, and what the
    confirmation counts (`term_usage`). One rule for both."""
    return select(ScheduleSection.id).where(
        ScheduleSection.user_id == ctx.user_id,
        ScheduleSection.course_id == course_id,
        ScheduleSection.term_id.not_in(list(kept_term_ids)),
    )


def unlink_course_terms(
    ctx: SyncCtx, course_id: str, program_id: str, term_ids: Sequence[str]
) -> None:
    """A course leaves some terms: its sections outside the terms it keeps (`term_ids`) go, and
    its events there stop naming the term (they stay on the course). Runs in the academics
    transaction, so it happens with the change or not at all; the events it publishes go out
    after the commit."""
    section_ids = (ctx.db.scalars(_leaving_sections(ctx, course_id, term_ids))).all()
    delete_sections(ctx, list(section_ids))
    event_ids = (
        ctx.db.scalars(
            select(ScheduleEvent.id).where(
                ScheduleEvent.user_id == ctx.user_id,
                ScheduleEvent.course_id == course_id,
                ScheduleEvent.term_id.is_not(None),
                ScheduleEvent.term_id.not_in(list(term_ids)),
            )
        )
    ).all()
    if event_ids:
        ctx.db.execute(
            update(ScheduleEvent)
            .where(ScheduleEvent.id.in_(list(event_ids)))
            .values(term_id=None, updated_at=ctx.now)
        )
    if section_ids:
        events.publish(
            ctx,
            "schedule.section.deleted",
            {"section_ids": list(section_ids), "course_id": course_id, "program_id": program_id},
        )
    for event_id in event_ids:
        events.publish(
            ctx,
            "schedule.event.updated",
            {"event_id": event_id, "fields": ["term_id"], "program_id": program_id},
        )
    if section_ids or event_ids:
        events.publish(ctx, "calendar.changed", {"program_id": program_id})


TERM_USAGE_KINDS = ("sections", "meetings", "exceptions")
COURSE_USAGE_KINDS = ("sections", "meetings", "exceptions", "events")


def _count(ctx: SyncCtx, query: Select[str]) -> int:
    return ctx.db.scalar(select(func.count()).select_from(query.subquery())) or 0


def course_usage(ctx: SyncCtx, course_ids: list[str]) -> dict[str, int]:
    """What `delete_for_courses` deletes: the courses' sections with their class times and
    changes, and their one-off events."""
    sections = select(ScheduleSection.id).where(
        ScheduleSection.user_id == ctx.user_id, ScheduleSection.course_id.in_(course_ids)
    )
    meetings = select(ScheduleMeeting.id).where(ScheduleMeeting.section_id.in_(sections))
    exceptions = select(ScheduleMeetingException.id).where(
        ScheduleMeetingException.meeting_id.in_(meetings)
    )
    one_off = select(ScheduleEvent.id).where(
        ScheduleEvent.user_id == ctx.user_id, ScheduleEvent.course_id.in_(course_ids)
    )
    counts = [_count(ctx, q) for q in (sections, meetings, exceptions, one_off)]
    return dict(zip(COURSE_USAGE_KINDS, counts, strict=True))


PROGRAM_USAGE_KINDS = ("events",)


def program_usage(ctx: SyncCtx, program_id: str) -> dict[str, int]:
    """The Program's events without a course, which `delete_for_program` deletes too (the
    courses' events are counted by `course_usage`)."""
    events = select(ScheduleEvent.id).where(
        ScheduleEvent.user_id == ctx.user_id,
        ScheduleEvent.program_id == program_id,
        ScheduleEvent.course_id.is_(None),
    )
    return {"events": _count(ctx, events)}


def term_usage(ctx: SyncCtx, course_id: str, kept_term_ids: list[str]) -> dict[str, int]:
    """What `unlink_course_terms` deletes when the course keeps only these terms. Events are
    kept (they stay on the course), so they are not counted."""
    sections = _leaving_sections(ctx, course_id, kept_term_ids)
    meetings = select(ScheduleMeeting.id).where(ScheduleMeeting.section_id.in_(sections))
    exceptions = select(ScheduleMeetingException.id).where(
        ScheduleMeetingException.meeting_id.in_(meetings)
    )
    counts = [
        ctx.db.scalar(select(func.count()).select_from(q.subquery()))
        for q in (sections, meetings, exceptions)
    ]
    return dict(zip(TERM_USAGE_KINDS, (c or 0 for c in counts), strict=True))
