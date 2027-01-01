from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

from pydantic import AfterValidator, BaseModel, Field, JsonValue, StringConstraints

from semestra.core.openapi_models import publish_schema
from semestra.core.urls import split_url
from semestra.core.when import Day
from semestra.modules.academics.rules import YEAR_LONG_CODE

PALETTE_SIZE = 12

# Trimmed before the length check, so a name of only spaces is rejected.
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
ShortText = Annotated[str, Field(max_length=200)]
Credits = Annotated[float, Field(ge=0, le=100)]
CreditGoal = Annotated[float, Field(ge=0, le=10_000)]
Id = Annotated[str, Field(min_length=1, max_length=64)]


def _check_timezone(value: str) -> str:
    if value in available_timezones():
        return value
    try:
        ZoneInfo(value)  # aliases such as "UTC" are loadable without being listed
    except ValueError, ZoneInfoNotFoundError:
        raise ValueError("unknown time zone") from None
    return value


Timezone = Annotated[str, Field(min_length=1, max_length=64), AfterValidator(_check_timezone)]


def _check_website(value: str) -> str:
    """A web address: 'example.com/x' becomes 'https://example.com/x'; other schemes fail."""
    value = value.strip()
    if "://" not in value:
        value = f"https://{value}"
    parts = split_url(value)
    if parts is None or parts.scheme.lower() not in ("http", "https") or not parts.netloc:
        raise ValueError("website must be an http(s) address")
    return value


WebsiteUrl = Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_check_website)]


class PaletteColor(BaseModel):
    palette: Annotated[int, Field(ge=1, le=PALETTE_SIZE)] = Field(
        description="Slot 1-12 of the subject palette"
    )


class HexColor(BaseModel):
    hex: Annotated[str, Field(pattern=r"^#[0-9a-fA-F]{6}$")] = Field(
        description="Custom color as #rrggbb"
    )


ColorRef = PaletteColor | HexColor


# --- programs -------------------------------------------------------------------------------


class Program(BaseModel):
    id: str
    name: str
    institution: str | None
    timezone: str
    default_course_credits: float
    credit_requirement: float | None
    subject_colors: dict[str, ColorRef] = Field(description="Color of each subject code")
    sort_order: int
    term_count: int
    course_count: int
    created_at: datetime
    updated_at: datetime


class ProgramList(BaseModel):
    items: list[Program]


class ProgramRef(BaseModel):
    program_id: Id = Field(description="Program id")


class ProgramCreateInput(BaseModel):
    name: Name = Field(description="Program name, e.g. 'BASc Computer Engineering'")
    institution: ShortText | None = Field(default=None, description="School or university")
    timezone: Timezone = Field(description="IANA time zone of the school, e.g. 'America/Toronto'")
    default_course_credits: Credits = Field(
        default=0.5, description="Credits a new course gets when none are given"
    )
    credit_requirement: CreditGoal | None = Field(
        default=None, description="Credits needed to graduate, if known"
    )
    setup: dict[str, JsonValue] = Field(
        default_factory=dict,
        description="Choices of other modules' setup fields (e.g. a GPA scale preset), passed on "
        "to them with the academics.program.created event",
    )


class ProgramUpdateInput(BaseModel):
    """Only the fields that are sent change; `institution` and `credit_requirement` accept null."""

    program_id: Id = Field(description="Program id")
    name: Name | None = Field(default=None, description="Program name")
    institution: ShortText | None = Field(default=None, description="School, or null")
    timezone: Timezone | None = Field(default=None, description="IANA time zone")
    default_course_credits: Credits | None = Field(
        default=None, description="Credits a new course gets"
    )
    credit_requirement: CreditGoal | None = Field(
        default=None, description="Credits needed to graduate, or null"
    )
    sort_order: int | None = Field(default=None, description="Position in the Program switcher")


class SubjectColorInput(BaseModel):
    program_id: Id = Field(description="Program id")
    subject_code: Annotated[str, Field(min_length=1, max_length=32)] = Field(
        description="Subject code such as 'APS'"
    )
    color: ColorRef = Field(description="Palette slot or custom hex color")


class Deleted(BaseModel):
    deleted: Literal[True] = True


# --- terms ----------------------------------------------------------------------------------


class BreakIn(BaseModel):
    id: Id | None = Field(default=None, description="Keep the id when editing an existing break")
    name: Name = Field(description="E.g. 'Reading week'")
    start_date: Day = Field(description="First day of the break")
    end_date: Day = Field(description="Last day of the break")


class Break(BaseModel):
    id: str
    name: str
    start_date: date
    end_date: date


class BreakRef(BaseModel):
    id: str
    name: str


class TermWeek(BaseModel):
    start_date: date = Field(description="First day of the week (user's week start)")
    end_date: date
    number: int | None = Field(description="Week number; null for an uncounted break week")
    break_info: BreakRef | None = Field(description="The break, for a break week")


class Term(BaseModel):
    id: str
    program_id: str
    name: str
    start_date: date
    end_date: date
    breaks: list[Break]
    count_break_weeks: bool
    is_current: bool = Field(description="The term the Program is in now (see academics rules)")
    course_count: int
    this_week: TermWeek | None = Field(description="Today's week, when today is within the term")
    created_at: datetime
    updated_at: datetime


class TermList(BaseModel):
    items: list[Term] = Field(description="Sorted by start date")


class TermRef(BaseModel):
    term_id: Id = Field(description="Term id")


class Instructor(BaseModel):
    name: Name = Field(description="Instructor name")
    email: ShortText | None = Field(default=None, description="Email address")
    role: ShortText | None = Field(default=None, description="E.g. 'Lecturer', 'TA'")


class CourseFields(BaseModel):
    """Fields shared by course creation inputs."""

    code: Annotated[str, Field(max_length=32)] | None = Field(
        default=None, description="Course code such as 'APS105H1'"
    )
    title: Name = Field(description="Course title")
    alias: Annotated[str, Field(max_length=40)] | None = Field(
        default=None, description="Short name shown in navigation"
    )
    subject_code: Annotated[str, Field(max_length=32)] | None = Field(
        default=None, description="Subject; parsed from the code when omitted"
    )
    color: ColorRef | None = Field(default=None, description="Own color; null uses the subject's")
    credits: Credits | None = Field(
        default=None, description="Credits; the Program default when omitted"
    )
    include_in_gpa: bool = Field(default=True, description="Whether the course counts for GPA")
    instructors: list[Instructor] = Field(
        default_factory=list, max_length=20, description="Instructors and TAs"
    )
    description: Annotated[str, Field(max_length=5000)] | None = Field(
        default=None, description="Course description"
    )
    website_url: WebsiteUrl | None = Field(default=None, description="Course website")
    planned_terms: Annotated[int, Field(ge=1, le=6)] | None = Field(
        default=None,
        description="Terms the course spans; 2 for a year-long course. Left out: 2 for a "
        "full-year course code such as MAT137Y1, else 1",
    )


class TermCreateInput(BaseModel):
    program_id: Id = Field(description="Program to add the term to")
    name: Name = Field(description="E.g. 'Fall 2026'")
    start_date: Day = Field(description="First day of the term")
    end_date: Day = Field(description="Last day of the term")
    breaks: list[BreakIn] = Field(
        default_factory=list, max_length=20, description="Reading weeks and holidays"
    )
    count_break_weeks: bool = Field(
        default=False, description="Whether break weeks get a week number"
    )
    courses: list[CourseFields] = Field(
        default_factory=list, max_length=50, description="Courses to create in the new term"
    )
    continue_course_ids: list[Id] = Field(
        default_factory=list,
        max_length=50,
        description="Year-long courses still waiting for a term (planned_terms above their "
        "number of terms) that continue into the new term",
    )


class TermCreateResult(BaseModel):
    term: Term
    course_ids: list[str] = Field(description="Ids of the created courses, in input order")
    continued_course_ids: list[str]


class TermUpdateInput(BaseModel):
    term_id: Id = Field(description="Term id")
    name: Name | None = Field(default=None, description="Term name")
    start_date: Day | None = Field(default=None, description="First day")
    end_date: Day | None = Field(default=None, description="Last day")
    breaks: list[BreakIn] | None = Field(
        default=None, max_length=20, description="Replaces all breaks"
    )
    count_break_weeks: bool | None = Field(
        default=None, description="Whether break weeks get a week number"
    )


class TermCheckInput(BaseModel):
    program_id: Id = Field(description="Program the term is in or goes into")
    name: Name = Field(description="The term's name, as it would be saved")
    start_date: Day = Field(description="First day of the term")
    end_date: Day = Field(description="Last day of the term")
    term_id: Id | None = Field(
        default=None, description="The term being edited, left out of the comparison"
    )


class TermOverlap(BaseModel):
    kind: Literal["overlap"]
    term_id: str = Field(description="The other term")
    term_name: str
    days: int = Field(description="Calendar days both terms cover, ends included")


class TermSameName(BaseModel):
    kind: Literal["same_name"]
    term_id: str = Field(description="The other term")
    term_name: str


TermClash = Annotated[TermOverlap | TermSameName, Field(discriminator="kind")]


class TermCheckResult(BaseModel):
    clashes: list[TermClash] = Field(
        description="How the term meets the Program's other terms, by their dates; a warning "
        "only, the term can be saved anyway"
    )


class TermUsage(BaseModel):
    kind: str = Field(description="What goes, as <module>.<kind>, e.g. schedule.meetings")
    count: int


class CourseTermsPreview(BaseModel):
    removed_term_ids: list[str] = Field(description="Terms the course would leave, in order")
    deleted: list[TermUsage] = Field(
        description="What the course has in those terms, deleted when it leaves them"
    )


class TermDeletePreview(BaseModel):
    deleted_course_count: int = Field(description="Courses only in this term, deleted with it")
    kept_course_count: int = Field(description="Multi-term courses that stay in their other terms")
    deleted_course_ids: list[str]
    kept_course_ids: list[str]
    deleted: list[TermUsage] = Field(
        description="What the kept courses have in this term (Sections, class times...), deleted "
        "with it, as when a course leaves a term"
    )


class TermDeleteResult(BaseModel):
    deleted_course_count: int
    kept_course_count: int


class CalendarInfo(BaseModel):
    term_id: str
    timezone: str
    week_start: Literal[1, 7] = Field(description="1 = Monday, 7 = Sunday")
    weeks: list[TermWeek]
    today: date = Field(description="Today in the Program's time zone")
    today_week: int | None = Field(description="Index into `weeks` of today's week, if in term")


# --- courses --------------------------------------------------------------------------------


class Course(BaseModel):
    id: str
    program_id: str
    code: str | None
    title: str
    alias: str | None
    subject_code: str
    color: ColorRef | None = Field(description="The course's own color, if set")
    resolved_color: str = Field(
        description="Color to display: 'subject-<1..12>' (palette token) or '#rrggbb'"
    )
    subject_color: str = Field(
        description="Color the course shows without its own color (its subject's), same format"
    )
    credits: float
    include_in_gpa: bool
    instructors: list[Instructor]
    description: str | None
    website_url: str | None
    planned_terms: int = Field(
        description="Terms the course spans in all; more than len(term_ids) while terms are "
        "still to be added"
    )
    sort_order: int
    term_ids: list[str] = Field(description="Linked terms in chronological order")
    end_term_id: str = Field(description="The latest linked term; grades count there")
    created_at: datetime
    updated_at: datetime


CourseField = Literal[
    "code",
    "title",
    "alias",
    "subject_code",
    "color",
    "resolved_color",
    "subject_color",
    "credits",
    "include_in_gpa",
    "instructors",
    "description",
    "website_url",
    "planned_terms",
    "sort_order",
    "term_ids",
    "end_term_id",
    "created_at",
    "updated_at",
]


class CourseListInput(BaseModel):
    program_id: Id = Field(description="Program id")
    term_id: Id | None = Field(
        default=None, description="Only courses in this term, in the term's display order"
    )
    subject_code: str | None = Field(default=None, description="Only this subject")
    search: Annotated[str, Field(max_length=100)] | None = Field(
        default=None, description="Fuzzy match on code, title and alias (case and spaces ignored)"
    )
    fields: list[CourseField] | None = Field(
        default=None,
        description="Agent/MCP only: return just these fields of each course (and its id)",
    )
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=500)] = Field(default=200, description="Page size")


class CoursePage(BaseModel):
    items: list[Course]
    next_cursor: str | None


class CourseRef(BaseModel):
    course_id: Id = Field(description="Course id")


class CourseFindInput(BaseModel):
    query: Annotated[str, Field(min_length=1, max_length=100)] = Field(
        description="How the user named the course: a code ('aps 105'), title words or nickname"
    )
    program_id: Id | None = Field(
        default=None, description="Program to search; defaults to the current one, else all"
    )
    limit: Annotated[int, Field(ge=1, le=20)] = Field(default=5, description="Max candidates")


class CourseCandidate(BaseModel):
    course_id: str
    program_id: str
    code: str | None
    title: str
    alias: str | None
    term_ids: list[str]
    score: float = Field(description="Match quality from 0 to 1")
    sources: list[str] = Field(
        default_factory=list,
        description="Where else the course's material is, besides its files here: `lms` when it "
        "is linked to its course on the LMS (Canvas)",
    )


class CourseCandidates(BaseModel):
    items: list[CourseCandidate] = Field(description="Best match first")


class CourseCreateInput(CourseFields):
    program_id: Id = Field(description="Program id")
    term_ids: list[Id] = Field(
        max_length=6, description="Terms the course runs in; two or more for a year-long one"
    )


class CourseCreateItem(CourseFields):
    term_ids: list[Id] = Field(max_length=6, description="Terms the course runs in")


class CourseCreateManyInput(BaseModel):
    program_id: Id = Field(description="Program id")
    courses: list[CourseCreateItem] = Field(
        min_length=1, max_length=100, description="Courses to create"
    )


class CourseList(BaseModel):
    items: list[Course]


class CourseUpdateInput(BaseModel):
    """Only the fields that are sent change; nullable fields accept null."""

    course_id: Id = Field(description="Course id")
    code: Annotated[str, Field(max_length=32)] | None = Field(default=None, description="Code")
    title: Name | None = Field(default=None, description="Title")
    alias: Annotated[str, Field(max_length=40)] | None = Field(default=None, description="Alias")
    subject_code: Annotated[str, Field(max_length=32)] | None = Field(
        default=None, description="Subject code"
    )
    color: ColorRef | None = Field(default=None, description="Own color, or null for the subject's")
    credits: Credits | None = Field(default=None, description="Credits")
    include_in_gpa: bool | None = Field(default=None, description="Counts for GPA")
    instructors: list[Instructor] | None = Field(
        default=None, max_length=20, description="Replaces all instructors"
    )
    description: Annotated[str, Field(max_length=5000)] | None = Field(
        default=None, description="Description"
    )
    website_url: WebsiteUrl | None = Field(default=None, description="Website")
    planned_terms: Annotated[int, Field(ge=1, le=6)] | None = Field(
        default=None,
        description="Terms the course spans in all, counting ones not added yet (2: year-long); "
        "not fewer than the terms it is in. Its terms change with academics.course.set_terms",
    )
    sort_order: int | None = Field(default=None, description="Display position (then code, title)")


class CourseAddTermsInput(BaseModel):
    course_id: Id = Field(description="Course id")
    term_ids: list[Id] = Field(
        min_length=1, max_length=6, description="Terms to add; the course keeps its others"
    )


class CourseSetTermsInput(BaseModel):
    course_id: Id = Field(description="Course id")
    term_ids: list[Id] = Field(
        max_length=6, description="All terms of the course, any of its Program's"
    )
    planned_terms: Annotated[int, Field(ge=1, le=6)] | None = Field(
        default=None,
        description="Terms the course spans in all, counting ones not added yet (2 for a "
        "year-long course whose second term is still to come); not fewer than term_ids. "
        "Left out: unchanged, or the number of term_ids when that is more",
    )


class YearLongCourseCode(BaseModel):
    """The full-year course code rule (`rules.year_long`), for a course typed in the web app:
    upper-cased, without spaces and hyphens, a code matching `code` spans two terms."""

    code: str = Field(pattern=YEAR_LONG_CODE)


publish_schema("YearLongCourseCode", YearLongCourseCode)
