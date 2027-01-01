from datetime import date, datetime, time
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from semestra.core.when import ClockTime, Day
from semestra.modules.academics.schemas import Id, Name

# Scores may exceed 100 (bonus marks); weights are shares of the course in percent.
PERCENT_MAX = 1000
Percent = Annotated[float, Field(ge=0, le=PERCENT_MAX)]
Weight = Annotated[float, Field(ge=0, le=100)]
Points = Annotated[float, Field(ge=0, le=100)]
Note = Annotated[str, Field(max_length=2000)]
CategoryKey = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,31}$")]
# A palette slot "subject-<1..12>" or "#rrggbb". Categories saved before 2.x may hold a color name
# (blue, amber, emerald, violet, cyan, rose, slate); those stay valid and map to a slot.
CategoryColor = Annotated[
    str,
    Field(
        pattern=(
            r"^(subject-(1[0-2]|[1-9])|#[0-9a-fA-F]{6}"
            r"|blue|amber|emerald|violet|cyan|rose|slate)$"
        )
    ),
]

ForecastModel = Literal["auto", "simple_minimum_needed"]
YearAttribution = Literal["end_term", "split_evenly"]
Basis = Literal["percentage", "pass_fail"]
GradeStatus = Literal["completed", "in_progress", "passed", "failed"]
# Whether a deadline was missed is the to-do's to say (M05): past due and ungraded is pending.
AssessmentStatus = Literal["graded", "pending"]
SourceKind = Literal["lms", "syllabus", "manual"]


class _Input(BaseModel):
    """What a call sends: a field this module does not take (one it has dropped, `due_at`, or
    a misspelt one) is refused (`common.validation`) rather than silently left out, so a
    client that still sends it learns why its value did not stick."""

    model_config = ConfigDict(extra="forbid")


# --- grading scale --------------------------------------------------------------------------


class ScaleBand(BaseModel):
    min: Annotated[float, Field(ge=0, le=100)] = Field(description="Lowest percentage in the band")
    max: Annotated[float, Field(ge=0, le=100)] = Field(description="Highest percentage in the band")
    points: Points = Field(description="Grade points of the band")
    letter: Annotated[str, Field(max_length=8)] | None = Field(
        default=None, description="Letter grade shown for the band, e.g. 'A-'"
    )


class CategoryTemplate(BaseModel):
    key: CategoryKey = Field(description="Stable key such as 'quiz'; unique in the list")
    name: Name = Field(description="Display name")
    color: CategoryColor = Field(description="'subject-<1..12>' or '#rrggbb'")


class GradingScale(BaseModel):
    program_id: str
    bands: list[ScaleBand] = Field(description="Highest percentage first")
    max_points: float = Field(description="Points of a perfect grade, e.g. 4.0")
    year_course_attribution: YearAttribution = Field(
        description="Which term a year-long course's grade counts in"
    )
    default_forecast_model: ForecastModel
    default_categories: list[CategoryTemplate] = Field(
        description="Categories every new course of the Program starts with"
    )
    hide_grades: bool
    round_before_lookup: bool = Field(
        description="Percentages are rounded to whole numbers (half up) before the band lookup"
    )
    updated_at: datetime


class ScaleUpdateInput(_Input):
    """Only the fields that are sent change; `bands` replaces the whole table."""

    program_id: Id = Field(description="Program id")
    bands: list[ScaleBand] | None = Field(
        default=None,
        max_length=40,
        description="The percentage → points table; must cover 0-100 without overlapping",
    )
    max_points: Annotated[float, Field(gt=0, le=100)] | None = Field(
        default=None, description="Points of a perfect grade"
    )
    year_course_attribution: YearAttribution | None = Field(
        default=None, description="'end_term' counts a year-long course once in its last term"
    )
    default_forecast_model: ForecastModel | None = Field(
        default=None, description="Forecast model new courses start with"
    )
    default_categories: list[CategoryTemplate] | None = Field(
        default=None, max_length=30, description="Category template for new courses"
    )
    hide_grades: bool | None = Field(
        default=None, description="Mask GPA and percentage grades in the interface"
    )
    round_before_lookup: bool | None = Field(
        default=None,
        description="Round percentages to whole numbers before reading the scale (84.6 → 85)",
    )


class ScalePreset(BaseModel):
    id: str = Field(
        description=(
            "Preset id: uoft_4_0, us_4_0, us_4_33, standard_4_0, cn_100, au_7, kr_4_5, custom"
        )
    )
    max_points: float
    bands: list[ScaleBand]


class ScalePresets(BaseModel):
    items: list[ScalePreset]


# --- categories and assessments -------------------------------------------------------------


class AssessmentCategory(BaseModel):
    id: str
    course_id: str
    key: str
    name: str
    color: str
    position: int
    archived: bool


class CategoryList(BaseModel):
    items: list[AssessmentCategory]


class CategoryRef(BaseModel):
    category_id: Id = Field(description="Category id")


class CategoryCreateInput(_Input):
    course_id: Id = Field(description="Course id")
    name: Name = Field(description="Category name, e.g. 'Midterm'")
    color: CategoryColor = Field(default="subject-12", description="'subject-<1..12>' or '#rrggbb'")
    key: CategoryKey | None = Field(
        default=None, description="Stable key; derived from the name when omitted"
    )


class CategoryUpdateInput(_Input):
    category_id: Id = Field(description="Category id")
    name: Name | None = Field(default=None, description="New name")
    color: CategoryColor | None = Field(default=None, description="New color")
    archived: bool | None = Field(
        default=None, description="Archived categories are hidden from pickers"
    )


class CategoryOrderInput(_Input):
    course_id: Id = Field(description="Course id")
    category_ids: list[Id] = Field(max_length=50, description="Category ids in display order")


class Assessment(BaseModel):
    id: str
    course_id: str
    category_id: str | None
    title: str
    due_date: date | None = Field(description="Deadline date in the Program's time zone")
    due_time: time | None = Field(
        description="Deadline time in the Program's time zone; null when only the date is known"
    )
    due_at: datetime | None = Field(
        description="The moment the deadline falls on (UTC), from due_date and due_time in the "
        "Program's time zone (the end of the day without a time)"
    )
    weight: float
    score_percentage: float | None
    points_earned: float | None
    points_possible: float | None
    dropped: bool
    note: str | None
    source_kind: SourceKind | None
    source_ref: str | None
    position: int
    status: AssessmentStatus
    created_at: datetime
    updated_at: datetime


AssessmentField = Literal[
    "course_id",
    "category_id",
    "title",
    "due_at",
    "due_date",
    "due_time",
    "weight",
    "score_percentage",
    "points_earned",
    "points_possible",
    "dropped",
    "note",
    "source_kind",
    "source_ref",
    "position",
    "status",
    "created_at",
    "updated_at",
]


class AssessmentFields(_Input):
    """Fields shared by the creation inputs."""

    title: Name = Field(description="Assessment title, e.g. 'Midterm 1'")
    category_id: Id | None = Field(default=None, description="Category id")
    due_date: Day | None = Field(
        default=None, description="Deadline date in the Program's time zone"
    )
    due_time: ClockTime | None = Field(
        default=None,
        description="Deadline time in the Program's time zone; without it the deadline is the end "
        "of due_date and only the date is shown",
    )
    weight: Weight = Field(default=0, description="Share of the course grade in percent")
    score_percentage: Percent | None = Field(
        default=None, description="Score in percent; leave empty until it is graded"
    )
    points_earned: Annotated[float, Field(ge=0, le=100000)] | None = Field(
        default=None, description="Points earned, e.g. 18 of 20; sets the percentage"
    )
    points_possible: Annotated[float, Field(gt=0, le=100000)] | None = Field(
        default=None, description="Points possible"
    )
    dropped: bool = Field(
        default=False, description="Ignored in every calculation (e.g. lowest quiz dropped)"
    )
    note: Note | None = Field(default=None, description="Free-form note")
    source_kind: SourceKind | None = Field(
        default=None, description="Where an imported item came from; used to skip duplicates"
    )
    source_ref: Annotated[str, Field(max_length=200)] | None = Field(
        default=None, description="Id of the item in its source, used with source_kind"
    )

    @model_validator(mode="after")
    def _source_is_complete(self) -> AssessmentFields:
        if (self.source_kind is None) != (self.source_ref is None):
            raise ValueError("source_kind and source_ref go together")
        return self


class AssessmentCreateInput(AssessmentFields):
    course_id: Id = Field(description="Course id")


class AssessmentCreateManyInput(_Input):
    course_id: Id = Field(description="Course id")
    assessments: list[AssessmentFields] = Field(
        min_length=1, max_length=200, description="Assessments to add"
    )


class SkippedAssessment(BaseModel):
    source_kind: SourceKind
    source_ref: str
    assessment_id: str = Field(description="The existing assessment with this source")


class AssessmentCreateManyResult(BaseModel):
    created: list[Assessment]
    skipped: list[SkippedAssessment] = Field(
        description="Items left out because the course already has one from the same source"
    )


class AssessmentUpdateInput(_Input):
    """Only the fields that are sent change. To record a score send `score_percentage`, or
    `points_earned` with `points_possible`; send null to clear it again."""

    assessment_id: Id = Field(description="Assessment id")
    title: Name | None = Field(default=None, description="Title")
    category_id: Id | None = Field(default=None, description="Category id, or null for none")
    due_date: Day | None = Field(default=None, description="Deadline date, or null to clear")
    due_time: ClockTime | None = Field(
        default=None, description="Deadline time, or null for date only"
    )
    weight: Weight | None = Field(default=None, description="Share of the course in percent")
    score_percentage: Percent | None = Field(default=None, description="Score in percent, or null")
    points_earned: Annotated[float, Field(ge=0, le=100000)] | None = Field(
        default=None, description="Points earned, or null"
    )
    points_possible: Annotated[float, Field(gt=0, le=100000)] | None = Field(
        default=None, description="Points possible, or null"
    )
    dropped: bool | None = Field(default=None, description="Ignored in every calculation")
    note: Note | None = Field(default=None, description="Note, or null to clear")


AssessmentIds = Annotated[list[Id], Field(min_length=1, max_length=200)]


class AssessmentUpdateManyInput(_Input):
    """The same change for several assessments of one course; only the fields sent change."""

    course_id: Id = Field(description="Course id")
    assessment_ids: AssessmentIds = Field(description="Assessments of this course to change")
    category_id: Id | None = Field(default=None, description="Category id, or null for none")
    weight: Weight | None = Field(default=None, description="Each one's share of the course")
    total_weight: Annotated[float, Field(ge=0, le=100, multiple_of=0.01)] | None = Field(
        default=None,
        description="The shares of the ones that count (not dropped) together, split evenly "
        "among them to 0.01 so they add up exactly; dropped ones keep theirs. Instead of `weight`",
    )
    dropped: bool | None = Field(default=None, description="Ignored in every calculation")

    @model_validator(mode="after")
    def _one_weight(self) -> AssessmentUpdateManyInput:
        if {"weight", "total_weight"} <= self.model_fields_set:
            raise ValueError("send weight or total_weight, not both")
        return self


class AssessmentUpdateManyResult(BaseModel):
    updated: list[Assessment]


class AssessmentDeleteManyInput(_Input):
    course_id: Id = Field(description="Course id")
    assessment_ids: AssessmentIds = Field(description="Assessments of this course to delete")


class AssessmentListInput(_Input):
    course_id: Id = Field(description="Course id")
    status: AssessmentStatus | None = Field(
        default=None, description="graded, or pending (no score yet)"
    )
    fields: list[AssessmentField] | None = Field(
        default=None,
        description="Agent/MCP only: return just these fields of each assessment (and its id)",
    )
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=500)] = Field(default=200, description="Page size")


class AssessmentPage(BaseModel):
    items: list[Assessment]
    next_cursor: str | None


class UpcomingInput(_Input):
    program_id: Id = Field(description="Program id")
    term_id: Id | None = Field(default=None, description="Only the courses of this term")
    course_id: Id | None = Field(default=None, description="Only this course")
    limit: Annotated[int, Field(ge=1, le=50)] = Field(default=10, description="Max assessments")


class UpcomingAssessments(BaseModel):
    items: list[Assessment] = Field(description="Ungraded, with a deadline, soonest first")


class AssessmentRef(BaseModel):
    assessment_id: Id = Field(description="Assessment id")


class AssessmentFindInput(_Input):
    query: Annotated[str, Field(min_length=1, max_length=100)] = Field(
        description="How the user named it: 'Lab 3', 'midterm', 'assignment 2'"
    )
    course_id: Id | None = Field(
        default=None,
        description="Search only this course; otherwise the whole Program, the current term's "
        "courses first",
    )
    program_id: Id | None = Field(
        default=None, description="Program to search when no course is given"
    )
    limit: Annotated[int, Field(ge=1, le=20)] = Field(default=5, description="Max candidates")


class AssessmentCandidate(BaseModel):
    id: str
    course_id: str
    course_code: str | None
    course_title: str
    in_current_term: bool = Field(description="The course runs in the current term")
    title: str
    category_id: str | None
    category_name: str | None
    due_date: date | None = Field(description="Deadline date in the Program's time zone")
    due_time: time | None = Field(description="Deadline time; null when only the date is set")
    due_at: datetime | None = Field(
        description="The deadline's moment (the end of due_date without a time), for sorting"
    )
    weight: float
    score_percentage: float | None
    score: float = Field(description="Match quality from 0 to 1")


class AssessmentCandidates(BaseModel):
    items: list[AssessmentCandidate] = Field(description="Best match first")


# --- course result and gradebook ------------------------------------------------------------


class CourseResult(BaseModel):
    course_id: str
    basis: Basis
    final_override_percentage: float | None
    pass_fail_result: Literal["pass", "fail"] | None
    pass_threshold: float | None = Field(
        description="Pass/fail: lowest percentage that passes; null follows the scale"
    )
    target_points: float | None = Field(description="Chosen goal; the scale's top points if null")
    forecast_model: ForecastModel
    updated_at: datetime


class CourseResultUpdateInput(_Input):
    """Only the fields that are sent change; nullable fields accept null."""

    course_id: Id = Field(description="Course id")
    basis: Basis | None = Field(default=None, description="'pass_fail' courses have no GPA")
    final_override_percentage: Percent | None = Field(
        default=None,
        description="Final grade of a percentage course once known; wins over the calculated "
        "one. Null clears",
    )
    pass_fail_result: Literal["pass", "fail"] | None = Field(
        default=None,
        description="Final result of a pass/fail course once known; null follows its gradebook",
    )
    pass_threshold: Percent | None = Field(
        default=None,
        description="Lowest percentage that passes a pass/fail course; null follows the scale",
    )
    target_points: Points | None = Field(
        default=None,
        description="Goal of a percentage course in grade points, or null for the scale's maximum",
    )
    forecast_model: ForecastModel | None = Field(default=None, description="Forecast model")


class CategorySummary(BaseModel):
    """One category's share of the course, from its counted (not dropped) assessments."""

    category_id: str | None = Field(description="Null holds the assessments without a category")
    weight: float
    graded_weight: float = Field(description="Weight that has a score")
    average: float | None = Field(description="Weighted average of the scores")
    contribution: float = Field(description="Percentage points the scores add to the grade")


class GradebookSummary(BaseModel):
    """Every figure of M03 §3 for one course; null where it cannot be calculated."""

    status: GradeStatus
    weight_total: float
    weight_gap: float = Field(description="100 - weight_total; positive means weight is missing")
    weights_ok: bool = Field(description="False: the weights do not add up to 100, so no figures")
    graded_count: int
    remaining_count: int
    graded_weight: float
    remaining_weight: float
    locked_contribution: float | None = Field(
        description="The final grade if everything still to come scored 0"
    )
    current_percentage: float | None = Field(description="Weighted average of the graded items")
    current_points: float | None
    current_letter: str | None
    final_percentage: float | None = Field(
        description="Official or fully calculated final grade, null while the course is running"
    )
    final_points: float | None
    final_letter: str | None
    final_source: Literal["override", "computed"] | None
    overridden: bool
    forecast_percentage: float | None = Field(description="Predicted final grade ('auto' model)")
    forecast_points: float | None
    forecast_letter: str | None
    predictions: dict[str, float] = Field(description="Predicted score per ungraded assessment id")
    missing_history_category_ids: list[str | None] = Field(
        description="Categories of ungraded items predicted from the course average"
    )
    target_points: float
    target_percentage: float | None = Field(description="Lowest percentage reaching the target")
    required_average: float | None = Field(
        description="Average the remaining items need to reach the target"
    )
    reachable: bool | None = Field(description="False when the target needs more than 100%")
    pass_threshold: float | None = Field(
        description="Pass/fail course: lowest percentage that passes; else null"
    )
    forecast_passes: bool | None = Field(
        description="Pass/fail course: whether the final, else forecast, percentage passes"
    )
    categories: list[CategorySummary] = Field(
        description="Per category; in a simulation assumed scores count as scores"
    )


class GradingScaleInfo(BaseModel):
    max_points: float
    hide_grades: bool
    round_before_lookup: bool
    pass_line: float = Field(
        description="Where the scale starts giving grade points: a pass/fail course's pass line "
        "while it has none of its own"
    )


class Gradebook(BaseModel):
    course_id: str
    program_id: str
    finished: bool = Field(
        description="The final grade or result is known, or every term of the course is over: "
        "nothing is left to forecast or plan"
    )
    include_in_gpa: bool = Field(description="The course counts for GPA (a course setting)")
    scale: GradingScaleInfo
    result: CourseResult
    categories: list[AssessmentCategory]
    assessments: list[Assessment]
    summary: GradebookSummary


class GradeTarget(BaseModel):
    kind: Literal["points", "percentage"] = Field(description="What `value` is measured in")
    value: Annotated[float, Field(ge=0, le=1000)] = Field(description="Target value")


class IgnoredScore(BaseModel):
    id: str
    reason: Literal["graded", "unknown"] = Field(
        description="graded: it already has a real score; unknown: not an assessment of this course"
    )


class SimulatedGradebook(GradebookSummary):
    ignored: list[IgnoredScore] = Field(description="Assumed scores that were not used")


class SimulateCourseInput(_Input):
    course_id: Id = Field(description="Course id")
    scores: dict[str, Percent] = Field(
        default_factory=dict,
        description="Assumed score in percent per ungraded assessment id; nothing is saved",
    )
    target: GradeTarget | None = Field(
        default=None,
        description="Goal; the course's own target when omitted. A pass/fail course aims at its "
        "pass line and takes none",
    )


class SuggestInput(_Input):
    course_id: Id = Field(description="Course id")
    target: GradeTarget | None = Field(
        default=None,
        description="Goal; the course's own target when omitted. A pass/fail course aims at its "
        "pass line and takes none",
    )


class SuggestedScore(BaseModel):
    assessment_id: str
    score: float


class ScoreSuggestion(BaseModel):
    items: list[SuggestedScore]
    target_percentage: float | None
    resulting_percentage: float
    reachable: bool


# --- term and Program summaries -------------------------------------------------------------


class CourseGrade(BaseModel):
    """A course's effective grade as the summaries count it."""

    course_id: str
    code: str | None
    title: str
    alias: str | None
    credits: float
    include_in_gpa: bool
    basis: Basis
    status: GradeStatus
    percentage: float | None
    current_percentage: float | None
    points: float | None
    letter: str | None
    counts_in_gpa: bool
    year_long: bool
    attributed_credits: float | None = Field(
        description="Credits that land in the requested term (term summaries only)"
    )


class TermSummaryInput(_Input):
    term_id: Id = Field(description="Term id")
    include_in_progress: bool | None = Field(
        default=None,
        description="Count the current average of unfinished courses; "
        "omitted follows the Program setting (grading.count_in_progress)",
    )


class ProgramSummaryInput(_Input):
    program_id: Id = Field(description="Program id")
    include_in_progress: bool = Field(
        default=False, description="Count the current average of unfinished courses"
    )


class TermGrades(BaseModel):
    term_id: str
    ended: bool = Field(description="The term is over")
    max_points: float
    hide_grades: bool
    gpa: float | None
    average_percentage: float | None
    credits_counted: float = Field(description="Credits behind the GPA")
    credits_total: float = Field(description="Credits of all courses landing in the term")
    credits_earned: float
    excluded_count: int = Field(
        description="Finished courses outside the GPA (pass/fail, not counted, no credits)"
    )
    in_progress_count: int = Field(description="Courses still waiting for their grade")
    courses: list[CourseGrade]


class TermSimulateInput(_Input):
    term_id: Id = Field(description="Term id")
    scores: dict[str, Percent] = Field(
        default_factory=dict,
        description="Assumed final percentage per unfinished course id; nothing is saved",
    )
    target_gpa: Points | None = Field(default=None, description="Term GPA to aim for")
    include_in_progress: bool | None = Field(
        default=None,
        description="Count the current average of unfinished courses; "
        "omitted follows the Program setting (grading.count_in_progress)",
    )


class IgnoredCourseScore(BaseModel):
    id: str
    reason: Literal["finished", "unknown"] = Field(
        description="finished: the course already has its final grade (or is not graded by "
        "percentage); unknown: not a course of this term that counts towards its GPA"
    )


class TermGradeSimulation(BaseModel):
    term_id: str
    gpa: float | None
    average_percentage: float | None
    credits_counted: float
    target_gpa: float | None
    gap: float | None = Field(description="target - simulated GPA; positive means short")
    max_possible_gpa: float | None
    reachable: bool | None
    required_percentage: float | None = Field(
        description="One average for the courses left blank that reaches the target"
    )
    ignored: list[IgnoredCourseScore] = Field(description="Assumed percentages that were not used")


class TermGradePoint(BaseModel):
    term_id: str
    name: str
    start_date: date
    gpa: float | None
    cumulative_gpa: float | None
    credits_counted: float
    cumulative_credits: float


class ProgramGrades(BaseModel):
    program_id: str
    max_points: float
    hide_grades: bool
    gpa: float | None
    average_percentage: float | None
    credits_counted: float
    credits_earned: float
    credits_required: float | None
    progress: float | None = Field(description="credits_earned / credits_required, 0-1")
    graded_course_count: int
    term_count: int
    terms: list[TermGradePoint] = Field(description="Chronological, for charts")


class CourseGrades(BaseModel):
    program_id: str
    max_points: float
    hide_grades: bool
    items: list[CourseGrade]
