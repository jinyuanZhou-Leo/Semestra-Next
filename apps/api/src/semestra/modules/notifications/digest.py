"""The daily summary (M18 §4.3): what today holds, by name.

Its title counts today's classes, events and to-dos due; its lines name the first class with its
time and place, the to-dos due today, the exams of the next days and how many to-dos are overdue.
A line with nothing to say is left out, and a day with nothing today and no exam ahead sends
nothing (overdue to-dos alone do not make a summary every morning). An exam is an assessment
in the "exam" category (by its to-do) or a one-off event of type `EXAM`. To-dos the platform
shows handed in are left out (`lms.assignment.hand_in`)."""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from semestra.core.context import Ctx
from semestra.modules.academics.models import AcademicsProgram
from semestra.modules.grading import service as grading
from semestra.modules.notifications import service, texts
from semestra.modules.notifications.sources import CALENDAR
from semestra.modules.schedule.calendar import OccurrenceQuery, collect
from semestra.modules.tasks import service as tasks

# Exams this many days after today are named too.
EXAM_DAYS = 3
EXAM_CATEGORY = "exam"
EXAM_TYPE = "EXAM"
# To-dos due today named before "and N more".
NAMED = 3


@dataclass(frozen=True)
class _Due:
    name: str
    # Local; the end of the day for a to-do with a date only.
    at: datetime
    timed: bool


def _when(locale: str, at: datetime, timed: bool, today: date, time_format: str) -> str:
    day = at.date()
    if day == today:
        label = texts.word(locale, "day_today")
    elif day == today + timedelta(days=1):
        label = texts.word(locale, "day_tomorrow")
    else:
        label = texts.word(locale, f"weekday_{day.isoweekday()}")
    return f"{label} {texts.clock(at, locale, time_format)}" if timed else label


async def message(
    ctx: Ctx, program: AcademicsProgram, locale: str, time_format: str
) -> service.Message | None:
    zone = ZoneInfo(program.timezone)
    local = ctx.now.astimezone(zone)
    today = local.date()
    day_end = datetime.combine(today + timedelta(days=1), time(), tzinfo=zone)
    exams_end = day_end + timedelta(days=EXAM_DAYS)

    # Classes and events still to come today, and exam events up to `EXAM_DAYS` ahead.
    occurrences = [
        o
        for o in await collect(
            ctx,
            OccurrenceQuery(program.id, ctx.now, exams_end),
            CALENDAR,
            ("class", "event"),
        )
        if o.status not in ("cancelled", "done")
    ]
    # All-day classes and events have no time to name and are not counted, as in the reminders.
    classes = [
        o for o in occurrences if o.kind == "class" and o.start_at < day_end and not o.all_day
    ]
    exams: list[_Due] = []
    events = 0
    for o in occurrences:
        if o.kind != "event":
            continue
        if (o.type_code or "").upper() == EXAM_TYPE:
            exams.append(_Due(o.title, o.start_at.astimezone(zone), not o.all_day))
        elif o.start_at < day_end and not o.all_day:
            events += 1

    rows = await tasks.program_rows(
        ctx, program.id, open_only=True, due_to=today + timedelta(days=EXAM_DAYS)
    )
    # Imported here: the LMS sync sends notifications, so the modules import each other.
    from semestra.modules.lms import assignment as lms_assignment

    done = {k for k, v in (await lms_assignment.hand_in(ctx, program.id)).items() if v == "done"}
    rows = [r for r in rows if r.id not in done and r.assessment_id not in done]
    categories = await grading.category_keys(
        ctx, [r.assessment_id for r in rows if r.assessment_id is not None]
    )
    due: list[_Due] = []
    overdue = 0
    for r in rows:
        assert r.due_date is not None
        timed = r.due_time is not None
        at = datetime.combine(r.due_date, r.due_time or time.max, tzinfo=zone)
        past = r.due_date < today or (timed and at < local)
        if r.assessment_id is not None and categories.get(r.assessment_id) == EXAM_CATEGORY:
            # An exam that has taken place waits for its grade; it is not overdue.
            if not past:
                exams.append(_Due(r.title, at, timed))
        elif past:
            overdue += 1
        elif r.due_date == today:
            due.append(_Due(r.title, at, timed))
    due.sort(key=lambda d: (d.at, d.name))
    exams.sort(key=lambda d: (d.at, d.name))

    if not classes and not events and not due and not exams:
        return None
    counts = (("classes", len(classes)), ("events", events), ("tasks", len(due)))
    summary = texts.word(locale, "join").join(texts.count(locale, k, n) for k, n in counts if n)
    title = texts.word(locale, "today_summary", summary=summary) if summary else None

    lines: list[str] = []
    if classes:
        first = classes[0]
        when = texts.clock(first.start_at.astimezone(zone), locale, time_format)
        name = f"{first.title} {first.type_code}" if first.type_code else first.title
        lines.append(
            texts.word(
                locale,
                "first_class",
                details=texts.details(locale, f"{when} {name}", first.location),
            )
        )
    if due:
        lines.append(
            texts.word(
                locale, "due_today", items=texts.listing(locale, [d.name for d in due], NAMED)
            )
        )
    if exams:
        named_exams = [
            texts.word(
                locale,
                "exam_at",
                name=e.name,
                when=_when(locale, e.at, e.timed, today, time_format),
            )
            for e in exams
        ]
        lines.append(
            texts.word(
                locale,
                "exams_one" if len(exams) == 1 else "exams_other",
                items=texts.listing(locale, named_exams, NAMED),
            )
        )
    if overdue:
        lines.append(texts.count(locale, "overdue", overdue))
    return service.Message(
        kind="digest",
        params={
            "title": title or texts.word(locale, "today"),
            "body": "\n".join(lines),
        },
        url=f"/p/{program.id}/today",
        hidden_only=False,
        tag=f"digest:{program.id}",
    )
