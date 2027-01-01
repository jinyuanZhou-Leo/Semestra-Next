"""Inputs, outputs and the per-type item data of imports (M08 §2, §5).

Item data are drafts: they may be incomplete (a date that could not be resolved), so the models
here are looser than the target capabilities' inputs. What a target refuses comes back as the
item's `result.error_code` on commit.
"""

from collections.abc import Mapping
from datetime import date, datetime, time
from typing import Annotated, Any, Literal, Self, cast, get_args

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    TypeAdapter,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic_core import PydanticCustomError

from semestra.core.capability import HTTP_ONLY, only_on, only_on_values
from semestra.core.openapi_models import publish_schema
from semestra.core.when import check_clock_time, check_day
from semestra.modules.academics import rules as academics_rules
from semestra.modules.academics.schemas import Credits, Id, Instructor

SourceKind = Literal[
    "ics", "syllabus", "timetable_image", "lms", "lms_announcement", "text", "paste", "agent"
]
# How a session is read, beyond its source kind (`source_meta.only`, what `sources.READ_MODES`
# says each value means); None reads everything the source has.
ReadMode = Literal["course_info", "dates"]
SessionStatus = Literal[
    "extracting",
    "waiting_files",
    "ready",
    "committing",
    "committed",
    "up_to_date",
    "failed",
    "discarded",
]
ItemType = Literal[
    "course",
    "meeting",
    "event",
    "category",
    "assessment",
    "task",
    "course_patch",
    "task_patch",
    "event_patch",
    "assessment_patch",
    "class_change",
]
Decision = Literal["accept", "reject", "pending"]
Confidence = Literal["high", "medium", "low"]
TargetKind = Literal["term_wizard", "term", "course"]
MAX_WAIT_SECONDS = 25

# `item:<id>` (a course item of the same session) or `course:<id>` (an existing course).
CourseRef = Annotated[str, Field(pattern=r"^(item|course):[A-Za-z0-9-]{1,64}$")]
# `term:<id>`; null means the session's target term (in the wizard: the term being created).
TermRef = Annotated[str, Field(pattern=r"^term:[A-Za-z0-9-]{1,64}$")]
# `item:<id>` (a category item) or `key:<key>` (a category of the course by key).
CategoryRef = Annotated[str, Field(pattern=r"^(item:[A-Za-z0-9-]{1,64}|key:[a-z0-9_-]{1,32})$")]
Text200 = Annotated[str, Field(max_length=200)]
Title = Annotated[str, Field(min_length=1, max_length=200)]
Day = date  # `EventData.date` shadows the type inside that class


# --- item data, one model per type ----------------------------------------------------------


HELD = "Set by the app while the user switches the item's kind"
SOURCE_REF = "Where the item came from (a UID, URL or page); repeats with the same value are merged"
COURSE_REF = (
    "`item:<key>` for a course item of this import, or `course:<id>` for an existing course"
)
TERM_REF = "`term:<id>`; leave it out for the import's term"


class CourseData(BaseModel):
    code: Annotated[str, Field(max_length=32)] | None = Field(
        default=None, description="Course code as the school writes it, e.g. CSC108H1"
    )
    title: Title = Field(description="Course name")
    alias: Annotated[str, Field(max_length=40)] | None = Field(
        default=None, description="Short name the user calls it"
    )
    credits: Credits | None = Field(default=None, description="Credits or units")
    instructors: list[Instructor] = Field(
        default_factory=list, max_length=20, description="Instructors"
    )
    description: Annotated[str, Field(max_length=5000)] | None = Field(
        default=None, description="Course description"
    )
    website_url: Annotated[str, Field(max_length=500)] | None = Field(
        default=None, description="Course website"
    )
    planned_terms: Annotated[int, Field(ge=1, le=6)] | None = Field(
        default=None,
        description="How many terms the course runs (2 for a full-year course). Left out: 2 "
        "for a full-year course code such as MAT137Y1, else 1; never fewer than its term_ids",
    )
    term_ids: list[Id] = Field(
        default_factory=list,
        max_length=6,
        description="Existing terms to link it to; empty means the import's term",
    )
    source_ref: Annotated[str, Field(max_length=200)] | None = Field(
        default=None,
        description="The course on the source it came from (an LMS course), the same in every "
        "import of it",
    )
    # ICS imports point their meetings at it instead.
    existing_course_id: Id | None = Field(
        default=None, description="An existing course with the same code, if any"
    )

    @model_validator(mode="after")
    def _planned_terms(self) -> Self:
        """Every course item says how many terms it spans: by its code when no source said, and
        never fewer than the terms it is linked to (as `academics.course.create`)."""
        if self.planned_terms is None:
            by_code = 2 if academics_rules.year_long(self.code) else 1
            self.planned_terms = max(by_code, len(self.term_ids))
        elif self.planned_terms < len(self.term_ids):
            raise PydanticCustomError(
                "planned_terms_below_terms",
                "planned_terms is fewer than the {terms} term_ids",
                {"terms": len(self.term_ids)},
            )
        return self


class FieldChange(BaseModel):
    old: Any = Field(default=None, description="Current value")
    new: Any = Field(default=None, description="Proposed value")
    apply: bool = Field(default=True, description="Whether the change is applied on commit")


PatchField = Literal[
    "code", "title", "credits", "instructors", "description", "website_url", "planned_terms"
]


class CoursePatchData(BaseModel):
    course_id: Id = Field(description="The existing course")
    changes: dict[PatchField, FieldChange] = Field(description="Changed fields by name")


TaskPatchField = Literal["title", "due_date", "due_time", "location"]
AssessmentPatchField = Literal["due_date", "due_time"]
EventPatchField = Literal["title", "date", "start_time", "end_time", "location"]


class TaskPatchData(BaseModel):
    """A to-do an earlier import made, which this one would change (imported again after its
    deadline moved): only the fields that differ, each one can be left out."""

    task_id: Id = Field(description="The existing to-do")
    label: Annotated[str, Field(max_length=200)] = Field(description="Its title as it is now")
    changes: dict[TaskPatchField, FieldChange] = Field(description="Changed fields by name")


class EventPatchData(BaseModel):
    """An event an earlier import made, which this one would change; dates and times are the
    Program's local ones."""

    event_id: Id = Field(description="The existing event")
    label: Annotated[str, Field(max_length=200)] = Field(description="Its title as it is now")
    changes: dict[EventPatchField, FieldChange] = Field(description="Changed fields by name")


class AssessmentPatchData(BaseModel):
    """A new deadline for an assessment of the course, read from an announcement (M09 §4.7)."""

    assessment_id: Id = Field(description="The existing assessment")
    label: Annotated[str, Field(max_length=200)] = Field(description="Its name as it is now")
    changes: dict[AssessmentPatchField, FieldChange] = Field(description="Changed fields by name")


class ClassDay(BaseModel):
    """What one day of a weekly class already says (M04): cancelled, or moved where."""

    kind: Literal["cancelled", "moved"] = Field(description="Cancelled, or moved")
    new_date: Day | None = Field(default=None, description="Moved to this day")
    new_start_time: time | None = Field(default=None, description="Its start then")
    new_end_time: time | None = Field(default=None, description="Its end then")
    new_location: Text200 | None = Field(default=None, description="Its room or place then")


class ClassBefore(BaseModel):
    """A class change's old values: the class's times and place, and what the day already said
    when it was read."""

    start_time: time | None = Field(default=None, description="The class's start time")
    end_time: time | None = Field(default=None, description="The class's end time")
    location: Text200 | None = Field(default=None, description="The class's room or place")
    day: ClassDay | None = Field(
        default=None, description="That day's change when read (null: held as usual)"
    )


class ClassChangeData(BaseModel):
    """One class of a weekly class time cancelled or moved, read from an announcement
    (M09 §4.7); written as a change of that day (M04)."""

    meeting_id: Id = Field(description="The weekly class time")
    label: Annotated[str, Field(max_length=200)] = Field(
        description="The class, as the review shows it ('LEC0101 · Thu')"
    )
    original_date: Day = Field(description="The class day that changes")
    cancelled: bool = Field(default=False, description="No class that day")
    # Moved: the class's new day, times and place (the meeting's own when not sent).
    new_date: Day | None = Field(default=None, description="Moved to this day")
    start_time: time | None = Field(default=None, description="New start time")
    end_time: time | None = Field(default=None, description="New end time")
    location: Text200 | None = Field(default=None, description="New room or place")
    before: ClassBefore = Field(
        default_factory=ClassBefore, description="The old values, as they were read"
    )


class MeetingData(BaseModel):
    course_ref: CourseRef = Field(description=COURSE_REF)
    term_ref: TermRef | None = Field(default=None, description=TERM_REF)
    section_code: Annotated[str, Field(max_length=32)] = Field(
        default="", description="Section, e.g. LEC0101"
    )
    type_code: Annotated[str, Field(min_length=1, max_length=8)] = Field(
        default="LEC", description="Class type code, e.g. LEC, TUT, PRA, OH"
    )
    weekday: Annotated[int, Field(ge=1, le=7)] = Field(description="1 = Monday ... 7 = Sunday")
    start_time: time = Field(description="Local start time")
    end_time: time = Field(description="Local end time")
    recurrence: Literal["weekly", "biweekly"] = Field(default="weekly", description="Repeat")
    # Weeks are resolved from the dates on commit, when the term is known.
    start_week: Annotated[int, Field(ge=1, le=60)] | None = Field(
        default=None, description="First term week; or give first_date"
    )
    end_week: Annotated[int, Field(ge=1, le=60)] | None = Field(
        default=None, description="Last term week; or give last_date"
    )
    first_date: date | None = Field(default=None, description="Date of the first class")
    last_date: date | None = Field(default=None, description="Date of the last class")
    weeks_text: Text200 | None = Field(
        default=None, description="The weeks as the source wrote them, when they are irregular"
    )
    location: Text200 | None = Field(default=None, description="Room or place")
    instructor: Text200 | None = Field(default=None, description="Who teaches this section")
    source_ref: Annotated[str, Field(max_length=500)] | None = Field(
        default=None, description=SOURCE_REF
    )
    # Written as cancellations of the meeting on commit.
    exceptions: list[date] = Field(
        default_factory=list,
        max_length=200,
        description="Dates the class is cancelled; the term's break weeks are skipped anyway",
    )


class EventData(BaseModel):
    course_ref: CourseRef | None = Field(default=None, description=COURSE_REF)
    term_ref: TermRef | None = Field(default=None, description=TERM_REF)
    title: Title = Field(description="Event name")
    date: Day | None = Field(default=None, description="Local date")
    start_time: time | None = Field(default=None, description="Local start time")
    end_time: time | None = Field(default=None, description="Local end time")
    end_date: Day | None = Field(default=None, description="Last day, for events over several days")
    all_day: bool = Field(default=False, description="Whether it has no times")
    type_code: Annotated[str, Field(max_length=8)] | None = Field(
        default=None, description="Event type code of the Program, e.g. EXAM"
    )
    kind: Literal["exam", "deadline", "no_class", "other"] = Field(
        default="other", description="What the event is"
    )
    date_text: Text200 | None = Field(
        default=None, description="The date as the source wrote it, when it could not be resolved"
    )
    location: Text200 | None = Field(default=None, description="Room or place")
    source_ref: Annotated[str, Field(max_length=500)] | None = Field(
        default=None, description=SOURCE_REF
    )


class CategoryData(BaseModel):
    course_ref: CourseRef = Field(description=COURSE_REF)
    name: Title = Field(description="Category name, e.g. Quizzes")
    key: Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,31}$")] | None = Field(
        default=None, description="Short key assessments refer to as `key:<key>`"
    )
    # Only used to check the assessments.
    weight_total: Annotated[float, Field(ge=0, le=100)] | None = Field(
        default=None, description="Weight of the whole category in percent, per the syllabus"
    )


class AssessmentData(BaseModel):
    course_ref: CourseRef = Field(description=COURSE_REF)
    title: Title = Field(description="Assessment name")
    category_ref: CategoryRef | None = Field(
        default=None, description="`item:<key>` for a category item, or `key:<key>`"
    )
    weight: Annotated[float, Field(ge=0, le=100)] | None = Field(
        default=None, description="Weight in percent of the course grade; empty when unknown"
    )
    due_date: date | None = Field(default=None, description="Local due date")
    due_time: time | None = Field(default=None, description="Local due time")
    due_text: Text200 | None = Field(
        default=None, description="The due date as the source wrote it, when it is unresolved"
    )
    note: Annotated[str, Field(max_length=2000)] | None = Field(default=None, description="Note")
    source_ref: Annotated[str, Field(max_length=200)] | None = Field(
        default=None, description=SOURCE_REF
    )
    points_earned: Annotated[float, Field(ge=0, le=100000)] | None = Field(
        default=None, description="Points earned, when the source already has a grade"
    )
    points_possible: Annotated[float, Field(gt=0, le=100000)] | None = Field(
        default=None, description="Points possible, with points_earned"
    )
    dropped: bool = Field(
        default=False,
        description="Not counted in the grade (the source excused it)",
    )
    existing_assessment_id: Id | None = Field(
        default=None,
        description="An assessment of the course made by hand that this item is bound to "
        "instead of being created (an item with a source_ref whose title matches it). Only its "
        "source is set; differing values come later as reviewed updates",
    )
    # Fields of the other kind (M09).
    held: dict[str, Any] | None = Field(default=None, description=HELD, json_schema_extra=HTTP_ONLY)


class TaskData(BaseModel):
    course_ref: CourseRef | None = Field(default=None, description=COURSE_REF)
    title: Title = Field(description="Task title")
    due_date: date | None = Field(default=None, description="Local due date")
    due_time: time | None = Field(default=None, description="Local due time")
    due_text: Text200 | None = Field(
        default=None, description="The due date as the source wrote it, when it is unresolved"
    )
    priority: Literal["none", "low", "medium", "high"] = Field(
        default="none", description="Priority"
    )
    notes: Annotated[str, Field(max_length=2000)] | None = Field(default=None, description="Notes")
    location: Text200 | None = Field(
        default=None,
        description="Where it happens (an exam's room): the to-do's place, and the place of the "
        "event it moves when it is one",
    )
    source_ref: Annotated[str, Field(max_length=500)] | None = Field(
        default=None, description=SOURCE_REF
    )
    # Fields of the other kind (M09).
    held: dict[str, Any] | None = Field(default=None, description=HELD, json_schema_extra=HTTP_ONLY)


# --- outputs --------------------------------------------------------------------------------


class Evidence(BaseModel):
    upload_id: str | None = None
    file_item_id: str | None = Field(default=None, description="M07 file the quote is from")
    page: int | None = None
    quote: Annotated[str, Field(max_length=400)] | None = None


class Issue(BaseModel):
    code: str = Field(description="Error code, e.g. import.date_unresolved")
    params: dict[str, Any] = Field(default_factory=dict)


class SkippedException(BaseModel):
    date: str
    code: str = Field(description="Why it was not written, e.g. schedule.not_a_class_day")


class ItemResult(BaseModel):
    created_id: str | None = None
    updated_id: str | None = None
    # The target already had it (same source or same key); nothing was written.
    reused: bool = False
    error_code: str | None = None
    error_params: dict[str, Any] = Field(default_factory=dict)
    skipped_exceptions: list[SkippedException] = Field(
        default_factory=lambda: [],
        description="Cancelled dates of a meeting that were not written (a break week, a date "
        "outside the meeting's weeks); mention them when reporting the import",
    )


class _ItemBase(BaseModel):
    id: str
    session_id: str
    evidence: dict[str, Evidence]
    confidence: dict[str, Confidence]
    decision: Decision
    issues: list[Issue]
    depends_on: list[str]
    result: ItemResult | None
    position: int

    @model_serializer(mode="wrap")
    def _set_values_only(self, handler: SerializerFunctionWrapHandler):
        # `data` holds the values the draft has, as stored: a field it does not have is left
        # out rather than sent as null. No return type, so the schema stays the draft model's.
        out = handler(self)
        out["data"] = {k: v for k, v in out["data"].items() if v is not None}
        return out


# One output model per item type: `type` says which draft `data` holds (M08 §2), so the generated
# client narrows `data` by `type`. These are the one list of item types: `DATA_MODELS` and every
# per-type table are checked against it.


class CourseItem(_ItemBase):
    type: Literal["course"]
    data: CourseData


class CoursePatchItem(_ItemBase):
    type: Literal["course_patch"]
    data: CoursePatchData


class MeetingItem(_ItemBase):
    type: Literal["meeting"]
    data: MeetingData


class EventItem(_ItemBase):
    type: Literal["event"]
    data: EventData


class CategoryItem(_ItemBase):
    type: Literal["category"]
    data: CategoryData


class AssessmentItem(_ItemBase):
    type: Literal["assessment"]
    data: AssessmentData


class TaskItem(_ItemBase):
    type: Literal["task"]
    data: TaskData


class TaskPatchItem(_ItemBase):
    type: Literal["task_patch"]
    data: TaskPatchData


class EventPatchItem(_ItemBase):
    type: Literal["event_patch"]
    data: EventPatchData


class AssessmentPatchItem(_ItemBase):
    type: Literal["assessment_patch"]
    data: AssessmentPatchData


class ClassChangeItem(_ItemBase):
    type: Literal["class_change"]
    data: ClassChangeData


ImportItem = Annotated[
    CourseItem
    | CoursePatchItem
    | MeetingItem
    | EventItem
    | CategoryItem
    | AssessmentItem
    | TaskItem
    | TaskPatchItem
    | EventPatchItem
    | AssessmentPatchItem
    | ClassChangeItem,
    Field(discriminator="type"),
]
IMPORT_ITEM: TypeAdapter[ImportItem] = TypeAdapter(ImportItem)

ItemData = (
    CourseData
    | CoursePatchData
    | MeetingData
    | EventData
    | CategoryData
    | AssessmentData
    | TaskData
    | TaskPatchData
    | EventPatchData
    | AssessmentPatchData
    | ClassChangeData
)


def _data_models() -> dict[str, type[BaseModel]]:
    models: dict[str, type[BaseModel]] = {}
    for member in get_args(get_args(ImportItem)[0]):
        (type_,) = get_args(member.model_fields["type"].annotation)
        models[type_] = member.model_fields["data"].annotation
    return models


def every_type[T](table: Mapping[str, T], name: str) -> Mapping[str, T]:
    """A per-type table, checked when the module loads to hold every item type and nothing else:
    a new type that one of them misses fails at startup (and in every test), not on a commit."""
    if set(table) != set(get_args(ItemType)):
        missing = sorted(set(get_args(ItemType)) - set(table))
        extra = sorted(set(table) - set(get_args(ItemType)))
        raise TypeError(f"{name}: item types missing {missing}, unknown {extra}")
    return table


# Item type → its draft model, from `ImportItem`.
DATA_MODELS: Mapping[str, type[BaseModel]] = every_type(_data_models(), "ImportItem")
if set(get_args(ItemData)) != set(DATA_MODELS.values()):
    raise TypeError("ItemData: not the draft models of ImportItem")


def draft(type_: str, data: Mapping[str, Any]) -> ItemData:
    """An item's stored draft (`ImportsItem.data`) as its type's model: business code reads its
    fields by name, so a field renamed in the model is a type error, not a silent `None`."""
    return cast(ItemData, DATA_MODELS[type_].model_validate(data))


class SourceRef(BaseModel):
    upload_id: str | None = None
    file_item_id: str | None = None
    filename: str | None = None
    lms_course_id: str | None = None
    # waiting: a course file that is still being processed; reading starts when it is ready.
    status: Literal["pending", "waiting", "extracting", "done", "failed"] = "pending"
    error_code: str | None = None
    warning_code: str | None = Field(
        default=None, description="Read with a caveat, e.g. 'import.ics_truncated'"
    )


class SessionTarget(BaseModel):
    kind: TargetKind = Field(
        description="Where the import goes",
        # The new-term wizard creates the term and its courses itself, before the commit.
        json_schema_extra=only_on_values({"term_wizard": ("http",)}),
    )
    term_id: Id | None = Field(
        default=None,
        description="Term (kind term: without it, the Program's current term; for kind "
        "course, without it, the course's current or next term)",
    )
    course_id: Id | None = Field(default=None, description="Course (kind course)")
    start_date: date | None = Field(
        default=None,
        description="Wizard: first day of the term being created",
        json_schema_extra=HTTP_ONLY,
    )
    end_date: date | None = Field(
        default=None, description="Wizard: last day of that term", json_schema_extra=HTTP_ONLY
    )


class CourseWeights(BaseModel):
    course_ref: str = Field(description="`course:<id>` or `item:<course item id>`")
    total: float = Field(description="Weights of the course's assessments once imported, in %")
    existing: int = Field(description="How many of them are in the gradebook already")
    ok: bool = Field(description="The total is 100")


class CategoryWeights(BaseModel):
    item_id: str = Field(description="The category item")
    expected: float = Field(description="The total the category states, in %")
    total: float = Field(description="What its accepted assessments add up to, in %")
    ok: bool = Field(description="The two agree")


class SessionSummary(BaseModel):
    counts: dict[str, int] = Field(default_factory=dict, description="Items per type")
    accepted: dict[str, int] = Field(default_factory=dict, description="Accepted items per type")
    issues: dict[str, int] = Field(default_factory=dict, description="Open issues per code")
    weights: list[CourseWeights] = Field(
        default_factory=list,
        description="Per course with assessments here: what its weights add up to with them",
    )
    category_weights: list[CategoryWeights] = Field(
        default_factory=list,
        description="Per new category: what its assessments here add up to",
    )
    created: int = 0
    updated: int = 0
    failed: int = 0


class ImportSession(BaseModel):
    id: str
    program_id: str
    source_kind: SourceKind
    target: SessionTarget
    status: SessionStatus
    job_id: str | None
    source_refs: list[SourceRef]
    source_meta: dict[str, Any]
    summary: SessionSummary
    error_code: str | None
    excerpt: str | None = Field(
        default=None, description="The start of a pasted text (text sources), on one line"
    )
    created_at: datetime
    updated_at: datetime
    committed_at: datetime | None


class ImportSessionDetail(ImportSession):
    items: list[ImportItem]
    next_cursor: str | None = Field(
        default=None, description="More items: pass it as `cursor` to imports.session.get"
    )


class ImportSessionPage(BaseModel):
    items: list[ImportSession]
    next_cursor: str | None


class Upload(BaseModel):
    id: str
    filename: str
    mime_type: str
    size_bytes: int


# --- inputs ---------------------------------------------------------------------------------


class PastedPage(BaseModel):
    """The to-do page (a Program's, a term's or a course's) text was pasted on."""

    model_config = ConfigDict(extra="forbid")

    scope: Literal["program", "term", "course"] = Field(description="Which kind of page")
    id: Id = Field(description="The Program, term or course")


class PastedInto(BaseModel):
    """Where text was pasted into a new to-do (source_kind `paste`, M05 §5.1)."""

    model_config = ConfigDict(extra="forbid")

    page: PastedPage | None = Field(
        default=None, description="The to-do page it was pasted on: the app goes back there"
    )
    list_id: Id | None = Field(
        default=None, description="The to-do list it was pasted in: its to-dos are added to it"
    )
    card_id: Id | None = Field(
        default=None, description="The board card it was pasted in: also reviewed there"
    )


class SourceOptions(BaseModel):
    """What the caller chooses about a new session. Anything else in a session's `source_meta`
    is written by the module that created it (M09's course links) and never comes from here."""

    model_config = ConfigDict(extra="forbid")

    only: ReadMode | None = Field(
        default=None,
        description="course_info keeps just the field changes of the target course; dates "
        "(text and syllabus) reads just the deadlines (as to-dos) and dated events",
    )
    keep_files: bool = Field(
        default=True,
        description="false does not save an uploaded syllabus to the course files",
    )
    pasted: PastedInto | None = Field(
        default=None,
        description="Only with source_kind `paste` (the app's to-do list): where the text was "
        "pasted",
        json_schema_extra=HTTP_ONLY,
    )


class SessionCreateInput(BaseModel):
    program_id: Id = Field(description="Program id")
    source_kind: SourceKind = Field(
        description="What the source is; `agent` for items you add yourself with "
        "imports.item.add_many",
        # `paste` is the app's to-do list's own (M05 §5.1) and the LMS module starts its own
        # imports. An MCP client cannot hand over a file, and course files are only read as
        # syllabi.
        json_schema_extra=only_on_values(
            {
                "paste": ("http",),
                "lms": ("http",),
                "lms_announcement": ("http",),
                "ics": ("http", "agent"),
                "timetable_image": ("http", "agent"),
            }
        ),
    )
    target: SessionTarget = Field(description="A term or a course")
    upload_ids: list[Id] = Field(
        default_factory=list,
        max_length=20,
        description="Files uploaded in the app",
        json_schema_extra=HTTP_ONLY,
    )
    file_item_ids: list[Id] = Field(
        default_factory=list, max_length=20, description="Course files, from files.item.list"
    )
    attachment_ids: list[Id] = Field(
        default_factory=list,
        max_length=10,
        description=(
            "Files the user attached to the assistant conversation (the id of an <attachment> "
            "block); the importer reads the original file"
        ),
        json_schema_extra=only_on("http", "agent"),
    )
    text: Annotated[str, Field(max_length=100_000)] | None = Field(
        default=None,
        description="With source_kind `text`: text the user pasted, or the whole text of a "
        "document Semestra cannot get as a file",
    )
    source_meta: SourceOptions = Field(
        default_factory=SourceOptions, description="Options for this import"
    )


class SessionRef(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )


ItemField = Literal[
    "session_id", "type", "data", "evidence", "confidence", "decision", "issues", "depends_on",
    "result", "position",
]  # fmt: skip


class SessionGetInput(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )
    item_ids: list[Id] | None = Field(
        default=None,
        max_length=500,
        description="Only these items (`items[].id` of imports.session.get)",
    )
    types: list[ItemType] | None = Field(default=None, description="Only items of these types")
    fields: list[ItemField] | None = Field(
        default=None,
        description=(
            "Agent/MCP only: return just these fields of each item (and its id); by default "
            "type, data, decision, issues and result"
        ),
    )
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=500)] | None = Field(
        default=None, description="Items per page (agent/MCP default 25; HTTP: all)"
    )
    wait_seconds: Annotated[int, Field(ge=0, le=MAX_WAIT_SECONDS)] = Field(
        default=0,
        description="While the import is still extracting, wait up to this long for it to "
        "finish before answering",
    )


class SessionListInput(BaseModel):
    program_id: Id = Field(description="Program id")
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=100)] = Field(default=50, description="Page size")
    unfinished: bool = Field(
        default=False,
        description="Only imports still being read or waiting for review (extracting, "
        "waiting_files, ready)",
    )


class ItemUpdateInput(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )
    item_id: Id = Field(description="Item id (`items[].id` of imports.session.get)")
    data: dict[str, Any] | None = Field(
        default=None, description="Fields to change; merged into the item's data"
    )
    decision: Decision | None = Field(default=None, description="accept, reject or pending")
    type: Literal["assessment", "task"] | None = Field(
        default=None, description="Turn an assessment item into a task or back"
    )
    confirmed: list[str] | None = Field(
        default=None,
        description="Fields the user checked and kept as read: they are no longer marked uncertain",
    )
    only_touched: bool = Field(
        default=False,
        description="Return only the items this change touched instead of all of them",
        json_schema_extra=HTTP_ONLY,  # agents always get only those
    )


class BulkDecideInput(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )
    decision: Literal["accept", "reject"] = Field(description="Decision to apply")
    types: list[ItemType] | None = Field(default=None, description="Only items of these types")
    issue_codes: list[str] | None = Field(
        default=None, description="Only items with one of these issues"
    )
    item_ids: list[Id] | None = Field(
        default=None, description="Only these items (`items[].id` of imports.session.get)"
    )

    @model_validator(mode="after")
    def _some_filter(self) -> Self:
        # Without a filter every item of the import would change at once.
        if self.types is None and self.issue_codes is None and self.item_ids is None:
            raise PydanticCustomError("filter_required", "Give types, issue_codes or item_ids")
        return self


class BulkDecideResult(BaseModel):
    changed: int
    session: ImportSessionDetail


class NewItem(BaseModel):
    key: Annotated[str, Field(max_length=64)] | None = Field(
        default=None,
        description="Local key; other new items refer to it as `item:<key>` in course_ref",
    )
    type: ItemType = Field(description="Item type")
    data: dict[str, Any] = Field(description="The type's fields")
    evidence: dict[str, Evidence] = Field(default_factory=dict, description="Per-field source")
    confidence: dict[str, Confidence] = Field(default_factory=dict, description="Per-field")
    decision: Decision = Field(default="accept", description="Initial decision")


# --- `imports.item.add_many`: one schema per item type, unknown fields refused ------------------


class _Strict(BaseModel):
    """Fields as callers may send them. The drafts themselves take any date and time: those
    stored before the limits must stay readable."""

    model_config = ConfigDict(extra="forbid")

    @field_validator("*")
    @classmethod
    def _dates_and_times(cls, value: object) -> object:
        for v in cast("list[object]", value) if isinstance(value, list) else (value,):
            if isinstance(v, time):
                check_clock_time(v)
            elif isinstance(v, date):
                check_day(v)
        return value


class CourseFields(CourseData, _Strict):
    pass


class CoursePatchFields(CoursePatchData, _Strict):
    pass


class TaskPatchFields(TaskPatchData, _Strict):
    pass


class EventPatchFields(EventPatchData, _Strict):
    pass


class AssessmentPatchFields(AssessmentPatchData, _Strict):
    pass


class ClassChangeFields(ClassChangeData, _Strict):
    pass


class MeetingFields(MeetingData, _Strict):
    pass


class EventFields(EventData, _Strict):
    pass


class CategoryFields(CategoryData, _Strict):
    pass


class AssessmentFields(AssessmentData, _Strict):
    pass


class TaskFields(TaskData, _Strict):
    pass


# What `imports.item.update` checks a changed item against: the same strict models as add_many.
STRICT_MODELS: Mapping[str, type[BaseModel]] = every_type(
    {
        "course": CourseFields,
        "course_patch": CoursePatchFields,
        "task_patch": TaskPatchFields,
        "event_patch": EventPatchFields,
        "assessment_patch": AssessmentPatchFields,
        "class_change": ClassChangeFields,
        "meeting": MeetingFields,
        "event": EventFields,
        "category": CategoryFields,
        "assessment": AssessmentFields,
        "task": TaskFields,
    },
    "STRICT_MODELS",
)
if any(not issubclass(STRICT_MODELS[t], DATA_MODELS[t]) for t in DATA_MODELS):
    raise TypeError("STRICT_MODELS: each is its type's draft model with unknown fields refused")


class _AddedItem(_Strict):
    key: Annotated[str, Field(pattern=r"^[A-Za-z0-9-]{1,64}$")] | None = Field(
        default=None,
        description="Local key (letters, digits, -); other new items refer to it as "
        "`item:<key>` in course_ref / category_ref",
    )
    confidence: dict[str, Confidence] = Field(
        default_factory=dict, description="Per field; mark guesses low so the user checks them"
    )
    decision: Decision = Field(default="accept", description="Initial decision")


class AddedCourse(_AddedItem):
    type: Literal["course"] = Field(description="A new course")
    data: CourseFields = Field(description="Course fields")


class AddedCoursePatch(_AddedItem):
    type: Literal["course_patch"] = Field(description="Changes to an existing course")
    data: CoursePatchFields = Field(description="Course id and the changed fields")


class AddedMeeting(_AddedItem):
    type: Literal["meeting"] = Field(description="A weekly class time of a course section")
    data: MeetingFields = Field(
        description="weekday 1 = Monday; weeks as start_week/end_week or first_date/last_date; "
        "exceptions = cancelled dates"
    )


class AddedEvent(_AddedItem):
    type: Literal["event"] = Field(description="A one-off calendar event (exam, no class, ...)")
    data: EventFields = Field(description="Event fields")


class AddedCategory(_AddedItem):
    type: Literal["category"] = Field(description="A grading category of a course")
    data: CategoryFields = Field(description="Category fields")


class AddedAssessment(_AddedItem):
    type: Literal["assessment"] = Field(description="A graded assessment of a course")
    data: AssessmentFields = Field(description="weight in percent of the course grade")


class AddedTask(_AddedItem):
    type: Literal["task"] = Field(description="A to-do item")
    data: TaskFields = Field(description="Task fields")


AddedItem = Annotated[
    AddedCourse
    | AddedCoursePatch
    | AddedMeeting
    | AddedEvent
    | AddedCategory
    | AddedAssessment
    | AddedTask,
    Field(discriminator="type"),
]


class ItemsAddInput(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )
    items: list[AddedItem] = Field(
        min_length=1, max_length=500, description="Items to append, each with its type's fields"
    )


class WizardCourse(BaseModel):
    item_id: Id = Field(description="Course item of the session")
    course_id: Id = Field(description="Course the wizard created from it")


class CommitInput(BaseModel):
    session_id: Id = Field(
        description="Import id, from imports.session.create or imports.session.list"
    )
    wizard_courses: list[WizardCourse] | None = Field(
        default=None,
        description="Term wizard: the courses it created from the session's course items",
        json_schema_extra=HTTP_ONLY,
    )
    item_ids: list[Id] | None = Field(
        default=None,
        description="Retry only these items (failed ones, `items[].id` of imports.session.get); "
        "default: all accepted",
    )


class CommitResult(BaseModel):
    session: ImportSessionDetail
    created: int
    updated: int
    failed: int


# The fields the review edits, with their limits, for the front end (`imports/limits.ts`).
for _type, _model in STRICT_MODELS.items():
    publish_schema("Import" + "".join(p.title() for p in _type.split("_")) + "Fields", _model)
