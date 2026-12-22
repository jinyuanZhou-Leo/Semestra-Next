"""Academic structure capabilities (M02 §4)."""

from semestra.core.agent_output import CHANGED
from semestra.core.capability import Http, NoInput, capability
from semestra.core.context import SyncCtx
from semestra.core.errors import agent_hints
from semestra.core.labels import owned_row
from semestra.modules.academics import service
from semestra.modules.academics.models import AcademicsCourse, AcademicsProgram, AcademicsTerm
from semestra.modules.academics.schemas import (
    CalendarInfo,
    Course,
    CourseAddTermsInput,
    CourseCandidates,
    CourseCreateInput,
    CourseCreateManyInput,
    CourseFindInput,
    CourseList,
    CourseListInput,
    CoursePage,
    CourseRef,
    CourseSetTermsInput,
    CourseTermsPreview,
    CourseUpdateInput,
    Deleted,
    Program,
    ProgramCreateInput,
    ProgramList,
    ProgramRef,
    ProgramUpdateInput,
    SubjectColorInput,
    Term,
    TermCheckInput,
    TermCheckResult,
    TermCreateInput,
    TermCreateResult,
    TermDeletePreview,
    TermDeleteResult,
    TermList,
    TermRef,
    TermUpdateInput,
)

TAGS = ("academics",)

# What agents get back (M00 §3.6): no colors, sort keys or timestamps.
_PROGRAM_FIELDS = (
    "id", "name", "institution", "timezone", "default_course_credits", "credit_requirement",
    "term_count", "course_count",
)  # fmt: skip
_TERM_FIELDS = (
    "id", "name", "start_date", "end_date", "breaks", "count_break_weeks", "is_current",
    "course_count", "this_week",
)  # fmt: skip
_COURSE_FIELDS = (
    "id", "code", "title", "alias", "subject_code", "credits", "include_in_gpa", "instructors",
    "description", "website_url", "planned_terms", "term_ids", "end_term_id",
)  # fmt: skip

# --- programs -------------------------------------------------------------------------------


agent_hints(
    {
        "academics.term_date_range_invalid": "start_date is after end_date; swap or fix them.",
        "academics.break_out_of_range": "The named break must start and end within the term's "
        "dates.",
        "academics.breaks_overlap": "The named breaks overlap; make them disjoint or merge them.",
        "academics.course_requires_term": "A course needs at least one term_id.",
        "academics.planned_terms_below_terms": "planned_terms counts the terms the course is in; "
        "send at least that many, or remove terms with academics.course.set_terms first.",
        "academics.course_terms_cross_program": "The course and its terms must belong to the same "
        "Program.",
        "academics.program_last": "The user's only Program cannot be deleted; they can create "
        "another first, or delete their account to remove everything.",
    }
)


@capability(
    name="academics.program.list",
    summary="List the user's Programs (degrees) with their term and course counts.",
    description="""Use to find the Program ids of the user, e.g. before listing terms or courses
when no Program is given. Most users have exactly one Program.""",
    effect="read",
    http=Http("GET", "/programs"),
    tags=TAGS,
    agent_output_fields=tuple(f"items.{f}" for f in _PROGRAM_FIELDS),
)
def program_list(ctx: SyncCtx, inp: NoInput) -> ProgramList:
    return ProgramList(items=service.list_programs(ctx))


@capability(
    name="academics.program.get",
    summary="Get one Program: name, school, time zone, credit defaults and subject colors.",
    description="Use when you need a Program's details such as its time zone or credit goal.",
    effect="read",
    http=Http("GET", "/programs/{program_id}"),
    tags=TAGS,
    agent_output_fields=_PROGRAM_FIELDS,
)
def program_get(ctx: SyncCtx, inp: ProgramRef) -> Program:
    return service.program_out(ctx, service.get_program_row(ctx, inp.program_id))


@capability(
    name="academics.program.create",
    summary="Create a Program (a degree or study plan).",
    description="""Use only when the user explicitly wants a new, separate Program, e.g. a second
degree. Do not use to add a term or a course; use academics.term.create or
academics.course.create_many.""",
    effect="write",
    http=Http("POST", "/programs"),
    tags=TAGS,
    agent_output_fields=("id", "name", "timezone"),
)
def program_create(ctx: SyncCtx, inp: ProgramCreateInput) -> Program:
    return service.create_program(ctx, inp)


@capability(
    name="academics.program.update",
    record=("program_id", owned_row(AcademicsProgram)),
    summary="Change a Program's name, school, time zone or credit settings.",
    description="""Partial update: only the fields that are sent change. Get the Program with
academics.program.get first when you need its current values. Terms and courses are changed with
academics.term.update and academics.course.update.""",
    effect="write",
    http=Http("PATCH", "/programs/{program_id}"),
    tags=TAGS,
    agent_output_fields=("id", "name", CHANGED),
)
def program_update(ctx: SyncCtx, inp: ProgramUpdateInput) -> Program:
    return service.update_program(ctx, inp)


@capability(
    name="academics.program.delete",
    summary="Delete a Program with all of its terms, courses and their data.",
    description="""Irreversible. Use only when the user clearly asks to delete the whole Program.
The user's only Program cannot be deleted.
To remove one term or course use academics.term.delete or academics.course.delete.""",
    effect="destructive",
    http=Http("DELETE", "/programs/{program_id}"),
    preview=service.preview_program_delete,
    tags=TAGS,
)
def program_delete(ctx: SyncCtx, inp: ProgramRef) -> Deleted:
    service.delete_program(ctx, inp.program_id)
    return Deleted()


@capability(
    name="academics.program.set_subject_color",
    summary="Set the color of a subject code (e.g. all 'APS' courses) in a Program.",
    description="""Use when the user wants every course of a subject in another color. To color a
single course differently, use academics.course.update with `color`.""",
    effect="write",
    http=Http("PUT", "/programs/{program_id}/subject-colors/{subject_code}"),
    tags=TAGS,
    agent_output_fields=("id", "name", "subject_colors"),
)
def program_set_subject_color(ctx: SyncCtx, inp: SubjectColorInput) -> Program:
    return service.set_subject_color(ctx, inp.program_id, inp.subject_code, inp.color)


# --- terms ----------------------------------------------------------------------------------


@capability(
    name="academics.term.list",
    summary="List the terms (semesters) of a Program in chronological order.",
    description="""Use to find a term id, or which term is current (`is_current`), before creating
courses or answering questions about a semester.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/terms"),
    tags=TAGS,
    agent_output_fields=tuple(f"items.{f}" for f in _TERM_FIELDS),
)
def term_list(ctx: SyncCtx, inp: ProgramRef) -> TermList:
    return TermList(items=service.list_terms(ctx, inp.program_id))


@capability(
    name="academics.term.get",
    summary="Get one term with its dates and breaks.",
    description="""Use when you need a term's dates, reading weeks or holidays. Find the id with
academics.term.list; for teaching week numbers use academics.term.get_weeks. Changes go through
academics.term.update.""",
    effect="read",
    http=Http("GET", "/terms/{term_id}"),
    tags=TAGS,
    agent_output_fields=_TERM_FIELDS,
)
def term_get(ctx: SyncCtx, inp: TermRef) -> Term:
    return service.term_out(ctx, service.get_term_row(ctx, inp.term_id))


@capability(
    name="academics.term.get_weeks",
    summary="Week numbers of a term: each week's dates, number or break, and today's week.",
    description="""Use to translate between dates and week numbers ("week 6", "reading week"),
e.g. to resolve "the Friday of week 3". Week 1 is the week the term starts in.""",
    effect="read",
    http=Http("GET", "/terms/{term_id}/calendar-info"),
    tags=TAGS,
)
def term_calendar_info(ctx: SyncCtx, inp: TermRef) -> CalendarInfo:
    return service.calendar_info(ctx, inp.term_id)


@capability(
    name="academics.term.check",
    summary="Check a term's name and dates against the Program's other terms.",
    description="""Use before saving a new or changed term to see whether its dates overlap
another term (`overlap`, with the shared `days`) or its name is already used (`same_name`).
Pass `term_id` when editing so the term is not compared with itself. A clash is a
warning only: tell the user, and save anyway if they still want it.""",
    effect="read",
    http=Http("POST", "/programs/{program_id}/terms:check"),
    tags=TAGS,
)
def term_check(ctx: SyncCtx, inp: TermCheckInput) -> TermCheckResult:
    return service.check_term(
        ctx,
        inp.program_id,
        name=inp.name,
        start=inp.start_date,
        end=inp.end_date,
        exclude_id=inp.term_id,
    )


@capability(
    name="academics.term.create",
    summary="Create a term, optionally with its courses, in one step.",
    description="""Use when the user starts a new semester. Check academics.term.list first so the
term does not exist already. `courses` creates courses in the new term; `continue_course_ids`
adds the new term to year-long courses still waiting for a term (`planned_terms` above their
number of terms). Overlapping dates or a repeated name are allowed; academics.term.check shows
them first.""",
    effect="write",
    http=Http("POST", "/programs/{program_id}/terms"),
    tags=TAGS,
    preview=service.preview_term_create,
    agent_output_fields=(
        "term.id",
        "term.name",
        "term.start_date",
        "term.end_date",
        "course_ids",
        "continued_course_ids",
    ),
)
def term_create(ctx: SyncCtx, inp: TermCreateInput) -> TermCreateResult:
    return service.create_term(ctx, inp)


@capability(
    name="academics.term.update",
    record=("term_id", owned_row(AcademicsTerm)),
    summary="Change a term's name, dates, breaks or week numbering.",
    description="""Partial update. `breaks` replaces the whole list; keep the ids of breaks that
stay.""",
    effect="write",
    http=Http("PATCH", "/terms/{term_id}"),
    tags=TAGS,
    preview=service.preview_term_update,
    agent_output_fields=("id", "name", CHANGED),
)
def term_update(ctx: SyncCtx, inp: TermUpdateInput) -> Term:
    return service.update_term(ctx, inp)


@capability(
    name="academics.term.preview_delete",
    summary="What deleting a term would remove: its own courses, and what the year-long courses "
    "it keeps lose in it.",
    description="Use before academics.term.delete to tell the user what will be deleted.",
    effect="read",
    http=Http("GET", "/terms/{term_id}/delete-preview"),
    tags=TAGS,
)
def term_delete_preview(ctx: SyncCtx, inp: TermRef) -> TermDeletePreview:
    return service.delete_preview(ctx, inp.term_id)


@capability(
    name="academics.term.delete",
    summary="Delete a term and the courses that are only in it.",
    description="""Irreversible. Year-long courses that also run in other terms are kept and only
lose this term, with their schedule in it. Show academics.term.preview_delete to the user first.""",
    effect="destructive",
    http=Http("DELETE", "/terms/{term_id}"),
    preview=service.preview_term_delete,
    tags=TAGS,
)
def term_delete(ctx: SyncCtx, inp: TermRef) -> TermDeleteResult:
    return service.delete_term(ctx, inp.term_id)


# --- courses --------------------------------------------------------------------------------


@capability(
    name="academics.course.list",
    summary="List the courses of a Program, optionally of one term, subject or search text.",
    description="""Use to see all courses of a term or Program. To locate one course the user
described in words ("my programming course"), prefer academics.course.find.""",
    effect="read",
    http=Http("GET", "/programs/{program_id}/courses"),
    tags=TAGS,
    agent_default_fields=("code", "title", "alias", "credits", "term_ids"),
)
def course_list(ctx: SyncCtx, inp: CourseListInput) -> CoursePage:
    return service.list_courses(ctx, inp)


@capability(
    name="academics.course.get",
    summary="Get one course with its terms, credits, instructors and resolved color.",
    description="Use when you need the details of a course whose id you know.",
    effect="read",
    http=Http("GET", "/courses/{course_id}"),
    tags=TAGS,
    agent_output_fields=_COURSE_FIELDS,
)
def course_get(ctx: SyncCtx, inp: CourseRef) -> Course:
    return service.course_out(ctx, service.get_course_row(ctx, inp.course_id))


@capability(
    name="academics.course.find",
    summary="Find courses by how the user names them: code, title words or nickname.",
    description="""Use first whenever the user refers to a course in words ("APS 105", "the
programming course", "calc") to get its id. Returns candidates with a score; ask the user when
the top candidates are close. Searches the current Program unless `program_id` is given.
`sources` names where else the course's material is besides its files (`lms`: its course on
the LMS); look there too when the answer is about the course.""",
    effect="read",
    expose=("agent", "mcp"),
    tags=TAGS,
    agent_core=True,
    agent_output_fields=tuple(
        f"items.{f}"
        for f in ("course_id", "code", "title", "alias", "term_ids", "score", "sources")
    ),
)
def course_find(ctx: SyncCtx, inp: CourseFindInput) -> CourseCandidates:
    return service.find_courses(ctx, inp.query, inp.program_id, inp.limit)


@capability(
    name="academics.course.create",
    summary="Add a course to one term, or to several for a year-long course.",
    description="""Use when the user adds a course. Get term ids from academics.term.list.
For a year-long course whose second term does not exist yet, link the current term only and set
`planned_terms` to 2; the term wizard offers to continue it later.""",
    effect="write",
    expose=("http",),  # Sem and MCP use create_many, with one item or more
    http=Http("POST", "/programs/{program_id}/courses"),
    tags=TAGS,
)
def course_create(ctx: SyncCtx, inp: CourseCreateInput) -> Course:
    return (service.create_courses(ctx, inp.program_id, [(inp, inp.term_ids)]))[0]


@capability(
    name="academics.course.create_many",
    summary="Add one or more courses, each to one term or to several (year-long).",
    description="""Use when the user adds courses in the chat, one or several. Get term ids from
academics.term.list. For a year-long course whose second term does not exist yet, link the current
term only and set `planned_terms` to 2; the term wizard offers to continue it later. Courses in a
document (a timetable, a syllabus), pasted as text too, go through imports.session.create.""",
    effect="write",
    confirm=("courses",),
    http=Http("POST", "/programs/{program_id}/courses:batch"),
    tags=TAGS,
    agent_output_fields=("items.id", "items.code", "items.title", "items.term_ids"),
)
def course_create_many(ctx: SyncCtx, inp: CourseCreateManyInput) -> CourseList:
    items = [(c, c.term_ids) for c in inp.courses]
    return CourseList(items=service.create_courses(ctx, inp.program_id, items))


@capability(
    name="academics.course.update",
    record=("course_id", owned_row(AcademicsCourse)),
    summary="Change a course's code, title, alias, credits, color, instructors or other fields.",
    description="""Partial update: only the fields that are sent change. `planned_terms` 2 on a
course in one term makes it year-long, its next term still to come; to move a course to other
terms, use academics.course.set_terms.""",
    effect="write",
    http=Http("PATCH", "/courses/{course_id}"),
    tags=TAGS,
    agent_output_fields=("id", "code", "title", CHANGED),
)
def course_update(ctx: SyncCtx, inp: CourseUpdateInput) -> Course:
    return service.update_course(ctx, inp)


@capability(
    name="academics.course.preview_set_terms",
    summary="What changing a course's terms would delete: its schedule outside kept terms.",
    description="Shown to the user before academics.course.set_terms removes a term.",
    effect="read",
    http=Http("POST", "/courses/{course_id}/terms:preview"),
    expose=("http",),  # Sem and MCP see the same counts on set_terms' confirmation
    tags=TAGS,
)
def course_preview_set_terms(ctx: SyncCtx, inp: CourseSetTermsInput) -> CourseTermsPreview:
    return service.preview_set_terms(ctx, inp)


@capability(
    name="academics.course.add_terms",
    summary="Add terms to a course (e.g. make it year-long); its other terms stay.",
    description="""Adds terms the course also runs in: any terms of its Program. Never deletes
anything; to remove a term use academics.course.set_terms.""",
    effect="write",
    expose=("agent", "mcp"),  # the app's settings save all terms at once with set_terms
    preview=service.preview_course_add_terms,
    tags=TAGS,
    agent_output_fields=("id", "code", "term_ids", "end_term_id"),
)
def course_add_terms(ctx: SyncCtx, inp: CourseAddTermsInput) -> Course:
    return service.add_course_terms(ctx, inp.course_id, inp.term_ids)


@capability(
    name="academics.course.set_terms",
    summary="Replace a course's terms; removing a term deletes its schedule there.",
    description="""Replaces the course's terms: any terms of its Program, at least one. Irreversible
when it removes a term: the course's schedule there (sections, class times, cancellations and
moves) is deleted; the confirmation shows how much. To only add terms, use
academics.course.add_terms; to only mark a course year-long (its next term still to come), use
academics.course.update with `planned_terms`.""",
    # Removing a term deletes, and the gates (Sem's auto-approve, MCP, routines) read the effect;
    # adding alone is `add_terms`, a write, so adding never needs delete permission.
    effect="destructive",
    http=Http("PUT", "/courses/{course_id}/terms"),
    preview=service.preview_course_set_terms,
    tags=TAGS,
    agent_output_fields=("id", "code", "term_ids", "end_term_id"),
)
def course_set_terms(ctx: SyncCtx, inp: CourseSetTermsInput) -> Course:
    return service.set_course_terms(ctx, inp.course_id, inp.term_ids, inp.planned_terms)


@capability(
    name="academics.course.delete",
    summary="Delete a course and all of its data (grades, files, schedule).",
    description="Irreversible. Use only when the user clearly asks to delete the course.",
    effect="destructive",
    http=Http("DELETE", "/courses/{course_id}"),
    preview=service.preview_course_delete,
    tags=TAGS,
)
def course_delete(ctx: SyncCtx, inp: CourseRef) -> Deleted:
    service.delete_course(ctx, inp.course_id)
    return Deleted()
