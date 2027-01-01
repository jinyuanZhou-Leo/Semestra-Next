"""Inputs and outputs of the capabilities (M09 §5)."""

from datetime import datetime
from typing import Annotated, Any, Literal, Self

from pydantic import BaseModel, BeforeValidator, Field, SecretStr, computed_field, model_validator

from semestra.core.capability import HTTP_ONLY
from semestra.core.when import ClockTime, Day
from semestra.modules.academics.schemas import Id
from semestra.modules.lms.rules import (
    AssignmentState,
    DueState,
    ImportAction,
    Mark,
    SubmissionStatus,
    assignment_state,
    marks,
)
from semestra.modules.lms.schemas.dto import (
    Assignment,
    Attachment,
    ConnectionSummary,
    CourseTotal,
    FileMeta,
    Html,
    LmsCourse,
    LmsFeature,
    LockText,
    Module,
    ModuleItem,
    NavTab,
    PageSummary,
    Quiz,
    SubmissionDetail,
    WebUrl,
)
from semestra.modules.tasks.schemas import Location, Priority, Repeat, Title

ExternalId = Annotated[str, Field(min_length=1, max_length=200)]


def _ref_id(kind: str) -> BeforeValidator:
    """Takes an item's ref (`assignment:12`, M09 §8) as well as its bare external id."""
    return BeforeValidator(lambda v: v.removeprefix(f"{kind}:") if isinstance(v, str) else v)


AssignmentId = Annotated[ExternalId, _ref_id("assignment")]
FileId = Annotated[ExternalId, _ref_id("file")]
AnnouncementId = Annotated[ExternalId, _ref_id("announcement")]

# --- providers ------------------------------------------------------------------------------


class ProviderInfo(BaseModel):
    kind: str
    display_name: str
    features: list[LmsFeature]
    config_schema: dict[str, Any] = Field(description="JSON schema of `config`")
    credentials_schema: dict[str, Any] = Field(description="JSON schema of `credentials`")
    sign_in: bool = Field(
        default=False,
        description="Connections can be made by signing in on the platform's page (this server)",
    )


class ProviderList(BaseModel):
    items: list[ProviderInfo]


class SignInStartInput(BaseModel):
    provider: Annotated[str, Field(max_length=32)] = Field(description="Provider kind: canvas")
    config: dict[str, Any] = Field(description="Provider settings, e.g. {base_url}")


class SignInStart(BaseModel):
    authorize_url: str = Field(description="Open in the user's browser to sign in")


SignInPasted = Annotated[SecretStr, Field(min_length=1, max_length=4000)]


# --- connections ----------------------------------------------------------------------------

ConnectionStatus = Literal["connected", "error"]


class Connection(BaseModel):
    id: str
    provider: str
    display_name: str
    config: dict[str, Any] = Field(description="Non-secret settings, e.g. {base_url}")
    credentials_hint: dict[str, str] = Field(description="Masked credentials, never the values")
    has_credentials: bool = Field(description="False after a data import: enter them again")
    account_name: str | None
    status: ConnectionStatus
    last_checked_at: datetime | None
    last_error_code: str | None
    program_ids: list[str] = Field(description="Programs bound to this connection")
    link_count: int = Field(description="Courses linked through this connection")
    created_at: datetime
    updated_at: datetime


class ConnectionList(BaseModel):
    items: list[Connection]


DisplayName = Annotated[str, Field(min_length=1, max_length=80)]


class ConnectionCreateInput(BaseModel):
    provider: Annotated[str, Field(max_length=32)] = Field(description="Provider kind: canvas")
    display_name: DisplayName | None = Field(
        default=None, description="Name shown in the app; defaults to the instance name"
    )
    config: dict[str, Any] = Field(description="Provider settings, e.g. {base_url}")
    credentials: dict[str, SecretStr] = Field(
        default_factory=dict,
        description="Provider credentials, e.g. {access_token}; stored encrypted",
    )
    sign_in: SignInPasted | None = Field(
        default=None,
        description="Instead of credentials: the address the platform's sign-in page ended on "
        "(lms.connection.sign_in.start)",
    )


class ConnectionUpdateInput(BaseModel):
    id: Id = Field(description="Connection id")
    display_name: DisplayName | None = Field(default=None, description="New display name")
    config: dict[str, Any] | None = Field(default=None, description="New provider settings")
    credentials: dict[str, SecretStr] | None = Field(
        default=None, description="New credentials (checked before saving)"
    )
    sign_in: SignInPasted | None = Field(
        default=None, description="Instead of credentials: a new sign-in on the platform's page"
    )


class ConnectionDeleteInput(BaseModel):
    id: Id = Field(description="Connection id")
    detach_all: bool = Field(
        default=False,
        description="Also unbind its Programs and unlink their courses (imports are kept)",
    )


class ConnectionDeleted(BaseModel):
    id: str
    unbound_programs: int
    unlinked_courses: int


class ConnectionValidateInput(BaseModel):
    connection_id: Id | None = Field(
        default=None,
        description="Check a saved connection; omitted fields use its stored values",
    )
    provider: Annotated[str, Field(max_length=32)] | None = Field(
        default=None, description="Provider kind (new connection)"
    )
    config: dict[str, Any] | None = Field(default=None, description="Provider settings")
    credentials: dict[str, SecretStr] | None = Field(default=None, description="Credentials")


class ConnectionCheck(BaseModel):
    ok: bool
    error_code: str | None
    error_params: dict[str, Any] = Field(default_factory=dict)
    summary: ConnectionSummary | None
    connection: Connection | None = Field(description="The saved connection, when one was checked")


# --- Program binding ------------------------------------------------------------------------


class ProgramRef(BaseModel):
    program_id: Id = Field(description="Program id")


class LinkListInput(ProgramRef):
    term_id: Id | None = Field(default=None, description="Only the courses of this term")


class ProgramBinding(BaseModel):
    program_id: str
    connection_id: str | None
    connection: Connection | None
    link_count: int = Field(description="Courses of the Program linked through it")


class BindingSetInput(BaseModel):
    program_id: Id = Field(description="Program id")
    connection_id: Id = Field(
        description="Connection to bind (`connection.id` of lms.program.binding.get); the user "
        "adds connections in the settings"
    )


# --- external courses and links -------------------------------------------------------------


class ExternalCourse(LmsCourse):
    linked_course_id: str | None = Field(description="Course of this Program linked to it")
    linked_course_name: str | None
    matching_course_ids: list[str] = Field(
        description="Courses of this Program whose code matches this one's (it starts with theirs)"
    )
    suggested_course_id: str | None = Field(
        description="The unlinked course to suggest linking it to, if any: one suggestion per "
        "course and per platform course among the courses of this list"
    )


class ExternalCourseListInput(BaseModel):
    program_id: Id = Field(description="Program id")
    include_past: bool = Field(default=False, description="Also courses of past terms")
    refresh: bool = Field(
        default=False,
        description="Skip the 5-minute cache and ask again",
        json_schema_extra=HTTP_ONLY,
    )


class ExternalCourseList(BaseModel):
    connection_id: str
    provider: str
    items: list[ExternalCourse]
    truncated: bool


class CourseLink(BaseModel):
    id: str
    course_id: str
    program_id: str
    connection_id: str
    provider: str
    external_course_id: str
    external_code: str | None
    external_name: str | None
    external_term: str | None
    web_url: str | None
    sync_enabled: bool
    synced_at: datetime | None = Field(description="Last background sync of the course")
    sync_state: Literal["ok", "stale", "failed"] = Field(
        description="How the last sync went (M09 表 5c): failed on Semestra's side, some content "
        "not updated (the platform did not give it), or all as the platform has it"
    )
    features: list[LmsFeature] = Field(description="What its platform supports")
    created_at: datetime


class CourseRef(BaseModel):
    course_id: Id = Field(description="Course id")


class MaterialCounts(BaseModel):
    """The course files that follow the linked course's materials, by what unlinking does to
    them."""

    local: int = Field(description="With a local copy: they become the user's own files")
    online: int = Field(description="Read online (and links): they leave the course's files")


class MaterialsScope(BaseModel):
    """Where the materials setting was changed: a Program (its linked courses) or one course."""

    program_id: Id | None = Field(default=None, description="A Program's linked courses")
    course_id: Id | None = Field(default=None, description="One course")

    @model_validator(mode="after")
    def _one(self) -> Self:
        if (self.program_id is None) == (self.course_id is None):
            raise ValueError("give either program_id or course_id")
        return self


class HeldMaterials(BaseModel):
    """Course files still there from materials whose sync was turned off: they no longer follow
    the platform."""

    courses: int = Field(description="Linked courses with such files")
    local: int = Field(description="With a local copy")
    online: int = Field(description="Read online (and links)")


class CourseLinkState(BaseModel):
    course_id: str
    link: CourseLink | None
    materials: MaterialCounts | None = Field(
        default=None, description="Of the linked course; null when not linked"
    )
    program_connection_id: str | None = Field(
        description="Connection bound to the course's Program; null = bind one first"
    )


class CourseLinkList(BaseModel):
    items: list[CourseLink]


class LinkSetInput(BaseModel):
    course_id: Id = Field(description="Course id")
    external_course_id: ExternalId = Field(description="External course id (lms.course.list)")
    sync_enabled: bool = Field(default=True, description="Show in the calendar, check updates")
    replace: bool = Field(
        default=False,
        description="Replace the course's link to another external course; only when the user "
        "asked to change it",
    )


class LinkUpdateInput(BaseModel):
    course_id: Id = Field(description="Course id")
    sync_enabled: bool | None = Field(
        default=None, description="Show in the calendar, check updates"
    )


# --- reads ----------------------------------------------------------------------------------


class CourseReadInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    refresh: bool = Field(
        default=False,
        description="Skip the 5-minute cache and ask again",
        json_schema_extra=HTTP_ONLY,
    )


class CourseDetails(BaseModel):
    """A platform course as the platform gives it."""

    provider: str
    provider_name: str
    features: list[LmsFeature]
    course: LmsCourse
    navigation: list[NavTab]
    default_view: str | None
    fetched_at: datetime | None = Field(
        default=None, description="When the course was last read from the platform (cached)"
    )
    truncated: bool


class CourseOverview(CourseDetails):
    link: CourseLink


_FIELDS = "Agent/MCP only: return just these fields of each item (and its external_id)"
_BODY = "`markdown` (or `html`) is the body, as Markdown"

AnnouncementField = Literal[
    "web_url", "title", "html", "markdown", "author", "posted_at", "updated_at", "unread",
    "attachments",
]  # fmt: skip


class AnnouncementsInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    since: datetime | None = Field(default=None, description="Only posted after this time")
    fields: list[AnnouncementField] | None = Field(
        default=None, description=f"{_FIELDS}; default title, author, posted_at, unread. {_BODY}"
    )


class AppTarget(BaseModel):
    """What a platform item is in the app: a course file (a synced file or page), or what an
    imported assignment became."""

    kind: Literal["file", "assessment", "task"]
    id: str
    course_id: str
    folder_id: str | None = Field(default=None, description="The file's folder (kind file)")


class LinkTarget(BaseModel):
    """A link in the HTML (`data-lms-kind` / `data-lms-ref`) to something the app has."""

    kind: str
    ref: str
    target: AppTarget


class AnnouncementAttachment(Attachment):
    file: AppTarget | None = Field(
        default=None, description="The course file it is, when the course's files have it"
    )


class CourseAnnouncement(BaseModel):
    external_id: str
    course_id: str = Field(description="The app's course it was posted in")
    web_url: WebUrl = Field(default=None, description="Opens it on the platform")
    title: str
    html: Html = None
    text: str = Field(description="`html` as plain text on one line: list previews and search")
    author: str | None = None
    posted_at: datetime | None = None
    updated_at: datetime | None = None
    unread: bool = Field(description="Not opened in the app yet")
    flagged: bool = Field(default=False, description="The user flagged it to find it again")
    task_id: str | None = Field(
        default=None, description='The to-do made from it ("Add to to-dos"), while it exists'
    )
    attachments: list[AnnouncementAttachment] = []
    targets: list[LinkTarget] = Field(
        default=[], description="Where the platform links in `html` open in the app"
    )


# waiting: the next sync reads it; ended: its term ended, only a manual sync reads it;
# paused: the course's sync is off. In this order when the courses differ.
NotRead = Literal["waiting", "ended", "paused"]


class AnnouncementList(BaseModel):
    items: list[CourseAnnouncement] = Field(description="Newest first")
    not_read: NotRead | None = Field(
        description="Why the sync has not read the course's announcements yet; null: it has"
    )


class TermAnnouncementsInput(BaseModel):
    term_id: Id = Field(description="Term id")


class TermAnnouncementList(BaseModel):
    items: list[CourseAnnouncement] = Field(description="Newest first")
    linked_course_ids: list[str] = Field(description="The term's courses linked to an LMS")
    not_read: NotRead | None = Field(
        description="Why the sync has not read some of their announcements yet; null: it has"
    )


class UnreadInput(BaseModel):
    program_id: Id = Field(description="Program id")
    term_id: Id | None = Field(default=None, description="Only the courses of this term")


class CourseUnread(BaseModel):
    course_id: str
    unread: int


class UnreadCounts(BaseModel):
    items: list[CourseUnread] = Field(description="Courses with unread announcements")


class ImportTarget(BaseModel):
    kind: Literal["assessment", "task"]
    id: str


FactsSource = Literal["mirror", "live"]
SOURCE = (
    "Where it was read from (M09 §3.1): `mirror`, what the sync last kept (as of `as_of`), or "
    "`live`, the platform just now"
)
AS_OF = "When what is shown was read from the platform"


IMPORT_ACTION = (
    "What it can still become (`rules.import_action`): `import` (not imported yet), "
    "`add_to_gradebook` (a to-do only, lms.assignment.add_to_gradebook), null (in the gradebook, "
    "or nothing to import from)"
)


class AssignmentOut(Assignment):
    ref: str = Field(default="", description="For lms.content.read: its text, score and feedback")
    imported_as: ImportTarget | None = Field(
        description="What it was imported as (an assessment, which has its to-do, or a to-do); "
        "null while not imported"
    )
    import_action: ImportAction | None = Field(description=IMPORT_ACTION)
    state: AssignmentState | None = Field(
        description="Where the user is with it (`rules.assignment_state`, M09 table 3b); null "
        "while the submission was never read"
    )
    marks: list[Mark] = Field(
        default=[],
        description="What the platform marks it with beside `state`, as shown (`rules.marks`, M09 "
        "3b marks): missing, late; the raw `submission.missing`/`late` are the platform's flags",
    )
    due_state: DueState = Field(
        description="Whether the due date still matters (`rules.due_state`, M09 table 3d): none, "
        "upcoming, past (not handed in online) or overdue"
    )


AssignmentField = Literal[
    "web_url", "name", "html", "markdown", "due_at", "unlock_at", "lock_at", "points", "group_id",
    "group_name", "group_weight", "submission_types", "submission", "published", "updated_at",
    "locked", "lock_explanation", "allowed_attempts", "rubric", "imported_as", "import_action",
    "state", "marks",
]  # fmt: skip


# About 350 characters each: a page is well within what an agent reads at once.
AGENT_ASSIGNMENTS = 40


class AssignmentsInput(CourseReadInput):
    refresh: bool = Field(
        default=False,
        description="Read the platform now instead of what the sync last kept (`as_of`); not "
        "stored. Only when the user wants what is on the platform this minute",
    )
    state: AssignmentState | None = Field(
        default=None,
        description="Only those in this state: unsubmitted (still to hand in online), missing "
        "(marked missing by the LMS), offline (not handed in on the LMS), submitted, graded or "
        "excused. With `due_after`/`due_before` for what is due when",
    )
    due_after: datetime | None = Field(
        default=None, description="Only those due after this (no offset: the Program's time)"
    )
    due_before: datetime | None = Field(
        default=None, description="Only those due before this (no offset: the Program's time)"
    )
    include_total: bool = Field(
        default=False, description="Also the course total as the LMS shows it (`total`)"
    )
    fields: list[AssignmentField] | None = Field(
        default=None,
        description=f"{_FIELDS}; default name, due_at, points, group_name, submission, "
        f"imported_as, import_action, state, marks. {_BODY}",
    )
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=200)] | None = Field(
        default=None,
        description=f"Assignments per page (agents: {AGENT_ASSIGNMENTS} by default; the app: all)",
    )


class AssignmentList(BaseModel):
    items: list[AssignmentOut]
    next_cursor: str | None = Field(default=None, description="Set when there are more")
    new_ids: list[str] = Field(
        description="`external_id` of the new assignments (`rules.is_new`, M09 table 3e): not "
        "imported or ignored, still to do before their due date; soonest first"
    )
    total: CourseTotal | None = Field(
        default=None, description="The course total as the LMS shows it, with `include_total`"
    )
    truncated: bool
    source: FactsSource = Field(description=SOURCE)
    as_of: datetime | None = Field(description=AS_OF)


class ModuleItemOut(ModuleItem):
    due_state: DueState = Field(
        description="Whether the due date still matters (`rules.item_due_state`, M09 table 3d)"
    )


class ModuleOut(Module):
    items: list[ModuleItemOut] | None = Field(  # pyright: ignore[reportIncompatibleVariableOverride]
        default=None,
        description="The module's items when the platform sent them along (None: ask for them)",
    )


class ModuleList(BaseModel):
    items: list[ModuleOut]
    truncated: bool


class ModuleItemsInput(CourseReadInput):
    module_id: ExternalId = Field(description="External module id, from lms.module.list")


class ModuleItemList(BaseModel):
    items: list[ModuleItemOut]
    truncated: bool


class PageList(BaseModel):
    items: list[PageSummary]
    truncated: bool


# A page's ref is its url slug, made from its title (up to 255 characters, more once escaped).
PageRef = Annotated[str, Field(min_length=1, max_length=600)]


class PageGetInput(CourseReadInput):
    ref: PageRef = Field(
        description="Page ref from lms.page.list, or `@front` for the course's front page"
    )


QuizField = Literal[
    "web_url",
    "title",
    "html",
    "markdown",
    "due_at",
    "unlock_at",
    "lock_at",
    "points",
    "question_count",
    "time_limit",
    "allowed_attempts",
    "locked",
    "lock_explanation",
    "assignment_id",
    "import_action",
]


class QuizzesInput(CourseReadInput):
    fields: list[QuizField] | None = Field(
        default=None, description=f"{_FIELDS}; default all but web_url and html. {_BODY}"
    )


class QuizOut(Quiz):
    import_action: ImportAction | None = Field(
        description="What it can still become (`rules.import_action`): a practice quiz (no "
        "`assignment_id`) nothing; a graded one what its assignment can"
    )


class QuizList(BaseModel):
    items: list[QuizOut]
    truncated: bool


FILE_ID = "The file's ref (`file:<id>`) or external id"


class FileInput(CourseReadInput):
    file_id: FileId = Field(description=FILE_ID)


class AssignmentReadInput(BaseModel):
    course_id: Id = Field(description="Course id")
    assignment_id: AssignmentId = Field(
        description="External assignment id (`external_id` of lms.assignment.list), or "
        "`quiz:<quiz id>` for a quiz: its assignment, or the quiz itself when it has none"
    )
    refresh: bool = Field(
        default=False,
        description="Read the platform now instead of what the sync last kept (not stored)",
    )
    held_for: str | None = Field(
        default=None,
        pattern=r"^(assessment|task):[^:]+$",
        description="Open what is kept for this assessment or to-do (`assessment:<id>`, "
        "`task:<id>`): an object of lms.assignment.targets with `held`, which no longer follows "
        "the assignment",
    )


class QuizFacts(BaseModel):
    question_count: int | None = None
    time_limit: int | None = Field(default=None, description="Minutes; None for no limit")


class InGradebook(BaseModel):
    id: str
    weight: float = Field(description="Percent of the course grade")


class InTasks(BaseModel):
    id: str
    completed: bool


class AssignmentFacts(Assignment):
    """The assignment as `AssignmentDetail` gives it (its own name in the API: the AI module has
    an `Assignment` too)."""


class AssignmentDetail(BaseModel):
    """One assignment, whole (M09 §5): as the sync last kept it, or as the platform has it now
    where the mirror can't stand in (`source`)."""

    provider: str = Field(description="The provider it was read from")
    assignment: AssignmentFacts = Field(description="Without `submission`: it is `submission` here")
    submission: SubmissionDetail | None = Field(
        description="What the user handed in, with the teacher's feedback; null when unknown"
    )
    quiz: QuizFacts | None = Field(default=None, description="Of an assignment that is a quiz")
    practice: bool = Field(
        default=False,
        description="A quiz without an assignment (a practice quiz): no submission, not importable",
    )
    source: FactsSource = Field(description=SOURCE)
    as_of: datetime | None = Field(description=AS_OF)
    held: bool = Field(
        default=False,
        description="Kept for its assessment or to-do, which no longer follows the platform "
        "(unbound, the course unlinked, gone from the platform): as last read",
    )
    stale: bool = Field(
        default=False,
        description="The last sync did not update this assignment (M09 表 5c): what is kept "
        "may be behind the platform",
    )
    submission_as_of: datetime | None = Field(
        default=None,
        description="The course's submissions were not read in the last sync: the submission "
        "and feedback are as of then (none: up to date, or never read)",
    )
    area_hidden: bool = Field(
        default=False,
        description="The course's assignments are closed on the platform: kept as last read",
    )
    assessment: InGradebook | None = Field(description="The gradebook row it was imported as")
    task: InTasks | None = Field(description="Its to-do")
    import_action: ImportAction | None = Field(
        description=f"{IMPORT_ACTION}; null too for a practice quiz and one kept for an object"
    )
    targets: list[LinkTarget] = Field(
        default=[], description="What the description's links to course files are in the app"
    )
    due_state: DueState = Field(
        description="Whether the due date still matters (`rules.due_state`, M09 table 3d): none, "
        "upcoming, past (not handed in online) or overdue"
    )

    state: AssignmentState | None = Field(
        description="Where the user is with it (`rules.assignment_state`, M09 table 3b); null "
        "for a practice quiz, or while the submission was never read"
    )
    marks: list[Mark] = Field(
        default=[],
        description="What the platform marks it with beside `state`, as shown (`rules.marks`, M09 "
        "3b marks): missing, late; the raw `submission.missing`/`late` are the platform's flags",
    )


class AssignmentTarget(BaseModel):
    course_id: str
    assignment_id: str = Field(description="The assignment's external id")
    assessment_id: str | None = None
    task_id: str | None = Field(
        default=None, description="Set for an assignment imported as a to-do only"
    )
    feedback: bool = Field(
        default=False,
        description="The teacher left comments or rubric scores on the assessment",
    )
    status: SubmissionStatus | None = Field(
        default=None,
        description="Where the user's submission stands as of the last sync; None until the "
        "sync has read it",
    )
    missing: bool = False
    late: bool = False
    submitted_at: datetime | None = None
    online: bool = Field(
        default=True, description="Handed in on the platform (not on paper or not at all)"
    )
    held: bool = Field(
        default=False,
        description="No longer follows the assignment: kept as last read (open it with `held_for`)",
    )
    due_state: DueState = Field(
        default="none",
        description="Whether the platform's due date still matters (`rules.due_state`, M09 "
        "table 3d)",
    )
    submission_types: list[str] = Field(
        default_factory=list, description="How it is handed in on the platform"
    )
    is_quiz: bool = Field(default=False, description="A graded quiz")
    locked: bool = False
    lock_explanation: LockText = None
    web_url: WebUrl = Field(default=None, description="The assignment on the platform")

    @computed_field(description="Where the user is with it (`rules.assignment_state`); None "
                    "until the sync has read it")  # fmt: skip
    @property
    def state(self) -> AssignmentState | None:
        if self.status is None:
            return None
        return assignment_state(self.status, missing=self.missing, online=self.online)

    @computed_field(description="What the platform marks it with beside `state`, as shown "
                    "(`rules.marks`, M09 3b marks): missing, late")  # fmt: skip
    @property
    def marks(self) -> list[Mark]:
        return marks(self.state, missing=self.missing, late=self.late)


class AssignmentTargets(BaseModel):
    items: list[AssignmentTarget] = Field(
        description="The Program's assessments and to-dos that are an assignment of the platform"
    )


class FolderInput(CourseReadInput):
    folder_id: ExternalId | None = Field(
        default=None, description="External folder id; the course's root folder when left out"
    )


class FileSearchInput(CourseReadInput):
    term: Annotated[str, Field(min_length=2, max_length=100)] = Field(
        description="Part of the file name"
    )


class FileList(BaseModel):
    items: list[FileMeta]
    truncated: bool


class FilePreview(BaseModel):
    name: str
    mime_type: str
    kind: str = Field(description="pdf, docx, pptx, xlsx, csv, html, text or markdown")
    pages: list[str] = Field(description="Markdown per page (slide, sheet, logical page)")
    truncated: bool = Field(description="Only the first pages are included")


class AnnouncementReadInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    announcement_id: ExternalId = Field(description="External announcement id")


class AnnouncementFlagInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    announcement_id: AnnouncementId = Field(
        description="The announcement's ref (announcement:<id>) or its external id"
    )
    flagged: bool = Field(description="true flags it, false takes the flag off")


class AnnouncementTaskInput(BaseModel):
    """A to-do made from an announcement: in its course, linked back to it."""

    course_id: Id = Field(description="Course id (must be linked)")
    announcement_id: AnnouncementId = Field(description="External announcement id")
    title: Title = Field(description="What to do")
    due_date: Day | None = Field(default=None, description="Due date (Program time zone)")
    due_time: ClockTime | None = Field(
        default=None, description="Due time of day; needs a due date"
    )
    priority: Priority | None = Field(default=None, description="Omit for the Program's default")
    flagged: bool = Field(default=False, description="Flag the to-do")
    repeat: Repeat | None = Field(default=None, description="Repeat; needs a due date")
    location: Location | None = Field(default=None, description="Where it happens (a room)")


class AnnouncementTask(BaseModel):
    task_id: str
    course_id: str
    announcement_id: str = Field(description="The announcement's external id")


class AnnouncementTasks(BaseModel):
    items: list[AnnouncementTask] = Field(
        description="The Program's to-dos made from an announcement, kept or deleted since"
    )


class FileSaveInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    file_id: FileId = Field(description=FILE_ID)
    folder_id: Id | None = Field(default=None, description="Course folder, default root")


class SavedFile(BaseModel):
    file_item_id: str
    name: str
    # False: the sync had brought the file in, and a job is storing it in place now.
    stored: bool = True


# --- imports --------------------------------------------------------------------------------


class ImportStarted(BaseModel):
    session_id: str
    program_id: str
    count: int = Field(description="Items in the import")


class CoursesImportInput(BaseModel):
    program_id: Id = Field(description="Program id (must have a bound connection)")
    external_course_ids: list[ExternalId] = Field(
        min_length=1,
        max_length=50,
        description="External courses to import (`external_id` of lms.course.list)",
    )
    term_id: Id | None = Field(
        default=None, description="Term the courses go into; it must exist already"
    )
    term_wizard: bool = Field(
        default=False,
        description="The new-term wizard: the term is created afterwards",
        json_schema_extra=HTTP_ONLY,
    )
    start_date: Day | None = Field(
        default=None, description="Wizard: first day of the term", json_schema_extra=HTTP_ONLY
    )
    end_date: Day | None = Field(
        default=None, description="Wizard: last day of the term", json_schema_extra=HTTP_ONLY
    )


class AssignmentsImportInput(BaseModel):
    course_id: Id = Field(description="Course id (must be linked)")
    external_ids: list[AssignmentId] = Field(
        min_length=1,
        max_length=200,
        description="Assignments (`ref` or `external_id` of lms.assignment.list)",
    )


class AssignmentImportInput(AssignmentsImportInput):
    into: Literal["auto", "gradebook"] = Field(
        default="auto",
        description="auto: those whose `import_action` is `import`, worth points as assessments, "
        "the others to-dos. gradebook: those whose `import_action` is `add_to_gradebook` (to-dos "
        "only) move into the gradebook",
    )


class AssessmentRef(BaseModel):
    assessment_id: Id = Field(description="Assessment id (grading.assessment.find)")


class AssignmentBindInput(AssessmentRef):
    assignment_id: AssignmentId = Field(
        description="An assignment of the assessment's course not imported yet (`ref` or "
        "`external_id` of lms.assignment.list)"
    )


class AssignmentBinding(BaseModel):
    assessment_id: str
    course_id: str
    assignment_id: str | None = Field(
        description="External id of the assignment it is bound to; null once unbound"
    )
