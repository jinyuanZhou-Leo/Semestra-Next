"""A fake provider (module logic without any platform), a fake Canvas API (respx) and HTTP helpers
for the LMS tests (M09 §11)."""

import functools
import inspect
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from datetime import datetime, timedelta
from typing import Any, ClassVar, Literal, cast
from urllib.parse import unquote

import pytest
import respx
import structlog
from httpx import AsyncClient, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import event
from sqlalchemy.orm import Session

from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.modules.files.tests.conftest import fake_ai  # noqa: F401 (a fixture)
from semestra.modules.lms import rules
from semestra.modules.lms.answers import AreaResult, Gone, Unavailable
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import LmsAssignment
from semestra.modules.lms.providers import Io, register_lms_provider, unregister_lms_provider
from semestra.modules.lms.providers.canvas import answers as canvas_answers
from semestra.modules.lms.providers.canvas import provider as canvas_module
from semestra.modules.lms.schemas.dto import (
    ALL_FEATURES,
    FRONT_PAGE_REF,
    Announcement,
    Assignment,
    ConnectionSummary,
    CourseTotal,
    Discussion,
    DiscussionDetail,
    DiscussionEntry,
    FileMeta,
    Folder,
    FolderListing,
    InternalRef,
    LmsCalendarEvent,
    LmsCourse,
    LmsFeature,
    Module,
    ModuleItem,
    NavTab,
    PageDetail,
    PageSummary,
    Quiz,
    RichText,
    RubricScore,
    SubmissionComment,
    SubmissionDetail,
)
from semestra.modules.lms.sync import schedule
from semestra.testing import MakeUser, UserHandle, network_wait

LoginAs = Callable[[AsyncClient, UserHandle], Awaitable[str]]

CANVAS = "https://canvas.example.edu"
TOKEN = "7~SECRETSECRETSECRETtoken"
WINTER = {"name": "Winter 2026", "start_date": "2026-01-05", "end_date": "2026-04-24"}


# --- fake provider --------------------------------------------------------------------------


class FakeConfig(BaseModel):
    base_url: str = Field(description="Address")


class FakeCredentials(BaseModel):
    token: SecretStr = Field(description="Token")


class FakeProvider:
    """An in-memory LMS. Tests change `courses`, `assignments`, ... and read `calls`."""

    kind: ClassVar[str] = "fake"
    display_name: ClassVar[str] = "Fake LMS"
    config_model: ClassVar[type[BaseModel]] = FakeConfig
    credentials_model: ClassVar[type[BaseModel]] = FakeCredentials
    features: ClassVar[frozenset[LmsFeature]] = ALL_FEATURES

    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.truncated = False  # assignment lists report a cut-off page
        self.calendar_truncated = False  # the calendar list is cut off
        self.calendar_error: str | None = None  # why the calendar list cannot be read
        self.down = False  # the platform does not answer (assignment lists)
        # The instructor closed the assignments: their list is refused; one alone is not,
        # unless it is hidden from the user too (`refused_assignments`).
        self.assignments_hidden = False
        self.refused_assignments: set[str] = set()
        self.valid_tokens = {"good-token-1", "good-token-2"}
        self.courses = [
            LmsCourse(external_id="101", name="Computer Fundamentals", code="APS105H1 S LEC0101",
                      term="Winter 2026"),
            LmsCourse(external_id="102", name="Calculus I", code="MAT186H1 S", term="Winter 2026"),
            LmsCourse(external_id="90", name="Old course", code="OLD100", term="Fall 2025",
                      is_current=False),
        ]  # fmt: skip
        self.quiz_list = [Quiz(external_id="q1", title="Quiz 1")]
        # The instructor hid the quizzes: their list is refused (404, as Canvas does).
        self.quizzes_hidden = False
        self.course_assignments: dict[str, list[Assignment]] = {
            "101": [
                Assignment(external_id="a1", name="Lab 1", due_at=datetime.fromisoformat(
                    "2026-02-06T23:59:00-05:00"), points=10, group_id="g1", group_name="Labs",
                    group_weight=20, html="<p onclick='x'>Do it</p>",
                    updated_at=datetime.fromisoformat("2026-01-10T00:00:00+00:00")),
                Assignment(external_id="a2", name="Lab 2", due_at=datetime.fromisoformat(
                    "2026-02-20T23:59:00-05:00"), points=30, group_id="g1", group_name="Labs",
                    group_weight=20),
                Assignment(external_id="a3", name="Midterm", points=100, group_id="g2",
                           group_name="Exams", group_weight=80,
                           due_at=datetime.fromisoformat("2026-03-01T10:00:00-05:00")),
            ]
        }  # fmt: skip
        # The user's submissions with feedback (`submissions`), by course.
        self.course_submissions: dict[str, list[SubmissionDetail]] = {}
        self.events: list[LmsCalendarEvent] = []
        self.nav = [NavTab(external_id="home", kind="home", label="Home")]
        # The instructor hid the pages: their list is refused, each page still opens.
        self.pages_hidden = False
        # The front page's ref (`page(FRONT_PAGE_REF)`, read as "front_page"); None: none set.
        self.front_page: str | None = None
        # Page ref → (title, body); `page` serves "Intro" for any other ref.
        self.page_texts: dict[str, tuple[str, str]] = {}
        self.module_list: list[Module] | None = None
        # The course's files (`course_files`); `file` serves these too.
        self.course_file_list: list[FileMeta] = []
        # The pages list (`pages`); None: just "Intro".
        self.page_list: list[PageSummary] | None = None
        self.files_hidden = False
        # The course closed on the platform: every read of it is refused.
        self.closed = False
        self.fail_downloads = False
        # Files deleted from the course: reading one is refused as not found.
        self.deleted_files: set[str] = set()
        # Files `file` serves that no list shows (only a module or a page links to them).
        self.unlisted_files: list[FileMeta] = []
        self.total: CourseTotal | None = CourseTotal(score=91.5, grade="A")
        # Files hidden from the user: reading one is refused (403).
        self.refused_files: set[str] = set()
        # The platform does not answer reads of the materials (files, modules, pages).
        self.materials_down = False
        # Reads the platform throttles ("navigation", "file", "course_files", "pages", "page",
        # "modules"); the course navigation refused.
        self.throttled: set[str] = set()
        self.nav_refused = False
        # What a file holds, by id; any other file reads "hello".
        self.file_bytes: dict[str, bytes] = {}
        # Downloads started and those whose connection was closed (ended, or closed early).
        self.downloads_open: list[str] = []
        self.downloads_closed: list[str] = []
        # A read (the method's name) answers with this error, whatever else is set; any other
        # exception stands for an answer the provider cannot make sense of.
        self.faults: dict[str, Exception] = {}
        self.reads: list[str] = []  # every read, by method name
        # The course's syllabus (None: the course has none).
        self.syllabus_html: str | None = None
        # The announcements list (`announcements`); None: one "Welcome" per course.
        self.announcement_list: list[Announcement] | None = None

    def _fault(self, read: str) -> None:
        self.reads.append(read)
        if read in self.faults:
            raise self.faults[read]

    def normalize_config(self, raw: dict[str, Any], settings: Settings) -> BaseModel:
        url = str(raw.get("base_url") or "").rstrip("/")
        if not url.startswith("https://"):
            raise lms_error("lms.invalid_config", field="base_url", reason="scheme")
        return FakeConfig(base_url=url)

    def normalize_credentials(self, raw: dict[str, Any]) -> BaseModel:
        return FakeCredentials.model_validate({"token": raw.get("token") or ""})

    def mask_credentials(self, creds: BaseModel) -> dict[str, str]:
        token = cast(FakeCredentials, creds).token.get_secret_value()
        return {"token": f"{token[:2]}…"}

    def web_base(self, cfg: BaseModel) -> str:
        return "https://fake/"

    def image_formula(self, cfg: BaseModel, url: str) -> str | None:
        return unquote(url.split("/equation/", 1)[1]) if "/equation/" in url else None

    def rewrite_internal_link(self, cfg: BaseModel, url: str) -> InternalRef | None:
        course = url.split("/courses/", 1)[1].split("/", 1)[0] if "/courses/" in url else None
        if "/pages/" in url:
            return InternalRef(kind="page", ref=url.rsplit("/", 1)[-1], course=course)
        if "/files/" in url:
            ref = url.split("/files/", 1)[1].split("/", 1)[0]
            return InternalRef(kind="file", ref=ref, course=course)
        if "/modules/" in url:
            return InternalRef(kind="module", ref=url.rsplit("/", 1)[-1], course=course)
        if "/assignments/" in url:
            return InternalRef(kind="assignment", ref=url.rsplit("/", 1)[-1], course=course)
        return None

    def _auth(self, creds: BaseModel) -> None:
        if cast(FakeCredentials, creds).token.get_secret_value() not in self.valid_tokens:
            raise lms_error("lms.invalid_credentials")

    async def validate(self, io: Io, cfg: BaseModel, creds: BaseModel) -> ConnectionSummary:
        self.calls.append(("validate", None))
        self._auth(creds)
        return ConnectionSummary(account_name="Ada Student", instance_name="fake.example.edu")

    async def list_courses(
        self, io: Io, cfg: BaseModel, creds: BaseModel, *, include_past: bool
    ) -> list[LmsCourse]:
        self.calls.append(("list_courses", include_past))
        self._auth(creds)
        return [c for c in self.courses if include_past or c.is_current]

    async def get_course(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> LmsCourse:
        self._fault("get_course")
        self.calls.append(("get_course", course_id))
        self._auth(creds)
        for c in self.courses:
            if c.external_id == course_id:
                return c.model_copy(update={"web_url": f"https://fake/courses/{course_id}"})
        raise lms_error("lms.forbidden")

    def _throttle(self, read: str) -> None:
        if read in self.throttled:
            raise lms_error("lms.rate_limited", retry_after=60)

    async def navigation(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[NavTab]:
        self._fault("navigation")
        self._throttle("navigation")
        if self.nav_refused:
            raise lms_error("lms.forbidden")
        return list(self.nav)

    async def announcements(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        course_ids: Sequence[str],
        *,
        since: datetime,
    ) -> list[Announcement]:
        self._fault("announcements")
        self.calls.append(("announcements", list(course_ids)))
        if self.announcement_list is not None:
            return [a.model_copy() for a in self.announcement_list]
        return [
            Announcement(
                external_id=f"n{course_id}", external_course_id=course_id, title="Welcome",
                html='<p>Hi <script>alert(1)</script>'
                     f'<a href="https://fake/courses/{course_id}/pages/intro">intro</a>'
                     f'<img src="https://fake/courses/{course_id}/files/77/preview" alt="x"></p>',
            )
            for course_id in course_ids
        ]  # fmt: skip

    async def assignments(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Assignment]:
        self._fault("assignments")
        self.calls.append(("assignments", course_id))
        if self.down:
            raise lms_error("lms.unreachable")
        if self.assignments_hidden:
            raise lms_error("lms.not_found")
        io.truncated |= self.truncated
        return [a.model_copy() for a in self.course_assignments.get(course_id, [])]

    async def assignment(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, assignment_id: str
    ) -> Assignment:
        self._fault("assignment")
        self.calls.append(("assignment", assignment_id))
        if self.down:
            raise lms_error("lms.unreachable")
        if assignment_id in self.refused_assignments:
            raise lms_error("lms.forbidden")
        for a in self.course_assignments.get(course_id, []):
            if a.external_id == assignment_id:
                return a.model_copy(update={"group_weight": None})
        raise lms_error("lms.not_found")

    # The platform's refusals mean what Canvas's do (table 2).
    def item_answer(self, error: AppError, *, area: AreaResult | None) -> Gone | Unavailable:
        return canvas_answers.item_answer(error, area=area)

    def area_answer(
        self, error: AppError, *, nav_closed: bool | None
    ) -> Literal["hidden", "unavailable"]:
        return canvas_answers.area_answer(error, nav_closed=nav_closed)

    async def course_total(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> CourseTotal | None:
        self._fault("course_total")
        self.calls.append(("course_total", course_id))
        return self.total

    async def modules(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Module]:
        self._fault("modules")
        self.calls.append(("modules", course_id))
        self._throttle("modules")
        if self.materials_down:
            raise lms_error("lms.unreachable")
        if self.closed:
            raise lms_error("lms.forbidden")
        if self.module_list is not None:
            return [m.model_copy(deep=True) for m in self.module_list]
        intro = ModuleItem(external_id="i1", title="Intro", kind="page",
                           lock_explanation="<p>Opens <b>Monday</b></p>")  # fmt: skip
        return [
            Module(external_id="m1", name="Week 1", item_count=1, items=[intro]),
            Module(external_id="m2", name="Week 2", item_count=40),  # too many to send along
        ]

    async def module_items(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, module_id: str
    ) -> list[ModuleItem]:
        self._fault("module_items")
        self.calls.append(("module_items", module_id))
        return [ModuleItem(external_id="i1", title="Intro", kind="page",
                           target=InternalRef(kind="page", ref="intro"))]  # fmt: skip

    async def pages(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[PageSummary]:
        self._fault("pages")
        self.calls.append(("pages", course_id))
        self._throttle("pages")
        if self.materials_down:
            raise lms_error("lms.unreachable")
        if self.closed:
            raise lms_error("lms.forbidden")
        if self.pages_hidden:
            raise lms_error("lms.not_found")
        if self.page_list is not None:
            return [p.model_copy() for p in self.page_list]
        return [PageSummary(external_id="p1", ref="intro", title="Intro")]

    async def page(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, page_ref: str
    ) -> PageDetail:
        read = "front_page" if page_ref == FRONT_PAGE_REF else "page"
        self._fault(read)
        self.calls.append((read, page_ref))
        self._throttle(read)
        if self.closed:
            raise lms_error("lms.forbidden")
        if page_ref == FRONT_PAGE_REF:
            if self.front_page is None:
                raise lms_error("lms.not_found")
            page_ref = self.front_page
        if page_ref in self.page_texts:
            title, body = self.page_texts[page_ref]
            listed = next((p for p in self.page_list or [] if p.ref == page_ref), None)
            return PageDetail(
                external_id=f"p-{page_ref}", ref=page_ref, title=title, html=body,
                updated_at=listed.updated_at if listed else None,
            )  # fmt: skip
        return PageDetail(external_id="p1", ref=page_ref, title="Intro",
                          web_url=f"https://fake/courses/{course_id}/pages/{page_ref}",
                          html="<h1 style='color:#123;position:fixed'>Intro</h1>"
                               "<iframe src='x'></iframe><a href=cover.html>Cover</a>"
                               "<img src='/images/logo.png' alt=''>"
                               "<table border='1' cellpadding='4'><tr><td>Lab 1</td></tr>"
                               "</table>")  # fmt: skip

    async def quizzes(self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str) -> list[Quiz]:
        self._fault("quizzes")
        if self.quizzes_hidden:
            raise lms_error("lms.not_found")
        return [q.model_copy() for q in self.quiz_list]

    async def syllabus(self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str) -> RichText:
        self._fault("syllabus")
        self._throttle("syllabus")
        return RichText(html=self.syllabus_html, web_url="https://fake/syllabus")

    async def file(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, file_id: str
    ) -> FileMeta:
        self._fault("file")
        self.calls.append(("file", file_id))
        self._throttle("file")
        if self.materials_down:
            raise lms_error("lms.unreachable")
        if self.closed:
            raise lms_error("lms.forbidden")
        if file_id in self.deleted_files:
            raise lms_error("lms.not_found")
        if file_id in self.refused_files:
            raise lms_error("lms.forbidden")
        for meta in (*self.course_file_list, *self.unlisted_files):
            if meta.external_id == file_id:
                return meta.model_copy(
                    update={"download_url": f"https://lms.example/files/{file_id}/download"}
                )
        return FileMeta(
            external_id=file_id,
            name="notes.txt",
            mime_type="text/plain",
            size_bytes=5,
            download_url=f"https://lms.example/files/{file_id}/download",
        )

    async def open_file(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, file: FileMeta
    ) -> AsyncIterator[bytes]:
        if not file.download_url:  # as Canvas: nothing to fetch without it
            raise lms_error("lms.forbidden")
        if self.fail_downloads:
            raise lms_error("lms.unreachable")
        network_wait("lms open_file")
        self.downloads_open.append(file.external_id)
        try:
            if file.external_id in self.file_bytes:
                yield self.file_bytes[file.external_id]
                return
            yield b"he"
            yield b"llo"
        finally:
            self.downloads_closed.append(file.external_id)

    async def submission(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, assignment_id: str
    ) -> SubmissionDetail:
        self.calls.append(("submission", assignment_id))
        for kept in self.course_submissions.get(course_id, []):
            if kept.assignment_id == assignment_id:
                return kept.model_copy(deep=True)
        return SubmissionDetail(
            external_id=f"s-{assignment_id}", assignment_id=assignment_id, score=8, attempt=1,
            comments=[SubmissionComment(author="Prof", comment="Good work")],
            rubric_scores=[RubricScore(criterion_id="c1", points=8)],
        )  # fmt: skip

    async def submissions(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[SubmissionDetail]:
        self._fault("submissions")
        self.calls.append(("submissions", course_id))
        io.truncated |= self.truncated
        return [s.model_copy(deep=True) for s in self.course_submissions.get(course_id, [])]

    async def folder(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, folder_id: str | None
    ) -> FolderListing:
        self.calls.append(("folder", folder_id))
        root = Folder(external_id="f0", name="course files", path="", folders_count=1)
        sub = Folder(external_id="f1", name="Lectures", path="Lectures", parent_id="f0")
        if folder_id in (None, "f0"):
            return FolderListing(folder=root, trail=[root], folders=[sub], files=[])
        if folder_id == "f1":
            notes = FileMeta(external_id="9", name="notes.txt", mime_type="text/plain")
            return FolderListing(folder=sub, trail=[root, sub], folders=[], files=[notes])
        raise lms_error("lms.not_found")

    async def discussions(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Discussion]:
        return [Discussion(external_id="d1", title="Study group", html="<p>Who is in?</p>",
                           reply_count=1)]  # fmt: skip

    async def discussion(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, topic_id: str
    ) -> DiscussionDetail:
        self._fault("discussion")
        self.calls.append(("discussion", topic_id))
        if topic_id.startswith("n"):  # an announcement
            return DiscussionDetail(external_id=topic_id, title="Welcome", html="<p>Hi</p>")
        if topic_id != "d1":
            raise lms_error("lms.not_found")
        return DiscussionDetail(
            external_id="d1", title="Study group", html="<p>Who is in?</p>", reply_count=1,
            entries=[DiscussionEntry(author="Bo", html="<p>Me</p>")],
        )  # fmt: skip

    async def course_files(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[FileMeta]:
        self._fault("course_files")
        self.calls.append(("course_files", course_id))
        self._throttle("course_files")
        if self.materials_down:
            raise lms_error("lms.unreachable")
        if self.closed:
            raise lms_error("lms.forbidden")
        if self.files_hidden:
            raise lms_error("lms.forbidden")
        return [f.model_copy() for f in self.course_file_list]

    async def search_files(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, term: str
    ) -> list[FileMeta]:
        return [FileMeta(external_id="9", name="notes.txt")] if term in "notes.txt" else []

    async def mark_announcement_read(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, announcement_id: str
    ) -> None:
        self.calls.append(("mark_read", announcement_id))

    async def calendar_events(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        course_ids: Sequence[str],
    ) -> list[LmsCalendarEvent]:
        self._fault("calendar_events")
        self.calls.append(("calendar_events", sorted(course_ids)))
        if self.calendar_error:
            raise lms_error(self.calendar_error)
        io.truncated |= self.calendar_truncated
        return [e for e in self.events if e.external_course_id in course_ids]


def _over_the_network[**P, R](
    fn: Callable[P, Awaitable[R]],
) -> Callable[P, Awaitable[R]]:
    @functools.wraps(fn)
    async def call(*args: P.args, **kwargs: P.kwargs) -> R:
        network_wait(f"lms {fn.__name__}")
        return await fn(*args, **kwargs)

    return call


# Each read stands for a request to the platform: no database connection may be held meanwhile.
for _name, _read in list(vars(FakeProvider).items()):
    if inspect.iscoroutinefunction(_read):
        setattr(FakeProvider, _name, _over_the_network(_read))


# What the sync logs when it skipped a part (M09 table 5b): a test that meets one without
# asking for it (`expect_sync_failures`) fails, so a part can never fail unnoticed (M09 §11).
SYNC_FAILURES = frozenset({"lms.sync_stage_failed", "lms.sync_item_failed", "lms.provider_failed"})


class SyncFailures:
    """The sync failures logged during a test, in order (`expect_sync_failures`)."""

    def __init__(self) -> None:
        self.seen: list[dict[str, Any]] = []
        self.expected = False

    def __call__(self, _logger: Any, _method: str, event: Any) -> Any:
        if event.get("event") in SYNC_FAILURES:
            # Runs first: the context (the request id) is merged in further down the chain.
            self.seen.append({**structlog.contextvars.get_contextvars(), **event})
        return event

    def events(self) -> list[str]:
        return [e["event"] for e in self.seen]

    def items(self) -> list[tuple[str, str, str]]:
        """The items skipped: (kind, platform id, error code)."""
        return [
            (e["kind"], e["external_id"], e["code"])
            for e in self.seen
            if e["event"] == "lms.sync_item_failed"
        ]


Row = tuple[Any, ...]


def report(status: dict[str, Any]) -> set[Row]:
    """What `lms.sync.status` tells of the courses' last sync, by row of M09 表 5c: `(2|3|4,
    stage, code)` for Semestra's problems; `(5|6|7, parts, code)` for parts not read; `(8, area)`
    for a closed area; `(9, kind, title, code)` for an item not read."""
    out: set[Row] = set()
    for p in status["problems"]:
        row = 2 if p["ended"] else 4 if p["items"] or p["reads"] else 3
        out.add((row, p["stage"], p["code"]))
    for u in status["unreadable"]:
        match u["kind"]:
            case "parts":
                reason = rules.sync_reason(u["code"])
                row = 5 if u["parts"] == ["course"] and reason == "refused" else 6
                out.add(
                    (7 if row == 6 and reason == "refused" else row, tuple(u["parts"]), u["code"])
                )
            case "area":
                out.add((8, u["area"]))
            case _:
                out.add((9, u["kind"], u["title"], u["code"]))
    return out


def summary_of(status: dict[str, Any]) -> dict[str, Any]:
    """The status line's summary (`lms.sync.summary`) as the status's lists tell it."""
    shared = ("program_id", "provider", "connection_error", "courses", "synced_at", "syncing",
              "round", "calendar_waiting", "calendar_unreadable")  # fmt: skip
    asked = sum(len(i["conflicts"]) if i["kind"] == "conflict" else 1 for i in status["pending"])
    return {
        **{k: status.get(k) for k in shared},
        "waiting": asked + len(status["announcements"]),
        "problem_courses": sorted({p["course"] for p in status["problems"]}),
        "stale_courses": len({u["course_id"] for u in status["unreadable"] if u["kind"] != "area"}),
    }


def problems(status: dict[str, Any]) -> dict[str, str]:
    """Semestra's own problems of the last sync, by stage (表 5c, rows 2-4)."""
    return {p["stage"]: p["code"] for p in status["problems"]}


@pytest.fixture(autouse=True)
def _no_silent_failures(monkeypatch: pytest.MonkeyPatch) -> Iterator[SyncFailures]:
    seen = SyncFailures()
    configure = structlog.configure

    def watched(**kw: Any) -> None:  # the app configures logging when it starts
        if "processors" in kw:
            kw["processors"] = [seen, *(p for p in kw["processors"] if p is not seen)]
        configure(**kw)

    monkeypatch.setattr(structlog, "configure", watched)
    watched(processors=structlog.get_config()["processors"])
    yield seen
    configure(processors=[p for p in structlog.get_config()["processors"] if p is not seen])
    if seen.seen and not seen.expected:
        pytest.fail(f"the sync skipped a part without the test expecting it: {seen.seen}")


@pytest.fixture
def expect_sync_failures(_no_silent_failures: SyncFailures) -> SyncFailures:
    """The test means a part of the sync to fail: check what `seen` logged."""
    _no_silent_failures.expected = True
    return _no_silent_failures


# A value a write of the sync cannot take (`poison`): it stands for a bug, or another module
# refusing what the platform has.
POISON = "BOOM"


@pytest.fixture
def poison() -> Iterator[None]:
    """Any write of a sync row holding `POISON` fails, as a bug in that write would."""

    def check(session: Session, *_: Any) -> None:
        for obj in (*session.new, *session.dirty):
            values = [getattr(obj, name, None) for name in ("title", "external_name")]
            if isinstance(obj, LmsAssignment):
                values.append(obj.assignment.get("name"))
            if POISON in values:
                raise RuntimeError("a write that fails")

    event.listen(Session, "before_flush", check)
    yield
    event.remove(Session, "before_flush", check)


@pytest.fixture(autouse=True)
def _dns(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every host name the Canvas provider checks resolves to a public address (no DNS in
    tests)."""

    async def resolve(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    monkeypatch.setattr(canvas_module, "_resolve", resolve)


@pytest.fixture
def fake() -> Iterator[FakeProvider]:
    provider = FakeProvider()
    register_lms_provider(provider)
    yield provider
    unregister_lms_provider("fake")


# --- HTTP helpers ---------------------------------------------------------------------------


class Api:
    def __init__(self, client: AsyncClient, run_jobs: Callable[[], Awaitable[None]]) -> None:
        self.client = client
        self.run_jobs = run_jobs

    async def call(self, method: str, url: str, status: int = 200, **kwargs: Any) -> Any:
        r = await self.client.request(method, url, **kwargs)
        assert r.status_code == status, r.text
        return r.json()

    async def program(self) -> str:
        body = {"name": "BASc", "timezone": "America/Toronto"}
        return (await self.call("POST", "/programs", json=body))["id"]

    async def term(self, program_id: str) -> str:
        return (await self.call("POST", f"/programs/{program_id}/terms", json=WINTER))["term"]["id"]

    async def course(self, program_id: str, term_id: str, **body: Any) -> str:
        payload = {"title": "Computer Fundamentals", "code": "APS105H1", "term_ids": [term_id]}
        out = await self.call("POST", f"/programs/{program_id}/courses", json={**payload, **body})
        return out["id"]

    async def connection(self, token: str = "good-token-1", **body: Any) -> dict[str, Any]:  # noqa: S107
        payload = {
            "provider": "fake",
            "config": {"base_url": "https://fake.example.edu"},
            "credentials": {"token": token},
        }
        return await self.call("POST", "/lms/connections", json={**payload, **body})

    async def bind(self, program_id: str, connection_id: str, status: int = 200) -> Any:
        return await self.call(
            "PUT", f"/programs/{program_id}/lms-binding", status,
            json={"connection_id": connection_id},
        )  # fmt: skip

    async def link(self, course_id: str, external_id: str, status: int = 200, **body: Any) -> Any:
        return await self.call(
            "PUT", f"/courses/{course_id}/lms-link", status,
            json={"external_course_id": external_id, **body},
        )  # fmt: skip

    async def commit(self, session_id: str, status: int = 200, **body: Any) -> Any:
        return await self.call("POST", f"/imports/{session_id}:commit", status, json=body)

    async def sync(self, program_id: str, course_id: str | None = None) -> dict[str, Any]:
        """Syncs now, as the user's "Sync now" does, and returns the sync status after it, having
        checked that the status line's summary tells the same."""
        body = {"force": True, "course_id": course_id}
        await self.call("POST", f"/programs/{program_id}/lms/sync", json=body)
        await self.run_jobs()
        return await self.status(program_id)

    async def status(self, program_id: str) -> dict[str, Any]:
        """The Program's sync status (`lms.sync.status`), having checked that the status line's
        summary (`lms.sync.summary`) tells the same."""
        status = await self.call("GET", f"/programs/{program_id}/lms/sync")
        summary = await self.call("GET", f"/programs/{program_id}/lms/sync/summary")
        assert summary == summary_of(status)
        return status


@pytest.fixture
async def api(
    client: AsyncClient,
    make_user: MakeUser,
    login_as: LoginAs,
    run_jobs: Callable[[], Awaitable[None]],
    monkeypatch: pytest.MonkeyPatch,
) -> Api:
    # Tests sync again and again at the same moment; `test_sync.py` checks the cool-down.
    monkeypatch.setattr(schedule, "COOLDOWN", timedelta(0))
    await login_as(client, await make_user())
    return Api(client, run_jobs)


@pytest.fixture
def mock() -> Iterator[respx.MockRouter]:
    with respx.mock(assert_all_called=False, assert_all_mocked=True) as router:
        yield router  # pyright: ignore[reportReturnType]


def canvas_api(router: respx.MockRouter) -> None:
    """A small Canvas instance: one user, course 101 with a bit of everything."""
    api = f"{CANVAS}/api/v1"
    ok = lambda payload, **kw: Response(200, json=payload, **kw)  # noqa: E731
    router.get(f"{api}/users/self/profile").mock(
        return_value=ok({"id": 1, "name": "Ada Student", "avatar_url": "https://x/a.png"})
    )
    router.get(f"{api}/courses").mock(
        return_value=ok([
            {"id": 101, "name": "Computer Fundamentals", "course_code": "APS105H1 S",
             "term": {"name": "Winter 2026"}, "workflow_state": "available"},
        ])
    )  # fmt: skip
    router.get(f"{api}/courses/101").mock(
        return_value=ok({"id": 101, "name": "Computer Fundamentals", "course_code": "APS105H1 S",
                         "default_view": "modules", "apply_assignment_group_weights": True,
                         "syllabus_body": "<p>Syllabus</p>"})
    )  # fmt: skip
    router.get(f"{api}/courses/101/tabs").mock(
        return_value=ok([
            {"id": "home", "label": "Home", "position": 1, "type": "internal"},
            {"id": "context_external_tool_9", "label": "Zoom", "position": 3, "type": "external"},
            {"id": "people", "label": "People", "position": 2, "type": "internal"},
        ])
    )  # fmt: skip
    router.get(f"{api}/announcements").mock(
        return_value=ok([{"id": 5, "title": "Hello", "message": "<p>Hi</p>",
                          "posted_at": "2026-01-10T12:00:00Z", "html_url": f"{CANVAS}/a/5"}])
    )  # fmt: skip
    router.get(f"{api}/courses/101/assignment_groups").mock(
        return_value=ok([
            {"id": 1, "name": "Labs", "group_weight": 20, "assignments": [
                {"id": 11, "name": "Lab 1", "due_at": "2026-02-07T04:59:00Z",
                 "points_possible": 10, "html_url": f"{CANVAS}/courses/101/assignments/11",
                 "submission": {"workflow_state": "graded", "score": 9,
                                "graded_at": "2026-02-10T12:00:00Z"}},
            ]},
        ])
    )  # fmt: skip
    router.get(f"{api}/courses/101/assignments/11").mock(
        return_value=ok({"id": 11, "name": "Lab 1", "due_at": "2026-02-07T04:59:00Z",
                         "points_possible": 10, "assignment_group_id": 1,
                         "html_url": f"{CANVAS}/courses/101/assignments/11"})
    )  # fmt: skip
    router.get(f"{api}/courses/101/enrollments").mock(
        return_value=ok([{"id": 7, "type": "StudentEnrollment",
                          "grades": {"current_score": 90, "current_grade": "A"}}])
    )  # fmt: skip
    router.get(f"{api}/courses/101/modules").mock(
        return_value=ok([{"id": 3, "name": "Week 1", "position": 1, "items_count": 2}])
    )
    router.get(f"{api}/courses/101/modules/3/items").mock(
        return_value=ok([
            {"id": 30, "title": "Intro", "type": "Page", "page_url": "intro", "position": 1},
            {"id": 31, "title": "Slides", "type": "File", "content_id": 77, "position": 2},
        ])
    )  # fmt: skip
    router.get(f"{api}/courses/101/pages").mock(
        return_value=ok([{"page_id": 4, "url": "intro", "title": "Intro"}])
    )
    router.get(f"{api}/courses/101/pages/intro").mock(
        return_value=ok({"page_id": 4, "url": "intro", "title": "Intro", "body": "<p>Body</p>"})
    )
    router.get(f"{api}/courses/101/quizzes").mock(
        return_value=ok([{"id": 8, "title": "Quiz 1", "points_possible": 5}])
    )
    router.get(f"{api}/courses/101/files/77").mock(
        return_value=ok({"id": 77, "display_name": "slides.pdf", "content-type": "application/pdf",
                         "size": 4, "url": f"{CANVAS}/files/77/download?verifier=v"})
    )  # fmt: skip
    router.get(f"{CANVAS}/files/77/download").mock(
        return_value=Response(302, headers={"location": "https://cdn.inscloudgate.net/f/77"})
    )
    router.get("https://cdn.inscloudgate.net/f/77").mock(
        return_value=Response(200, content=b"%PDF")
    )
    router.get(f"{api}/courses/101/students/submissions").mock(
        return_value=ok([
            {"id": 70, "assignment_id": 11, "score": 9, "workflow_state": "graded",
             "submission_comments": [{"id": 5, "author_name": "Prof", "comment": "Nice",
                                      "created_at": "2026-02-10T12:00:00Z"}],
             "rubric_assessment": {"c1": {"points": 9, "rating_id": "r1"}}},
        ])
    )  # fmt: skip
    router.get(f"{api}/courses/101/assignments/11/submissions/self").mock(
        return_value=ok({"id": 70, "score": 9, "workflow_state": "graded"})
    )
    root = {"id": 50, "name": "course files", "full_name": "course files"}
    router.get(f"{api}/courses/101/folders/root").mock(return_value=ok(root))
    router.get(f"{api}/folders/50/folders").mock(return_value=ok([]))
    router.get(f"{api}/folders/50/files").mock(
        return_value=ok([{"id": 77, "display_name": "slides.pdf"}])
    )
    router.get(f"{api}/courses/101/folders").mock(
        return_value=ok([root, {"id": 51, "name": "Lectures", "full_name": "course files/Lectures",
                                "parent_folder_id": 50}])
    )  # fmt: skip
    router.get(f"{api}/courses/101/files").mock(
        return_value=ok([
            {"id": 77, "display_name": "slides.pdf", "folder_id": 51, "size": 4,
             "content-type": "application/pdf", "url": f"{CANVAS}/files/77/download?verifier=v"},
            {"id": 78, "display_name": "hidden.pdf", "folder_id": 99},
        ])
    )  # fmt: skip
    router.get(f"{api}/courses/101/discussion_topics").mock(
        return_value=ok([{"id": 60, "title": "Study group", "message": "<p>Who?</p>",
                          "discussion_subentry_count": 1, "author": {"display_name": "Bo"}}])
    )  # fmt: skip
    router.get(f"{api}/courses/101/discussion_topics/60").mock(
        return_value=ok({"id": 60, "title": "Study group", "message": "<p>Who?</p>",
                         "discussion_subentry_count": 1})
    )  # fmt: skip
    router.get(f"{api}/courses/101/discussion_topics/60/view").mock(
        return_value=ok({"participants": [{"id": 2, "display_name": "Cy"}],
                         "view": [{"id": 1, "user_id": 2, "message": "<p>Me</p>",
                                   "replies": [{"id": 2, "user_id": 2, "message": "<p>Too</p>"}]}]})
    )  # fmt: skip
    router.get(f"{api}/calendar_events").mock(
        return_value=ok([
            {"id": 900, "title": "Lecture", "start_at": "2026-01-12T14:00:00Z",
             "end_at": "2026-01-12T15:00:00Z", "context_code": "course_101"},
        ])
    )  # fmt: skip
