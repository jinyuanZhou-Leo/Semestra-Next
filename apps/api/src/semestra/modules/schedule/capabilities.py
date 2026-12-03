"""Schedule and calendar capabilities (M04 §4)."""

from semestra.core.agent_output import CHANGED
from semestra.core.capability import Http, capability
from semestra.core.context import Ctx
from semestra.core.errors import agent_hints
from semestra.core.labels import owned_row
from semestra.modules.schedule import (
    common,
    event_types,
    feeds,
    meetings,
    one_off,
    sections,
    sources,
)
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleMeeting,
    ScheduleSection,
)
from semestra.modules.schedule.schemas import (
    ConflictList,
    Deleted,
    EventCreateInput,
    EventCreateManyInput,
    EventCreateManyResult,
    EventListInput,
    EventRef,
    EventType,
    EventTypeCreateInput,
    EventTypeList,
    EventTypeOrderInput,
    EventTypeRef,
    EventTypeUpdateInput,
    EventUpdateInput,
    ExceptionRef,
    ExceptionUpsertInput,
    Feed,
    FeedCreateInput,
    FeedRef,
    FeedState,
    FeedUpdateInput,
    Meeting,
    MeetingCreateInput,
    MeetingList,
    MeetingRef,
    MeetingSetEnabledInput,
    MeetingUpdateInput,
    Occurrences,
    OccurrencesInput,
    OneOffEvent,
    OneOffEventList,
    ProgramRef,
    Section,
    SectionCreateManyInput,
    SectionCreateManyResult,
    SectionList,
    SectionListInput,
    SectionRef,
    SectionSaveInput,
    SectionUpdateInput,
    TermRef,
    TermSectionListInput,
    Today,
)

TAGS = ("schedule",)

# What agents get back (M00 §3.6): no colors, import keys or timestamps. A class's meeting id is
# its `ref.id`; `meta.conflicts_with` names other occurrences by `id`.
_OCCURRENCE_FIELDS = (
    "id", "ref", "kind", "title", "start_at", "end_at", "all_day", "course_id", "type_code",
    "location", "status", "meta.original_date", "meta.original_start_at", "meta.week_number",
    "meta.section_code", "meta.instructor", "meta.note", "meta.conflicts_with",
)  # fmt: skip
_EXCEPTION_FIELDS = tuple(
    f"exceptions.{f}"
    for f in (
        "original_date", "kind", "new_date", "new_start_time", "new_end_time", "new_location",
        "note",
    )
)  # fmt: skip
_MEETING_FIELDS = (
    "id", "weekday", "start_time", "end_time", "location", "title", "enabled",
    *_EXCEPTION_FIELDS,
)  # fmt: skip
_SECTION_FIELDS = (
    "id", "term_id", "type_code", "section_code", "instructor", "recurrence", "anchor_week",
    "start_week", "end_week", "skip_breaks", *(f"meetings.{f}" for f in _MEETING_FIELDS),
)  # fmt: skip
_EVENT_FIELDS = (
    "id", "term_id", "course_id", "type_code", "title", "start_at", "end_at", "all_day",
    "location", "note",
)  # fmt: skip


def _occurrences(key: str) -> tuple[str, ...]:
    return tuple(f"{key}.{f}" for f in _OCCURRENCE_FIELDS)


# --- calendar -------------------------------------------------------------------------------


agent_hints(
    {
        "schedule.time_range_invalid": "The end is before the start.",
        "schedule.week_range_invalid": "end_week is before start_week.",
        "schedule.term_not_in_course": "The course is not taught in that term; use one of the "
        "course's term_ids.",
        "schedule.range_too_large": "Ask for at most `max_days` days at a time.",
        "schedule.event_type_in_use": "Sections or events still use this type; move them to "
        "another type first.",
        "schedule.section_exists": "The course already has a section with that code in the term; "
        "add the times to it or use another code.",
    }
)


@capability(
    name="calendar.today.get",
    summary="Today in a Program: classes and events, tasks due in the next 7 days.",
    description="""Prefer this for questions about today ("what do I have today?", "what's due this
week?"). It also says which term week it is. For other days or longer ranges use
calendar.occurrence.list. Times are local to the Program, with their UTC offset.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/today"),
    tags=TAGS,
    agent_core=True,
    agent_output_fields=(
        "day",
        "timezone",
        "week",
        *_occurrences("items"),
        *_occurrences("upcoming"),
        *_occurrences("tasks"),
    ),
)
async def calendar_today(ctx: Ctx, inp: ProgramRef) -> Today:
    return await sources.today(ctx, inp.program_id)


@capability(
    name="calendar.occurrence.list",
    summary="Everything on the calendar in a date range: classes, events and tasks.",
    description="""Use for "when is my class tomorrow?", "what's on next Wednesday?" or a week
overview. Interpret relative days in the Program's time zone and pass dates; `end` is exclusive
and at most 400 days after `start`. A busy term is a large result: narrow it with
course_ids, kinds or a shorter range. Cancelled classes are included with status 'cancelled'.
For today alone prefer calendar.today.get. Each class carries its term week in meta.week_number.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/calendar"),
    tags=TAGS,
    agent_output_fields=("timezone", "start", "end", *_occurrences("items"), "weeks", "breaks"),
)
async def calendar_occurrences(ctx: Ctx, inp: OccurrencesInput) -> Occurrences:
    # The app pages by view; the assistant and MCP clients ask for whole terms.
    wide = ctx.delegated
    max_days = common.EXPORT_MAX_RANGE_DAYS if wide else common.MAX_RANGE_DAYS
    return await sources.occurrences(ctx, inp, max_days=max_days)


# --- event types ----------------------------------------------------------------------------


@capability(
    name="schedule.event_type.list",
    summary="List the class and event types of a Program (LEC, PRA, TUT, OH, ...).",
    description="Use to find valid type codes before creating meetings or events.",
    effect="read",
    http=Http("GET", "/programs/{program_id}/event-types"),
    tags=TAGS,
    agent_output_fields=("items.id", "items.code", "items.name", "items.builtin"),
)
async def event_type_list(ctx: Ctx, inp: ProgramRef) -> EventTypeList:
    return EventTypeList(items=await event_types.list_event_types(ctx, inp.program_id))


@capability(
    name="schedule.event_type.create",
    summary="Add a class or event type to a Program, e.g. LAB for laboratories.",
    description="Use when a schedule needs a type the Program does not have yet.",
    effect="write",
    http=Http("POST", "/programs/{program_id}/event-types"),
    tags=TAGS,
    agent_output_fields=("id", "code", "name"),
)
async def event_type_create(ctx: Ctx, inp: EventTypeCreateInput) -> EventType:
    return await event_types.create_event_type(ctx, inp)


@capability(
    name="schedule.event_type.update",
    record=("event_type_id", owned_row(ScheduleEventType)),
    summary="Rename a custom type, or change the color or icon of any type.",
    description=(
        "Built-in types (LEC, PRA, TUT, OH) keep their name; their color and icon can change."
    ),
    effect="write",
    http=Http("PATCH", "/event-types/{event_type_id}"),
    tags=TAGS,
    agent_output_fields=("id", "code", "name", CHANGED),
)
async def event_type_update(ctx: Ctx, inp: EventTypeUpdateInput) -> EventType:
    return await event_types.update_event_type(ctx, inp)


@capability(
    name="schedule.event_type.delete",
    summary="Delete a custom type that no meeting or event uses.",
    description="Fails with schedule.event_type_in_use while anything uses the type.",
    effect="destructive",
    http=Http("DELETE", "/event-types/{event_type_id}"),
    preview=event_types.preview_event_type_delete,
    tags=TAGS,
)
async def event_type_delete(ctx: Ctx, inp: EventTypeRef) -> Deleted:
    await event_types.delete_event_type(ctx, inp.event_type_id)
    return Deleted()


@capability(
    name="schedule.event_type.reorder",
    summary="Set the display order of a Program's types.",
    description="Types not listed keep their relative order after the listed ones.",
    effect="write",
    expose=("http",),  # only the UI reorders
    http=Http("PUT", "/programs/{program_id}/event-types:order"),
    tags=TAGS,
)
async def event_type_reorder(ctx: Ctx, inp: EventTypeOrderInput) -> EventTypeList:
    return EventTypeList(
        items=await event_types.reorder_event_types(ctx, inp.program_id, inp.event_type_ids)
    )


# --- sections and meetings ------------------------------------------------------------------


@capability(
    name="schedule.section.list",
    summary="List a course's class sections with their weekly times and cancelled or moved dates.",
    description="""Use to see when a course meets each week, or to find a section or meeting id
before changing or cancelling a class. A section (e.g. LEC0101) has one or more weekly times
(meetings) that all run in the section's weeks. Optionally only one term of a year-long course.""",
    effect="read",
    http=Http("GET", "/courses/{course_id}/sections"),
    tags=TAGS,
    agent_output_fields=tuple(f"items.{f}" for f in _SECTION_FIELDS),
)
async def section_list(ctx: Ctx, inp: SectionListInput) -> SectionList:
    return SectionList(items=await sections.list_sections(ctx, inp.course_id, inp.term_id))


@capability(
    name="schedule.section.list_for_term",
    summary="List the class sections of every course in a term.",
    description="For the term timetable; schedule.section.list is per course.",
    effect="read",
    http=Http("GET", "/terms/{term_id}/sections"),
    expose=("http",),
    tags=TAGS,
)
async def section_list_for_term(ctx: Ctx, inp: TermSectionListInput) -> SectionList:
    return SectionList(items=await sections.list_term_sections(ctx, inp.term_id))


@capability(
    name="schedule.section.create_many",
    summary="Add class sections with their weekly (or biweekly) times to a course.",
    description="""Each section runs in one of the course's terms; times are wall-clock times in
the Program's time zone, and all times of a section share its weeks. A section code the course
already has in that term adds the times to that section. Check schedule.conflict.list afterwards
and mention any overlap. For a single extra session (exam, make-up class) use
schedule.event.create_many instead.""",
    effect="write",
    confirm=("sections",),
    http=Http("POST", "/courses/{course_id}/sections:batch"),
    tags=TAGS,
    agent_output_fields=(
        "created_ids",
        "updated_ids",
        "items.id",
        "items.section_code",
        "items.meetings.id",
        "items.meetings.weekday",
        "items.meetings.start_time",
    ),
)
async def section_create_many(ctx: Ctx, inp: SectionCreateManyInput) -> SectionCreateManyResult:
    return await sections.create_sections(ctx, inp.course_id, inp.sections)


@capability(
    name="schedule.section.save",
    summary="Add or edit a section with all its weekly times in one change.",
    description="""The app's section editor: the section's fields and weeks, and its times
updated, added and deleted together. Sem and MCP use schedule.section.update and the
schedule.meeting tools.""",
    effect="write",
    expose=("http",),
    http=Http("PUT", "/courses/{course_id}/sections"),
    tags=TAGS,
)
async def section_save(ctx: Ctx, inp: SectionSaveInput) -> Section:
    return await sections.save_section(ctx, inp)


@capability(
    name="schedule.section.update",
    record=("section_id", owned_row(ScheduleSection)),
    summary="Change a section for the whole term: its code, type, instructor or weeks.",
    description="""The weeks apply to every weekly time of the section. To change one time's
day, hours or room use schedule.meeting.update; to change or cancel a single date use
schedule.exception.upsert.""",
    effect="write",
    http=Http("PATCH", "/sections/{section_id}"),
    tags=TAGS,
    agent_output_fields=("id", "section_code", CHANGED),
)
async def section_update(ctx: Ctx, inp: SectionUpdateInput) -> Section:
    return await sections.update_section(ctx, inp)


@capability(
    name="schedule.section.delete",
    summary="Delete a section with all its weekly times and dates.",
    description="""To hide a section the user does not attend use schedule.meeting.set_enabled
instead; to cancel one class use schedule.exception.upsert.""",
    effect="destructive",
    http=Http("DELETE", "/sections/{section_id}"),
    preview=sections.preview_section_delete,
    tags=TAGS,
)
async def section_delete(ctx: Ctx, inp: SectionRef) -> Deleted:
    await sections.delete_section(ctx, inp.section_id)
    return Deleted()


@capability(
    name="schedule.meeting.create",
    summary="Add a weekly time to a section, e.g. a second lecture day.",
    description="""The time runs in the section's weeks. Check schedule.conflict.list afterwards
and mention any overlap.""",
    effect="write",
    http=Http("POST", "/sections/{section_id}/meetings"),
    tags=TAGS,
    agent_output_fields=("id", "section_id", "weekday", "start_time", "end_time"),
)
async def meeting_create(ctx: Ctx, inp: MeetingCreateInput) -> Meeting:
    return await meetings.create_meeting(ctx, inp)


@capability(
    name="schedule.meeting.update",
    record=("meeting_id", owned_row(ScheduleMeeting)),
    summary="Change one weekly time of a section for the whole term (day, hours, room).",
    description="""Changes every week. The weeks are the section's: schedule.section.update. To
change or cancel a single date use schedule.exception.upsert instead.""",
    effect="write",
    http=Http("PATCH", "/meetings/{meeting_id}"),
    tags=TAGS,
    agent_output_fields=("id", "section_id", CHANGED),
)
async def meeting_update(ctx: Ctx, inp: MeetingUpdateInput) -> Meeting:
    return await meetings.update_meeting(ctx, inp)


@capability(
    name="schedule.meeting.delete",
    summary="Delete one weekly time of a section with all its dates.",
    description="""A section's last time goes with the section. To cancel one class use
schedule.exception.upsert with kind 'cancelled'; to hide a section the user does not attend use
schedule.meeting.set_enabled.""",
    effect="destructive",
    http=Http("DELETE", "/meetings/{meeting_id}"),
    preview=meetings.preview_meeting_delete,
    tags=TAGS,
)
async def meeting_delete(ctx: Ctx, inp: MeetingRef) -> Deleted:
    await meetings.delete_meeting(ctx, inp.meeting_id)
    return Deleted()


@capability(
    name="schedule.meeting.set_enabled",
    summary="Show or hide weekly class times of a course, e.g. keep only the user's tutorial.",
    description="""To hide a whole section, pass all of its meetings. To keep only one section,
pass its meetings with enabled=true and the other sections' meetings as other_meeting_ids.
Disabled meetings stay in the course but are left out of the calendar. Returns only the meetings
whose state changed (empty when they already were as asked).""",
    effect="write",
    http=Http("PUT", "/courses/{course_id}/meetings:enabled"),
    tags=TAGS,
    agent_output_fields=("items.id", "items.section_id", "items.enabled"),
)
async def meeting_set_enabled(ctx: Ctx, inp: MeetingSetEnabledInput) -> MeetingList:
    return MeetingList(
        items=await meetings.set_enabled(
            ctx, inp.course_id, inp.meeting_ids, inp.enabled, inp.other_meeting_ids
        )
    )


@capability(
    name="schedule.exception.upsert",
    summary="Cancel or move one class (one date only).",
    description="""Use for "class is cancelled on Friday" or "Tuesday's lecture moves to room X".
`original_date` must be a date the meeting normally happens on. Prefer this over deleting the
meeting.""",
    effect="write",
    http=Http("PUT", "/meetings/{meeting_id}/exceptions/{original_date}"),
    preview=meetings.preview_exception_upsert,
    tags=TAGS,
    agent_output_fields=("id", "section_id", *_EXCEPTION_FIELDS),
)
async def exception_upsert(ctx: Ctx, inp: ExceptionUpsertInput) -> Meeting:
    return await meetings.upsert_exception(ctx, inp)


@capability(
    name="schedule.exception.delete",
    summary="Undo the cancellation or move of one class.",
    description="""The class happens again as regularly scheduled. Use when a class cancelled or
moved with schedule.exception.upsert takes place after all.""",
    effect="write",
    http=Http("DELETE", "/meetings/{meeting_id}/exceptions/{original_date}"),
    preview=meetings.preview_exception_delete,
    tags=TAGS,
    agent_output_fields=("id", "section_id", *_EXCEPTION_FIELDS),
)
async def exception_delete(ctx: Ctx, inp: ExceptionRef) -> Meeting:
    return await meetings.delete_exception(ctx, inp.meeting_id, inp.original_date)


@capability(
    name="schedule.conflict.list",
    summary="Weekly class times of a term that overlap each other.",
    description="""Use after adding or moving meetings to warn about clashes. Only enabled meetings
that share at least one date count.""",
    effect="read",
    http=Http("GET", "/terms/{term_id}/schedule-conflicts"),
    tags=TAGS,
)
async def schedule_conflicts(ctx: Ctx, inp: TermRef) -> ConflictList:
    return ConflictList(items=await meetings.conflicts(ctx, inp.term_id))


# --- one-off events -------------------------------------------------------------------------


@capability(
    name="schedule.event.list",
    summary="List one-off events (exams, make-up classes, single appointments) of a Program.",
    description="""Optionally only one course's or one term's. For a date range use
calendar.occurrence.list.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/events"),
    tags=TAGS,
    agent_output_fields=tuple(f"items.{f}" for f in _EVENT_FIELDS),
)
async def event_list(ctx: Ctx, inp: EventListInput) -> OneOffEventList:
    return OneOffEventList(items=await one_off.list_events(ctx, inp))


@capability(
    name="schedule.event.get",
    summary="One one-off event.",
    description="Use schedule.event.list or calendar.occurrence.list to find events.",
    effect="read",
    http=Http("GET", "/events/{event_id}"),
    expose=("http",),
    tags=TAGS,
)
async def event_get(ctx: Ctx, inp: EventRef) -> OneOffEvent:
    return await one_off.get_event(ctx, inp.event_id)


@capability(
    name="schedule.event.create",
    summary="Add a one-off event: an exam, make-up class or appointment.",
    description="""A timed event takes start_at and end_at (without an offset they are read in
the Program's time zone); an all-day one (all_day) takes start_date and, for several days,
end_date (the last day). For something that repeats weekly (classes, office hours) use
schedule.meeting.create.""",
    effect="write",
    expose=("http",),  # Sem and MCP use create_many, with one item or more
    http=Http("POST", "/programs/{program_id}/events"),
    tags=TAGS,
)
async def event_create(ctx: Ctx, inp: EventCreateInput) -> OneOffEvent:
    return await one_off.create_event(ctx, inp)


@capability(
    name="schedule.event.create_many",
    summary="Add one or more one-off events: exams, make-up classes, appointments.",
    description="""A timed event takes start_at and end_at (without an offset they are read in
the Program's time zone); an all-day one (all_day) takes start_date and, for several days,
end_date (the last day). For something that repeats weekly (classes, office hours) use
schedule.section.create_many. An item with the
same source_kind and source_ref as an existing event of the Program updates it.""",
    effect="write",
    confirm=("events",),
    http=Http("POST", "/programs/{program_id}/events:batch"),
    tags=TAGS,
    agent_output_fields=("created_ids", "updated_ids", "items.id", "items.title"),
)
async def event_create_many(ctx: Ctx, inp: EventCreateManyInput) -> EventCreateManyResult:
    return await one_off.create_events(ctx, inp.program_id, inp.events)


@capability(
    name="schedule.event.update",
    record=("event_id", owned_row(ScheduleEvent)),
    summary="Change a one-off event.",
    description="""Only the fields that are sent change. Moving only `start_at` keeps a timed
event's duration, moving only `start_date` an all-day event's number of days; making an event
all-day needs start_date, making it timed start_at and end_at. Find the id with
schedule.event.list; a weekly class is changed with schedule.meeting.update or, for one week,
schedule.exception.upsert.""",
    effect="write",
    http=Http("PATCH", "/events/{event_id}"),
    tags=TAGS,
    agent_output_fields=("id", "title", CHANGED),
)
async def event_update(ctx: Ctx, inp: EventUpdateInput) -> OneOffEvent:
    return await one_off.update_event(ctx, inp)


@capability(
    name="schedule.event.delete",
    summary="Delete a one-off event.",
    description="""Irreversible. Find the id with schedule.event.list. A weekly class is not an
event: cancel one week with schedule.exception.upsert, or remove the class time with
schedule.meeting.delete.""",
    effect="destructive",
    http=Http("DELETE", "/events/{event_id}"),
    preview=one_off.preview_event_delete,
    tags=TAGS,
)
async def event_delete(ctx: Ctx, inp: EventRef) -> Deleted:
    await one_off.delete_event(ctx, inp.event_id)
    return Deleted()


# --- feeds ----------------------------------------------------------------------------------


@capability(
    name="schedule.feed.get",
    summary="Get the calendar subscription link (ICS) of a Program.",
    description="One link per Program; None while it is off.",
    effect="read",
    http=Http("GET", "/programs/{program_id}/calendar-feed"),
    expose=("http",),
    tags=TAGS,
)
async def feed_get(ctx: Ctx, inp: ProgramRef) -> FeedState:
    return FeedState(feed=await feeds.get_feed(ctx, inp.program_id))


@capability(
    name="schedule.feed.create",
    summary="Turn on the read-only calendar subscription link (ICS) of a Program.",
    description="Anyone with the link can read the calendar. Returns the existing link if on.",
    effect="write",
    http=Http("POST", "/programs/{program_id}/calendar-feed"),
    expose=("http",),
    tags=TAGS,
)
async def feed_create(ctx: Ctx, inp: FeedCreateInput) -> Feed:
    return await feeds.create_feed(ctx, inp)


@capability(
    name="schedule.feed.update",
    summary="Change what a calendar subscription link contains.",
    description="Subscribed calendars pick up the change on their next refresh.",
    effect="write",
    http=Http("PATCH", "/calendar-feeds/{feed_id}"),
    expose=("http",),
    tags=TAGS,
)
async def feed_update(ctx: Ctx, inp: FeedUpdateInput) -> Feed:
    return await feeds.update_feed(ctx, inp)


@capability(
    name="schedule.feed.reset",
    summary="Give a calendar subscription link a new address.",
    description="Calendars subscribed to the old address stop updating.",
    effect="write",
    http=Http("POST", "/calendar-feeds/{feed_id}/reset"),
    expose=("http",),
    tags=TAGS,
)
async def feed_reset(ctx: Ctx, inp: FeedRef) -> Feed:
    return await feeds.reset_feed(ctx, inp.feed_id)


@capability(
    name="schedule.feed.revoke",
    summary="Turn off the calendar subscription link of a Program.",
    description="Calendars subscribed to it stop updating.",
    effect="write",
    http=Http("DELETE", "/calendar-feeds/{feed_id}"),
    expose=("http",),
    tags=TAGS,
)
async def feed_revoke(ctx: Ctx, inp: FeedRef) -> Feed:
    return await feeds.revoke_feed(ctx, inp.feed_id)
