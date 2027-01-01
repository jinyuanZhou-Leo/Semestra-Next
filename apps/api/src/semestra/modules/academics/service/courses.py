"""Courses: create, list, find, update, their terms and delete (M02 §2-§3), and what other
modules register about them (where else their material is, what leaving a term deletes)."""

from collections.abc import Callable, Sequence

from sqlalchemy import delete, select

from semestra.core.context import SyncCtx, is_async
from semestra.core.db import new_id
from semestra.core.errors import AppError, not_found
from semestra.core.events import events
from semestra.core.pagination import cursor_offset
from semestra.modules.academics import rules
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsProgram,
    AcademicsTerm,
)
from semestra.modules.academics.schemas import (
    Course,
    CourseCandidate,
    CourseCandidates,
    CourseFields,
    CourseListInput,
    CoursePage,
    CourseUpdateInput,
    TermUsage,
)
from semestra.modules.academics.service.common import (
    announce_courses_deleting,
    announce_terms_removing,
    apply_fields,
    course_links,
    get_course_row,
    get_program_row,
    get_term_row,
    program_terms,
)
from semestra.modules.academics.service.output import course_out, courses_out
from semestra.modules.academics.service.programs import ensure_subject_color


def validated_terms(
    ctx: SyncCtx, program_id: str, term_ids: Sequence[str], course_id: str | None = None
) -> list[str]:
    """The course's terms in chronological order, after checking the rules of M02 §2."""
    wanted = list(dict.fromkeys(term_ids))
    if not wanted:
        raise AppError("academics.course_requires_term", 422)
    rows = (
        ctx.db.scalars(
            select(AcademicsTerm).where(
                AcademicsTerm.user_id == ctx.user_id, AcademicsTerm.id.in_(wanted)
            )
        )
    ).all()
    if len(rows) != len(wanted):
        raise not_found()
    if any(r.program_id != program_id for r in rows):
        raise AppError(
            "academics.course_terms_cross_program", 422, course_ids=[course_id] if course_id else []
        )
    order = [t.id for t in program_terms(ctx, program_id)]
    return [t for t in order if t in set(wanted)]


def planned_terms(code: str | None, planned: int | None) -> int:
    """The terms a new course spans: as given, else from its code (M02 §2)."""
    if planned is not None:
        return planned
    return 2 if rules.year_long(code) else 1


def create_course(
    ctx: SyncCtx, program: AcademicsProgram, fields: CourseFields, term_ids: Sequence[str]
) -> AcademicsCourse:
    ordered = validated_terms(ctx, program.id, term_ids)
    if fields.planned_terms is not None:
        check_planned(fields.planned_terms, len(ordered))
    subject = (
        fields.subject_code.strip().upper()
        if fields.subject_code is not None
        else rules.parse_subject_code(fields.code)
    )
    ensure_subject_color(program, subject)
    course = AcademicsCourse(
        id=new_id(),
        user_id=ctx.user_id,
        program_id=program.id,
        code=(fields.code or "").strip() or None,
        title=fields.title.strip(),
        alias=(fields.alias or "").strip() or None,
        subject_code=subject,
        color=fields.color.model_dump(mode="json") if fields.color else None,
        credits=fields.credits if fields.credits is not None else program.default_course_credits,
        include_in_gpa=fields.include_in_gpa,
        instructors=[i.model_dump(mode="json") for i in fields.instructors],
        description=fields.description,
        website_url=fields.website_url,
        planned_terms=max(planned_terms(fields.code, fields.planned_terms), len(ordered)),
        sort_order=0,
        created_at=ctx.now,
        updated_at=ctx.now,
    )
    ctx.db.add(course)
    ctx.db.flush()
    ctx.db.add_all(
        AcademicsCourseTerm(course_id=course.id, term_id=t, user_id=ctx.user_id) for t in ordered
    )
    ctx.db.flush()
    data = {"course_id": course.id, "program_id": program.id, "term_ids": ordered}
    # In the transaction, like a Program's: what the course cannot do without (its grading row
    # and categories) is written with it.
    events.publish_in_transaction(ctx, "academics.course.created", data)
    events.publish(ctx, "academics.course.created", data)
    return course


def create_courses(
    ctx: SyncCtx, program_id: str, items: Sequence[tuple[CourseFields, Sequence[str]]]
) -> list[Course]:
    program = get_program_row(ctx, program_id)
    rows = [create_course(ctx, program, fields, term_ids) for fields, term_ids in items]
    return courses_out(ctx, program, rows)


def _default_key(c: AcademicsCourse) -> tuple[int, str, str, str]:
    """The one course order everywhere: sort_order, then code, then title."""
    return (c.sort_order, rules.normalize(c.code) or "~", rules.normalize(c.title), c.id)


def default_order(rows: Sequence[AcademicsCourse]) -> list[AcademicsCourse]:
    return sorted(rows, key=_default_key)


def term_course_ids(ctx: SyncCtx, term_id: str) -> list[str]:
    """Ids of the term's courses, in no particular order."""
    return list(
        ctx.db.scalars(
            select(AcademicsCourseTerm.course_id).where(
                AcademicsCourseTerm.user_id == ctx.user_id, AcademicsCourseTerm.term_id == term_id
            )
        )
    )


def _courses_in_term(ctx: SyncCtx, term_id: str) -> list[AcademicsCourse]:
    """The term's courses in the default order (the same everywhere they are listed)."""
    rows = (
        ctx.db.scalars(
            select(AcademicsCourse)
            .join(AcademicsCourseTerm, AcademicsCourseTerm.course_id == AcademicsCourse.id)
            .where(
                AcademicsCourseTerm.user_id == ctx.user_id, AcademicsCourseTerm.term_id == term_id
            )
        )
    ).all()
    return sorted(rows, key=_default_key)


def program_courses(ctx: SyncCtx, program_id: str, term_id: str | None = None) -> list[Course]:
    """Every course of the Program, or of one of its terms, in the default order and with its
    terms: the one read other modules use for "all the courses" (`list_courses` is the page)."""
    program = get_program_row(ctx, program_id)
    if term_id is not None:
        term = get_term_row(ctx, term_id)
        if term.program_id != program.id:
            raise not_found()
        rows = _courses_in_term(ctx, term.id)
    else:
        rows = sorted(
            (
                ctx.db.scalars(
                    select(AcademicsCourse).where(
                        AcademicsCourse.user_id == ctx.user_id,
                        AcademicsCourse.program_id == program.id,
                    )
                )
            ).all(),
            key=_default_key,
        )
    return courses_out(ctx, program, rows)


def list_courses(ctx: SyncCtx, inp: CourseListInput) -> CoursePage:
    courses = program_courses(ctx, inp.program_id, inp.term_id)
    if inp.subject_code:
        courses = [c for c in courses if c.subject_code == inp.subject_code.strip().upper()]
    if inp.search:
        courses = [c for c in courses if rules.matches(inp.search, c.code, c.title, c.alias)]
    offset = cursor_offset(inp.cursor)
    more = offset + inp.limit < len(courses)
    return CoursePage(
        items=courses[offset : offset + inp.limit],
        next_cursor=str(offset + inp.limit) if more else None,
    )


def find_courses(ctx: SyncCtx, query: str, program_id: str | None, limit: int) -> CourseCandidates:
    program_id = program_id or (ctx.scope.program_id if ctx.scope else None)
    stmt = select(AcademicsCourse).where(AcademicsCourse.user_id == ctx.user_id)
    if program_id is not None:
        get_program_row(ctx, program_id)
        stmt = stmt.where(AcademicsCourse.program_id == program_id)
    rows = (ctx.db.scalars(stmt)).all()
    scored = [(rules.match_score(query, r.code, r.alias, r.title), r) for r in rows]
    best = sorted(
        ((s, r) for s, r in scored if s >= 0.35),
        key=lambda pair: (-pair[0], rules.normalize(pair[1].code), pair[1].id),
    )[:limit]
    links = course_links(ctx, [r.id for _, r in best])
    sources = _sources(ctx, [r.id for _, r in best])
    orders: dict[str, list[str]] = {}
    for _, r in best:
        if r.program_id not in orders:
            orders[r.program_id] = [t.id for t in program_terms(ctx, r.program_id)]
    return CourseCandidates(
        items=[
            CourseCandidate(
                course_id=r.id,
                program_id=r.program_id,
                code=r.code,
                title=r.title,
                alias=r.alias,
                term_ids=[t for t in orders[r.program_id] if t in links.get(r.id, set())],
                score=s,
                sources=sources.get(r.id, []),
            )
            for s, r in best
        ]
    )


# Other modules tell the assistant where else a course's material is (M09: `lms` for a course
# linked to Canvas): course ids in, a source name per course out. academics knows none of them.
CourseSources = Callable[[SyncCtx, list[str]], set[str]]


_course_sources: dict[str, CourseSources] = {}


def register_course_source(name: str, linked: CourseSources) -> None:
    """`linked` returns which of the given courses have material in `name` (synchronous)."""
    if is_async(linked):
        raise TypeError(f"{linked!r}: a course source is synchronous (def taking SyncCtx)")
    _course_sources[name] = linked


# Other modules say what of a course goes when it leaves terms (M04: its sections, class times
# and class changes there), counted by the same rule their `academics.course.terms_removing`
# subscriber deletes by: everything of the course outside the terms it keeps. Each kind has the
# texts `term_usage_<name>_<kind>` and `..._one` in the web app's messages (a test checks).
TermUsageCount = Callable[[SyncCtx, str, list[str]], dict[str, int]]


_term_usage: dict[str, tuple[tuple[str, ...], TermUsageCount]] = {}


def register_term_usage(name: str, kinds: tuple[str, ...], count: TermUsageCount) -> None:
    """`count(ctx, course_id, kept_term_ids)` returns how many of each of `kinds` would go
    (synchronous)."""
    if is_async(count):
        raise TypeError(f"{count!r}: a term usage count is synchronous (def taking SyncCtx)")
    _term_usage[name] = (kinds, count)


# What of a course goes when the course itself is deleted (its sections, assessments, files),
# counted by the same rule their `academics.course.deleting` subscriber deletes by; worded by the
# same texts as term usage (`term_usage_<name>_<kind>`). Confirmation cards list it, so that a
# delete says what it takes with it.
CourseUsageCount = Callable[[SyncCtx, list[str]], dict[str, int]]

_course_usage: dict[str, tuple[tuple[str, ...], CourseUsageCount]] = {}


def register_course_usage(name: str, kinds: tuple[str, ...], count: CourseUsageCount) -> None:
    """`count(ctx, course_ids)` returns how many of each of `kinds` the courses have
    (synchronous)."""
    if is_async(count):
        raise TypeError(f"{count!r}: a course usage count is synchronous (def taking SyncCtx)")
    _course_usage[name] = (kinds, count)


def course_usage(ctx: SyncCtx, course_ids: list[str]) -> list[TermUsage]:
    """What goes with these courses when they are deleted, summed over them."""
    out: list[TermUsage] = []
    if not course_ids:
        return out
    for name, (kinds, count) in sorted(_course_usage.items()):
        counts = count(ctx, course_ids)
        out += [TermUsage(kind=f"{name}.{k}", count=counts[k]) for k in kinds if counts.get(k)]
    return out


# What of a Program goes with it besides its courses (M05: its todos and lists, M12: its
# routines, M04: its events without a course), counted by the same rule their
# `academics.program.deleting` subscriber (or foreign key) deletes by; worded by the same texts.
ProgramUsageCount = Callable[[SyncCtx, str], dict[str, int]]

_program_usage: dict[str, tuple[tuple[str, ...], ProgramUsageCount]] = {}


def register_program_usage(name: str, kinds: tuple[str, ...], count: ProgramUsageCount) -> None:
    """`count(ctx, program_id)` returns how many of each of `kinds` the Program has, not counting
    what its courses hold (`register_course_usage`) (synchronous)."""
    if is_async(count):
        raise TypeError(f"{count!r}: a Program usage count is synchronous (def taking SyncCtx)")
    _program_usage[name] = (kinds, count)


def program_usage(ctx: SyncCtx, program_id: str) -> list[TermUsage]:
    """What goes with the Program when it is deleted, besides its courses and what they hold."""
    out: list[TermUsage] = []
    for name, (kinds, count) in sorted(_program_usage.items()):
        counts = count(ctx, program_id)
        out += [TermUsage(kind=f"{name}.{k}", count=counts[k]) for k in kinds if counts.get(k)]
    return out


def term_usage_kinds() -> list[str]:
    """Every kind a term, course or Program usage can name (each has its texts)."""
    found = {
        f"{name}.{kind}"
        for registry in (_term_usage, _course_usage, _program_usage)
        for name, (kinds, _) in registry.items()
        for kind in kinds
    }
    return sorted(found)


def term_usage(ctx: SyncCtx, course_id: str, kept_term_ids: list[str]) -> list[TermUsage]:
    out: list[TermUsage] = []
    for name, (kinds, count) in sorted(_term_usage.items()):
        counts = count(ctx, course_id, kept_term_ids)
        out += [TermUsage(kind=f"{name}.{k}", count=counts[k]) for k in kinds if counts.get(k)]
    return out


def _sources(ctx: SyncCtx, course_ids: list[str]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for name in sorted(_course_sources):
        for course_id in _course_sources[name](ctx, course_ids):
            out.setdefault(course_id, []).append(name)
    return out


_NULLABLE_COURSE = {"code", "alias", "color", "description", "website_url"}


def update_course(ctx: SyncCtx, inp: CourseUpdateInput) -> Course:
    course = get_course_row(ctx, inp.course_id)
    program = get_program_row(ctx, course.program_id)
    old_code = course.code
    sent = inp.model_fields_set
    if "code" in sent:
        inp.code = (inp.code or "").strip() or None
    if "title" in sent and inp.title is not None:
        inp.title = inp.title.strip()
    if "subject_code" in sent and inp.subject_code is not None:
        inp.subject_code = inp.subject_code.strip().upper()
    if inp.planned_terms is not None:
        count = len((course_links(ctx, [course.id])).get(course.id, set()))
        check_planned(inp.planned_terms, count)
    changed = apply_fields(course, inp, _NULLABLE_COURSE, exclude={"course_id"})
    # A subject that was parsed from the old code follows the new code.
    if (
        "code" in changed
        and "subject_code" not in sent
        and course.subject_code == rules.parse_subject_code(old_code)
    ):
        subject = rules.parse_subject_code(course.code)
        if subject != course.subject_code:
            course.subject_code = subject
            changed.append("subject_code")
    if changed:
        ensure_subject_color(program, course.subject_code)
        course.updated_at = ctx.now
        ctx.db.flush()
        events.publish(
            ctx,
            "academics.course.updated",
            {"course_id": course.id, "program_id": course.program_id, "fields": sorted(changed)},
        )
    return (courses_out(ctx, program, [course]))[0]


def link_terms(ctx: SyncCtx, course: AcademicsCourse, added: set[str], removed: set[str]) -> None:
    if removed:
        ctx.db.execute(
            delete(AcademicsCourseTerm).where(
                AcademicsCourseTerm.course_id == course.id,
                AcademicsCourseTerm.term_id.in_(removed),
            )
        )
    ctx.db.add_all(
        AcademicsCourseTerm(course_id=course.id, term_id=t, user_id=ctx.user_id) for t in added
    )
    ctx.db.flush()
    order = [t.id for t in program_terms(ctx, course.program_id)]
    linked = (course_links(ctx, [course.id])).get(course.id, set())
    course.planned_terms = max(course.planned_terms, len(linked))
    course.updated_at = ctx.now
    term_ids = [t for t in order if t in linked]
    if removed:
        announce_terms_removing(ctx, course.id, course.program_id, term_ids, removed)
    events.publish(
        ctx,
        "academics.course.terms_changed",
        {
            "course_id": course.id,
            "program_id": course.program_id,
            "term_ids": term_ids,
            "added": [t for t in order if t in added],
            "removed": sorted(removed),
        },
    )


def check_planned(planned: int, terms: int) -> None:
    """A course never spans fewer terms than it is in: refused, not quietly raised."""
    if planned < terms:
        raise AppError("academics.planned_terms_below_terms", 422, terms=terms)


def set_course_terms(
    ctx: SyncCtx, course_id: str, term_ids: Sequence[str], planned: int | None = None
) -> Course:
    """The course's terms, and optionally how many it spans in all, in one save (M02 §3).
    Without `planned`, the span stays, or grows to the number of terms when they are more."""
    course = get_course_row(ctx, course_id)
    wanted = set(validated_terms(ctx, course.program_id, term_ids, course.id))
    current = (course_links(ctx, [course.id])).get(course.id, set())
    before = course.planned_terms
    if planned is not None:
        check_planned(planned, len(wanted))
        course.planned_terms = planned
    if wanted != current:
        link_terms(ctx, course, wanted - current, current - wanted)
    elif course.planned_terms != before:
        course.updated_at = ctx.now
        ctx.db.flush()
        events.publish(
            ctx,
            "academics.course.updated",
            {"course_id": course.id, "program_id": course.program_id, "fields": ["planned_terms"]},
        )
    return course_out(ctx, course)


def add_course_terms(ctx: SyncCtx, course_id: str, term_ids: Sequence[str]) -> Course:
    """Only adds terms, so it never deletes: the write-only way to extend a course (a year-long
    course's next term), apart from `set_course_terms`, which may remove."""
    course = get_course_row(ctx, course_id)
    current = (course_links(ctx, [course.id])).get(course.id, set())
    wanted = set(validated_terms(ctx, course.program_id, [*current, *term_ids], course.id))
    if added := wanted - current:
        link_terms(ctx, course, added, set())
    return course_out(ctx, course)


def delete_course(ctx: SyncCtx, course_id: str) -> None:
    course = get_course_row(ctx, course_id)
    announce_courses_deleting(ctx, course.program_id, [course.id])
    ctx.db.delete(course)
    ctx.db.flush()
