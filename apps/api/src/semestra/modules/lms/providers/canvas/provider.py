"""Canvas REST API v1 (M09 §2.3).

Every request goes through `core.http.safe_client` (the `Io` the module hands in): it refuses
private addresses where the connection is opened and never follows redirects. File downloads
follow redirects here, hop by hop, only to the instance itself or Canvas's file CDN, and check
each hop's address before connecting.
"""

import asyncio
import ipaddress
import re
import socket
from collections.abc import AsyncIterator, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, ClassVar, Literal, cast
from urllib.parse import quote, unquote, urljoin, urlsplit

import anyio
import httpx
from pydantic import BaseModel

from semestra.core.config import Settings
from semestra.core.errors import AppError
from semestra.core.http import egress_allowed
from semestra.modules.lms.answers import AreaResult, Gone, Unavailable
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.providers.base import Io, round_shared
from semestra.modules.lms.providers.canvas import answers, sign_in
from semestra.modules.lms.providers.canvas.config import (
    API_PREFIX,
    CanvasConfig,
    CanvasCredentials,
    mask_token,
    normalize_base_url,
    normalize_token,
)
from semestra.modules.lms.schemas.dto import (
    ALL_FEATURES,
    FRONT_PAGE_REF,
    Announcement,
    Assignment,
    Attachment,
    CommentAttachment,
    Completion,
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
    NavKind,
    NavTab,
    PageDetail,
    PageSummary,
    Quiz,
    RichText,
    RubricCriterion,
    RubricRating,
    RubricScore,
    ScoreStatistics,
    Submission,
    SubmissionComment,
    SubmissionDetail,
    SubmittedFile,
)

MAX_PAGES = 50
PER_PAGE = 100
MAX_REDIRECTS = 5
# Canvas accepts at most 10 context codes per calendar request.
CONTEXT_CODES_PER_REQUEST = 10
# Replies of one discussion read (`discussion`), in thread order.
DISCUSSION_MAX_ENTRIES = 100
# Where Canvas hands out file downloads besides the instance itself.
FILE_CDN_SUFFIXES = (
    ".instructure.com",
    ".canvas-user-content.com",
    ".inscloudgate.net",
    ".instructure-uploads.s3.amazonaws.com",
)
NAV_KINDS: dict[str, NavKind] = {
    k: k
    for k in (
        "home",
        "announcements",
        "assignments",
        "grades",
        "modules",
        "pages",
        "quizzes",
        "syllabus",
        "files",
        "discussions",
    )
}  # pyright: ignore[reportAssignmentType]
MODULE_ITEM_KINDS = {
    "Page": "page",
    "Assignment": "assignment",
    "Quiz": "quiz",
    "File": "file",
    "Discussion": "discussion",
    "SubHeader": "subheader",
    "ExternalUrl": "external_url",
    "ExternalTool": "external_tool",
}
# Group 1 is the course, group 2 the item.
LINK_PATTERNS: tuple[tuple[str, str], ...] = (
    (r"/courses/([^/]+)/pages/([^/?#]+)", "page"),
    (r"/courses/([^/]+)/wiki/([^/?#]+)", "page"),
    (r"/courses/([^/]+)/assignments/(\d+)", "assignment"),
    (r"/courses/([^/]+)/quizzes/(\d+)", "quiz"),
    (r"/courses/([^/]+)/files/(\d+)", "file"),
    (r"/courses/([^/]+)/modules/(\d+)", "module"),
    (r"/courses/([^/]+)/announcements/(\d+)", "announcement"),
    (r"/courses/([^/]+)/discussion_topics/(\d+)", "discussion"),
)


def _absolute(cfg: BaseModel, url: str | None) -> str | None:
    return urljoin(f"{_cfg(cfg).base_url}/", url) if url else None


def _cfg(cfg: BaseModel) -> CanvasConfig:
    return cast(CanvasConfig, cfg)


def _creds(creds: BaseModel) -> CanvasCredentials:
    return cast(CanvasCredentials, creds)


def _token(creds: BaseModel) -> str:
    return _creds(creds).access_token.get_secret_value()


def _utc_iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


def _text(value: Any) -> str | None:
    text = str(value).strip() if value is not None else ""
    return text or None


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except TypeError, ValueError:
        return None


def _int(value: Any, default: int = 0) -> int:
    number = _num(value)
    return int(number) if number is not None else default


def _opt_int(value: Any) -> int | None:
    number = _num(value)
    return int(number) if number is not None else None


def _has(value: Any, key: str) -> bool:
    """An object of the API, by the key every one of its kind has."""
    return isinstance(value, dict) and cast(dict[str, Any], value).get(key) is not None


def _dict(value: Any) -> dict[str, Any]:
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def _submission(s: dict[str, Any]) -> Submission:
    return Submission(
        submitted_at=s.get("submitted_at"),
        graded_at=s.get("graded_at"),
        score=_num(s.get("score")),
        grade=_text(s.get("grade")),
        late=bool(s.get("late")),
        missing=bool(s.get("missing")),
        attempt=_opt_int(s.get("attempt")),
        excused=bool(s.get("excused")),
        # Handed in after the last grade (a resubmission), or held for grading by hand.
        needs_grading=s.get("workflow_state") == "pending_review"
        or (s.get("workflow_state") == "submitted" and s.get("submitted_at") is not None),
    )


def _statistics(raw: Any) -> ScoreStatistics | None:
    """Canvas sends them only when the instructor allows and enough submissions are graded."""
    stats = _dict(raw)
    found = ScoreStatistics(
        mean=_num(stats.get("mean")), max=_num(stats.get("max")), min=_num(stats.get("min"))
    )
    return found if found.mean is not None else None


def _submitted_file(f: dict[str, Any]) -> SubmittedFile:
    return SubmittedFile(
        external_id=str(f.get("id") or ""),
        raw_kind="file",
        name=_text(f.get("display_name")) or _text(f.get("filename")) or str(f.get("id") or ""),
        mime_type=_text(f.get("content-type")),
        size_bytes=_opt_int(f.get("size")),
        download_url=_text(f.get("url")),
    )


def _rubric(raw: Any) -> list[RubricCriterion]:
    out: list[RubricCriterion] = []
    for c in cast(list[Any], raw if isinstance(raw, list) else []):
        c = _dict(c)
        if not c.get("id"):
            continue
        out.append(
            RubricCriterion(
                id=str(c["id"]),
                description=_text(c.get("description")) or "",
                long_description=_text(c.get("long_description")),
                points=_num(c.get("points")),
                ratings=[
                    RubricRating(
                        id=_text(_dict(r).get("id")),
                        description=_text(_dict(r).get("description")) or "",
                        points=_num(_dict(r).get("points")),
                    )
                    for r in cast(list[Any], c.get("ratings") or [])
                ],
            )
        )
    return out


# What a submission read includes: the teacher's comments and the rubric assessment.
FEEDBACK = [("include[]", "submission_comments"), ("include[]", "rubric_assessment")]


def _comment(c: dict[str, Any], user_id: str | None) -> SubmissionComment:
    files = [
        CommentAttachment(name=_text(_dict(f).get("display_name")), url=_text(_dict(f).get("url")))
        for f in cast(list[Any], c.get("attachments") or [])
    ]
    media = _dict(c.get("media_comment"))
    if media:
        files.append(
            CommentAttachment(
                name=_text(media.get("display_name")), url=_text(media.get("url")), media=True
            )
        )
    author = _text(c.get("author_id"))
    return SubmissionComment(
        id=_text(c.get("id")),
        author=_text(c.get("author_name")),
        own=author is not None and author == user_id,
        comment=_text(c.get("comment")) or "",
        created_at=c.get("created_at"),
        attachments=files,
    )


def _assignment(a: dict[str, Any], group: dict[str, Any], weighted: bool) -> Assignment:
    """An assignment as Canvas lists it in its group (`assignment_groups?include[]=assignments`)
    or gives it alone; the group's weight only when the course weighs its groups."""
    sub = a.get("submission")
    return Assignment(
        external_id=str(a.get("id") or ""),
        web_url=_text(a.get("html_url")),
        raw_kind="quiz" if a.get("is_quiz_assignment") else "assignment",
        name=_text(a.get("name")) or str(a.get("id") or ""),
        html=_text(a.get("description")),
        due_at=a.get("due_at"),
        unlock_at=a.get("unlock_at"),
        lock_at=a.get("lock_at"),
        points=_num(a.get("points_possible")),
        group_id=_text(group.get("id")),
        group_name=_text(group.get("name")),
        group_weight=_num(group.get("group_weight")) if weighted else None,
        submission_types=[str(t) for t in a.get("submission_types") or []],
        submission=_submission(_dict(sub)) if isinstance(sub, dict) else None,
        published=a.get("published", True) is not False,
        updated_at=a.get("updated_at"),
        locked=bool(a.get("locked_for_user")),
        lock_explanation=_text(a.get("lock_explanation")),
        allowed_attempts=_opt_int(a.get("allowed_attempts")),
        allowed_extensions=[str(x) for x in a.get("allowed_extensions") or []],
        statistics=_statistics(a.get("score_statistics")),
        rubric=_rubric(a.get("rubric")),
        quiz_id=_text(a.get("quiz_id")),
    )


def _submission_detail(r: dict[str, Any], assignment_id: str) -> SubmissionDetail:
    user_id = _text(r.get("user_id"))
    return SubmissionDetail(
        external_id=str(r.get("id") or assignment_id),
        raw_kind="submission",
        assignment_id=assignment_id,
        **_submission(r).model_dump(),
        seconds_late=_opt_int(r.get("seconds_late")) or None,
        points_deducted=_num(r.get("points_deducted")) or None,
        submission_type=_text(r.get("submission_type")),
        body=_text(r.get("body")),
        url=_text(r.get("url")),
        files=[
            _submitted_file(_dict(f))
            for f in cast(list[Any], r.get("attachments") or [])
            if _dict(f).get("id")
        ],
        comments=[
            _comment(_dict(c), user_id) for c in cast(list[Any], r.get("submission_comments") or [])
        ],
        rubric_scores=[
            RubricScore(
                criterion_id=str(cid),
                points=_num(_dict(v).get("points")),
                rating_id=_text(_dict(v).get("rating_id")),
                comments=_text(_dict(v).get("comments")),
            )
            for cid, v in _dict(r.get("rubric_assessment")).items()
        ],
    )


DEFAULT_PORTS = {"https": 443, "http": 80}


def _origin(url: str) -> str:
    """scheme://host[:port]; "" for a URL that doesn't parse (a bad host or port in course HTML),
    so it never matches the Canvas origin."""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return ""
    scheme = parts.scheme.lower()
    if port == DEFAULT_PORTS.get(scheme):
        port = None  # https://x:443 and https://x are the same origin
    return f"{scheme}://{(parts.hostname or '').lower()}{f':{port}' if port else ''}"


def _body(response: httpx.Response) -> str:
    try:
        return response.text
    except httpx.ResponseNotRead:  # a streamed download: the headers have to do
        return ""


def _map_status(response: httpx.Response) -> AppError | None:
    status = response.status_code
    if status < 300:
        return None
    if status < 400:
        # The API never redirects; a redirect means the address is not a Canvas API (a login
        # page, another site).
        return lms_error("lms.invalid_config", field="base_url", reason="redirect")
    if status == 401:
        # A bad or expired token gets `WWW-Authenticate: Bearer`; a 401 without it is Canvas
        # refusing one resource (a locked page or file) to a signed-in user.
        if "www-authenticate" in response.headers:
            return lms_error("lms.invalid_credentials")
        return lms_error("lms.forbidden")
    if status == 403:
        # Canvas throttles with 403 "(Rate Limit Exceeded)" unless the site opts into 429
        # (request_throttle.rb); X-Rate-Limit-Remaining is sent on every response, so only an
        # empty bucket counts.
        remaining = _num(response.headers.get("x-rate-limit-remaining"))
        if (remaining is not None and remaining <= 0) or "Rate Limit Exceeded" in _body(response):
            return lms_error("lms.rate_limited", retry_after=60)
        return lms_error("lms.forbidden")
    if status == 404:
        # Canvas answers 404 both for an item that does not exist and for a list of an area the
        # instructor hid (`tab_enabled?`); the module tells the two apart (`reads._read`).
        return lms_error("lms.not_found")
    if status == 429:
        retry = _int(response.headers.get("retry-after"), 60)
        return lms_error("lms.rate_limited", retry_after=retry)
    return lms_error("lms.unreachable", upstream_status=status)


def _next_link(response: httpx.Response) -> str | None:
    return response.links.get("next", {}).get("url")


async def _resolve(host: str, port: int) -> list[str]:
    try:
        infos = await anyio.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        raise lms_error("lms.unreachable") from None
    return [str(info[4][0]) for info in infos]


async def _check_host(settings: Settings, url: str) -> None:
    """The address a redirect points at must be one `safe_client` may dial (it checks again on
    connect)."""
    parts = urlsplit(url)
    host = parts.hostname
    if not host:
        raise lms_error("lms.blocked_address")
    try:
        ipaddress.ip_address(host)
        addresses = [host]
    except ValueError:
        try:
            port = parts.port
        except ValueError:  # malformed or out of range
            raise lms_error("lms.blocked_address") from None
        addresses = await _resolve(host, port or 443)
    allowed = (egress_allowed(a, allow_private=settings.allow_private_egress) for a in addresses)
    if not addresses or not all(allowed):
        raise lms_error("lms.blocked_address")


def _issued_expiry(value: object) -> datetime | None:
    """When a token made in the sign-in window expires, as Canvas answered it."""
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return at if at.tzinfo else at.replace(tzinfo=UTC)


class CanvasProvider:
    kind: ClassVar[str] = "canvas"
    display_name: ClassVar[str] = "Canvas"
    config_model: ClassVar[type[BaseModel]] = CanvasConfig
    credentials_model: ClassVar[type[BaseModel]] = CanvasCredentials
    features: ClassVar[frozenset[LmsFeature]] = ALL_FEATURES

    # --- config ---------------------------------------------------------------------------

    def normalize_config(self, raw: dict[str, Any], settings: Settings) -> BaseModel:
        return CanvasConfig(base_url=normalize_base_url(str(raw.get("base_url") or ""), settings))

    def normalize_credentials(self, raw: dict[str, Any]) -> BaseModel:
        value = raw.get("access_token")
        issued = raw.get("issued") == "window"
        return CanvasCredentials.model_validate(
            {
                "access_token": normalize_token(str(value or "")),
                "expires_at": _issued_expiry(raw.get("expires_at")) if issued else None,
                "issued": issued,
            }
        )

    def mask_credentials(self, creds: BaseModel) -> dict[str, str]:
        if sign_in.refreshable(_creds(creds)):
            return {"method": "sign_in"}
        hint = {"access_token": mask_token(_token(creds))}
        expires_at = _creds(creds).expires_at
        if expires_at is not None:
            hint["expires_at"] = expires_at.isoformat()
        return hint

    # --- signing in on the school's page (self-hosting, `sign_in.py`) ----------------------

    def sign_in_enabled(self, settings: Settings) -> bool:
        return settings.lms_canvas_sign_in

    async def start_sign_in(self, io: Io, cfg: BaseModel) -> str:
        client_id, _ = await sign_in.mobile_client(io, _cfg(cfg))
        return sign_in.authorize_url(_cfg(cfg), client_id)

    async def finish_sign_in(self, io: Io, cfg: BaseModel, pasted: str, now: datetime) -> BaseModel:
        return await sign_in.exchange(io, _cfg(cfg), pasted, now)

    def credentials_stale(self, creds: BaseModel, now: datetime) -> bool:
        return sign_in.stale(_creds(creds), now)

    def can_refresh(self, creds: BaseModel) -> bool:
        return sign_in.refreshable(_creds(creds))

    def can_revoke(self, creds: BaseModel) -> bool:
        return _creds(creds).issued or self.can_refresh(creds)

    def same_sign_in(self, a: BaseModel, b: BaseModel) -> bool:
        return sign_in.same(_creds(a), _creds(b))

    async def refresh_credentials(
        self, io: Io, cfg: BaseModel, creds: BaseModel, now: datetime
    ) -> BaseModel:
        return await sign_in.refresh(io, _cfg(cfg), _creds(creds), now)

    async def revoke_credentials(
        self, io: Io, cfg: BaseModel, creds: BaseModel, now: datetime
    ) -> None:
        if _creds(creds).issued:
            await sign_in.delete_issued(io, _cfg(cfg), _creds(creds))
        else:
            await sign_in.revoke(io, _cfg(cfg), _creds(creds), now)

    def web_base(self, cfg: BaseModel) -> str:
        return f"{_cfg(cfg).base_url}/"

    def rewrite_internal_link(self, cfg: BaseModel, url: str) -> InternalRef | None:
        if _origin(url) != _origin(_cfg(cfg).base_url):
            return None
        path = urlsplit(url).path.removeprefix(API_PREFIX)
        for pattern, kind in LINK_PATTERNS:
            match = re.search(pattern, path)
            if match:
                return InternalRef(
                    kind=kind,  # pyright: ignore[reportArgumentType]
                    ref=unquote(match.group(2)),
                    course=unquote(match.group(1)),
                )
        return None

    def image_formula(self, cfg: BaseModel, url: str) -> str | None:
        # The rich content editor draws a formula as `/equation_images/<LaTeX>`, the LaTeX
        # URL-encoded twice.
        if _origin(url) != _origin(_cfg(cfg).base_url):
            return None
        match = re.fullmatch(r"/equation_images/([^/]+)", urlsplit(url).path)
        return unquote(unquote(match.group(1))).strip() or None if match else None

    # --- transport ------------------------------------------------------------------------

    async def _send(
        self,
        io: Io,
        url: str,
        token: str | None,
        params: Any = None,
        *,
        stream: bool = False,
        method: str = "GET",
    ) -> httpx.Response:
        headers = {"Accept": "application/json"}
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        try:
            request = io.client.build_request(method, url, params=params, headers=headers)
            if io.gate is None:
                return await io.client.send(request, stream=stream)
            async with io.gate.slot(held=token is not None) as place:
                response = await io.client.send(request, stream=stream)
                # Sent with every API answer: what is left of the token's bucket (`gate.py`).
                await place.left(_num(response.headers.get("x-rate-limit-remaining")))
            return response
        except AppError as exc:
            if exc.code == "common.egress_blocked":
                raise lms_error("lms.blocked_address") from None
            raise
        except httpx.HTTPError:
            raise lms_error("lms.unreachable") from None

    async def _get(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        path: str,
        params: Any = None,
        *,
        key: str | None = "id",
    ) -> Any:
        """One object, which has `key` (None: any JSON). Anything else is an answer not
        understood (M09 table 2, row 19), never an empty one."""
        url = f"{_cfg(cfg).base_url}{API_PREFIX}{path}"
        response = await self._send(io, url, _token(creds), params)
        if error := _map_status(response):
            raise error
        try:
            payload = response.json()
        except ValueError:
            raise lms_error("lms.unreachable", reason="payload") from None
        if key is not None and not _has(payload, key):
            raise lms_error("lms.unreachable", reason="payload")
        return payload

    async def _list(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        path: str,
        params: Any = None,
        *,
        key: str = "id",
    ) -> list[dict[str, Any]]:
        """Follows `Link: rel=next` (same origin only) up to MAX_PAGES pages. Each page is a
        list of objects that have `key`: anything else is an answer not understood (M09 table 2,
        row 19), never a shorter list (which would tell what is missing is gone)."""
        base = _cfg(cfg).base_url
        url: str | None = f"{base}{API_PREFIX}{path}"
        query: Any = [*(params or []), ("per_page", PER_PAGE)]
        items: list[dict[str, Any]] = []
        pages = 0
        while url is not None:
            if pages == MAX_PAGES:
                io.truncated = True
                break
            response = await self._send(io, url, _token(creds), query)
            if error := _map_status(response):
                raise error
            try:
                payload = response.json()
            except ValueError:
                raise lms_error("lms.unreachable", reason="payload") from None
            if not isinstance(payload, list) or not all(_has(p, key) for p in payload):
                raise lms_error("lms.unreachable", reason="payload")
            items += cast(list[dict[str, Any]], payload)
            pages += 1
            url = _next_link(response)
            if url is not None and _origin(url) != _origin(base):
                url = None
            query = None  # the next link carries the query
        return items

    # --- reads ----------------------------------------------------------------------------

    async def validate(self, io: Io, cfg: BaseModel, creds: BaseModel) -> ConnectionSummary:
        profile = await self._get(io, cfg, creds, "/users/self/profile")
        if not isinstance(profile, dict):
            raise lms_error("lms.unreachable", reason="payload")
        data = cast(dict[str, Any], profile)
        return ConnectionSummary(
            account_name=_text(data.get("name")) or _text(data.get("short_name")),
            avatar_url=_text(data.get("avatar_url")),
            instance_name=urlsplit(_cfg(cfg).base_url).hostname,
        )

    def _course(self, cfg: BaseModel, data: dict[str, Any], now: datetime) -> LmsCourse:
        term = data.get("term") if isinstance(data.get("term"), dict) else None
        term_data = cast(dict[str, Any], term or {})
        course = LmsCourse(
            external_id=str(data.get("id") or ""),
            web_url=f"{_cfg(cfg).base_url}/courses/{data.get('id')}",
            raw_kind="course",
            code=_text(data.get("course_code")),
            name=_text(data.get("name")) or str(data.get("id") or ""),
            term=_text(term_data.get("name")),
            start_at=data.get("start_at") or term_data.get("start_at"),
            end_at=data.get("end_at") or term_data.get("end_at"),
            default_view=_text(data.get("default_view")),
        )
        ended = course.end_at is not None and course.end_at < now
        course.is_current = data.get("workflow_state") != "completed" and not ended
        return course

    async def list_courses(
        self, io: Io, cfg: BaseModel, creds: BaseModel, *, include_past: bool
    ) -> list[LmsCourse]:
        params: list[tuple[str, Any]] = [("include[]", "term")]
        if not include_past:
            params.append(("enrollment_state", "active"))
        now = datetime.now(UTC)
        rows = await self._list(io, cfg, creds, "/courses", params)
        if include_past:
            # Without enrollment_state Canvas lists only current-ish enrollments; finished
            # courses come from enrollment_state=completed (courses_controller#index).
            seen = {r.get("id") for r in rows}
            done = await self._list(
                io, cfg, creds, "/courses", [*params, ("enrollment_state", "completed")]
            )
            rows += [r for r in done if r.get("id") not in seen]
        courses = [self._course(cfg, r, now) for r in rows if r.get("id") and r.get("name")]
        if not include_past:
            for course in courses:
                course.is_current = True
        return courses

    async def _course_record(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> dict[str, Any]:
        """The course object, with what every reader of it needs (its term, the syllabus, the
        group weights): read once per sync round (`Io.shared`), not once per reader."""

        async def read() -> dict[str, Any]:
            return cast(
                dict[str, Any],
                await self._get(
                    io,
                    cfg,
                    creds,
                    f"/courses/{quote(course_id)}",
                    [("include[]", "term"), ("include[]", "syllabus_body")],
                ),
            )

        if io.shared is None:
            return await read()
        key = ("canvas.course", course_id)
        if (task := io.shared.get(key)) is None:
            task = io.shared[key] = asyncio.ensure_future(read())
        try:
            return await task
        except BaseException:
            # A read that failed is read again by the next reader (after renewed credentials).
            if io.shared.get(key) is task:
                del io.shared[key]
            raise

    async def get_course(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> LmsCourse:
        data = await self._course_record(io, cfg, creds, course_id)
        return self._course(cfg, cast(dict[str, Any], data), datetime.now(UTC))

    async def navigation(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[NavTab]:
        rows = await self._list(io, cfg, creds, f"/courses/{quote(course_id)}/tabs")
        tabs: list[NavTab] = []
        for r in rows:
            tab_id = str(r.get("id") or "")
            kind: NavKind = (
                "external" if r.get("type") == "external" else NAV_KINDS.get(tab_id, "unknown")
            )
            tabs.append(
                NavTab(
                    external_id=tab_id,
                    # `html_url` is relative in the Tab object (`/courses/1/external_tools/4`).
                    web_url=_absolute(cfg, _text(r.get("full_url")) or _text(r.get("html_url"))),
                    raw_kind=_text(r.get("type")),
                    kind=kind,
                    label=_text(r.get("label")) or tab_id,
                    position=_int(r.get("position")),
                    hidden=bool(r.get("hidden")) or r.get("visibility") == "none",
                )
            )
        return sorted(tabs, key=lambda t: t.position)

    @round_shared
    async def announcements(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        course_ids: Sequence[str],
        *,
        since: datetime,
    ) -> list[Announcement]:
        now = datetime.now(UTC)
        start = since
        rows: list[tuple[str, dict[str, Any]]] = []
        ids = list(dict.fromkeys(course_ids))
        for i in range(0, len(ids), CONTEXT_CODES_PER_REQUEST):
            chunk = ids[i : i + CONTEXT_CODES_PER_REQUEST]
            params = [
                *(("context_codes[]", f"course_{c}") for c in chunk),
                # Full UTC times: a bare date is midnight in the user's Canvas time zone, which
                # would leave out what was posted between `since` and that midnight.
                ("start_date", _utc_iso(start)),
                ("end_date", _utc_iso(now + timedelta(days=1))),
            ]
            for r in await self._list(io, cfg, creds, "/announcements", params):
                # `context_code` says which course; a request for one course needs no telling.
                context = str(r.get("context_code") or "").removeprefix("course_")
                rows.append((context or (chunk[0] if len(chunk) == 1 else ""), r))
        out = [
            Announcement(
                external_id=str(r.get("id") or ""),
                external_course_id=course,
                web_url=_text(r.get("html_url")),
                raw_kind="announcement",
                title=_text(r.get("title")) or "",
                html=_text(r.get("message")),
                author=_text(cast(dict[str, Any], r.get("author") or {}).get("display_name"))
                if isinstance(r.get("author"), dict)
                else _text(r.get("user_name")),
                posted_at=r.get("posted_at") or r.get("created_at"),
                updated_at=r.get("last_reply_at") or r.get("updated_at"),
                unread=r.get("read_state") == "unread",
                attachments=[
                    Attachment(
                        external_id=str(f.get("id")),
                        name=_text(f.get("display_name")) or _text(f.get("filename")) or "",
                        mime_type=_text(f.get("content-type")),
                        size_bytes=_int(f.get("size")) if f.get("size") is not None else None,
                        download_url=_text(f.get("url")),
                        updated_at=f.get("updated_at"),
                        content_at=f.get("modified_at"),
                    )
                    for f in cast(list[dict[str, Any]], r.get("attachments") or [])
                    if isinstance(f, dict) and f.get("id") is not None
                ],
            )
            for course, r in rows
        ]
        return sorted(out, key=lambda a: a.posted_at or now, reverse=True)

    @round_shared
    async def assignments(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Assignment]:
        course, groups = await asyncio.gather(
            self._course_record(io, cfg, creds, course_id),
            self._list(
                io,
                cfg,
                creds,
                f"/courses/{quote(course_id)}/assignment_groups",
                [
                    ("include[]", "assignments"),
                    ("include[]", "submission"),
                    ("include[]", "score_statistics"),
                ],
            ),
        )
        weighted = bool(cast(dict[str, Any], course).get("apply_assignment_group_weights"))
        return [
            _assignment(a, group, weighted)
            for group in groups
            for a in cast(list[dict[str, Any]], group.get("assignments") or [])
        ]

    async def assignment(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, assignment_id: str
    ) -> Assignment:
        r = await self._get(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/assignments/{quote(assignment_id)}",
            [("include[]", "submission")],
        )
        a = _dict(r)
        return _assignment(a, {"id": a.get("assignment_group_id")}, weighted=False)

    def item_answer(self, error: AppError, *, area: AreaResult | None) -> Gone | Unavailable:
        return answers.item_answer(error, area=area)

    def area_answer(
        self, error: AppError, *, nav_closed: bool | None
    ) -> Literal["hidden", "unavailable"]:
        return answers.area_answer(error, nav_closed=nav_closed)

    @round_shared
    async def course_total(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> CourseTotal | None:
        enrollments = await self._list(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/enrollments",
            [("user_id", "self"), ("type[]", "StudentEnrollment")],
        )
        for e in enrollments:  # one student enrollment is enough for the course total
            grades = cast(dict[str, Any], e.get("grades") or {})
            return CourseTotal(
                score=_num(grades.get("current_score")), grade=_text(grades.get("current_grade"))
            )
        return None

    @round_shared
    async def modules(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Module]:
        # Items inline save one request per module; Canvas may leave them out of a big module.
        rows = await self._list(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/modules",
            [("include[]", "items"), ("include[]", "content_details")],
        )
        base = _cfg(cfg).base_url
        return [
            Module(
                external_id=str(r.get("id") or ""),
                web_url=f"{base}/courses/{course_id}/modules#module_{r.get('id')}",
                raw_kind="module",
                name=_text(r.get("name")) or "",
                position=_int(r.get("position")),
                state=_text(r.get("state")) or _text(r.get("workflow_state")),
                unlock_at=r.get("unlock_at"),
                item_count=_int(r.get("items_count")),
                completed_at=r.get("completed_at"),
                prerequisite_module_ids=[str(i) for i in r.get("prerequisite_module_ids") or []],
                require_sequential_progress=bool(r.get("require_sequential_progress")),
                items=[self._module_item(_dict(i)) for i in r["items"]]
                if isinstance(r.get("items"), list)
                else None,
            )
            for r in rows
        ]

    async def module_items(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, module_id: str
    ) -> list[ModuleItem]:
        rows = await self._list(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/modules/{quote(module_id)}/items",
            [("include[]", "content_details")],
        )
        return [self._module_item(r) for r in rows]

    def _module_item(self, r: dict[str, Any]) -> ModuleItem:
        raw = str(r.get("type") or "")
        kind = MODULE_ITEM_KINDS.get(raw, "unknown")
        target: InternalRef | None = None
        if kind == "page" and r.get("page_url"):
            target = InternalRef(kind="page", ref=str(r["page_url"]))
        elif kind in ("assignment", "quiz", "file", "discussion") and r.get("content_id"):
            target = InternalRef(kind=kind, ref=str(r["content_id"]))  # pyright: ignore[reportArgumentType]
        requirement = _dict(r.get("completion_requirement"))
        details = _dict(r.get("content_details"))
        return ModuleItem(
            external_id=str(r.get("id") or ""),
            web_url=_text(r.get("html_url")),
            raw_kind=raw or None,
            title=_text(r.get("title")) or "",
            kind=kind,  # pyright: ignore[reportArgumentType]
            position=_int(r.get("position")),
            indent=_int(r.get("indent")),
            target=target,
            external_url=_text(r.get("external_url")),
            completion=Completion(
                type=str(requirement["type"]),
                min_score=_num(requirement.get("min_score")),
                completed=bool(requirement.get("completed")),
            )
            if requirement.get("type")
            else None,
            locked=bool(details.get("locked_for_user")),
            lock_explanation=_text(details.get("lock_explanation")),
            due_at=details.get("due_at"),
            points=_num(details.get("points_possible")),
        )

    def _page_summary(self, r: dict[str, Any]) -> PageSummary:
        return PageSummary(
            external_id=str(r.get("page_id") or r.get("url") or ""),
            web_url=_text(r.get("html_url")),
            raw_kind="page",
            ref=str(r.get("url") or r.get("page_id") or ""),
            title=_text(r.get("title")) or "",
            updated_at=r.get("updated_at"),
            front_page=bool(r.get("front_page")),
        )

    @round_shared
    async def pages(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[PageSummary]:
        rows = await self._list(
            io, cfg, creds, f"/courses/{quote(course_id)}/pages", [("sort", "title")], key="url"
        )
        return [self._page_summary(r) for r in rows]

    async def page(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, page_ref: str
    ) -> PageDetail:
        path = (
            f"/courses/{quote(course_id)}/front_page"
            if page_ref == FRONT_PAGE_REF
            else f"/courses/{quote(course_id)}/pages/{quote(page_ref, safe='')}"
        )
        r = cast(dict[str, Any], await self._get(io, cfg, creds, path, key="url"))
        summary = self._page_summary(r)
        return PageDetail(
            **summary.model_dump(),
            html=_text(r.get("body")),
            locked=bool(r.get("locked_for_user")),
            lock_explanation=_text(r.get("lock_explanation")),
        )

    def _discussion(self, r: dict[str, Any]) -> Discussion:
        author = r.get("author")
        return Discussion(
            external_id=str(r.get("id") or ""),
            web_url=_text(r.get("html_url")),
            raw_kind="announcement" if r.get("is_announcement") else "discussion",
            title=_text(r.get("title")) or "",
            html=_text(r.get("message")),
            author=_text(cast(dict[str, Any], author).get("display_name"))
            if isinstance(author, dict)
            else _text(r.get("user_name")),
            posted_at=r.get("posted_at") or r.get("created_at"),
            last_reply_at=r.get("last_reply_at"),
            reply_count=_int(r.get("discussion_subentry_count")),
            locked=bool(r.get("locked_for_user")),
            lock_explanation=_text(r.get("lock_explanation")),
        )

    async def discussions(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[Discussion]:
        rows = await self._list(io, cfg, creds, f"/courses/{quote(course_id)}/discussion_topics")
        return [self._discussion(r) for r in rows if not r.get("is_announcement")]

    async def discussion(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, topic_id: str
    ) -> DiscussionDetail:
        base = f"/courses/{quote(course_id)}/discussion_topics/{quote(topic_id, safe='')}"
        topic = self._discussion(cast(dict[str, Any], await self._get(io, cfg, creds, base)))
        entries: list[DiscussionEntry] = []
        truncated = False
        if topic.reply_count and not topic.locked:
            # The full thread (`/view`) names authors only in `participants`.
            view = _dict(await self._get(io, cfg, creds, f"{base}/view", key=None))
            names = {
                str(p.get("id")): _text(p.get("display_name"))
                for p in cast(list[dict[str, Any]], view.get("participants") or [])
            }

            def walk(rows: list[dict[str, Any]], depth: int) -> None:
                nonlocal truncated
                for r in rows:
                    if len(entries) >= DISCUSSION_MAX_ENTRIES:
                        truncated = True
                        return
                    if not r.get("deleted"):
                        entries.append(
                            DiscussionEntry(
                                author=names.get(str(r.get("user_id"))),
                                html=_text(r.get("message")),
                                created_at=r.get("created_at"),
                                depth=depth,
                            )
                        )
                    walk(cast(list[dict[str, Any]], r.get("replies") or []), depth + 1)

            walk(cast(list[dict[str, Any]], view.get("view") or []), 0)
        return DiscussionDetail(**topic.model_dump(), entries=entries, entries_truncated=truncated)

    async def quizzes(self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str) -> list[Quiz]:
        rows = await self._list(io, cfg, creds, f"/courses/{quote(course_id)}/quizzes")
        return [
            Quiz(
                external_id=str(r.get("id") or ""),
                web_url=_text(r.get("html_url")),
                raw_kind=_text(r.get("quiz_type")) or "quiz",
                title=_text(r.get("title")) or "",
                html=_text(r.get("description")),
                due_at=r.get("due_at"),
                unlock_at=r.get("unlock_at"),
                lock_at=r.get("lock_at"),
                points=_num(r.get("points_possible")),
                question_count=_int(r.get("question_count")) if r.get("question_count") else None,
                time_limit=_opt_int(r.get("time_limit")),
                allowed_attempts=_opt_int(r.get("allowed_attempts")),
                locked=bool(r.get("locked_for_user")),
                lock_explanation=_text(r.get("lock_explanation")),
                assignment_id=_text(r.get("assignment_id")),
            )
            for r in rows
        ]

    async def syllabus(self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str) -> RichText:
        r = await self._course_record(io, cfg, creds, course_id)
        if "syllabus_body" not in r:
            # Not given to this user at all (no right to read it): unknown, not "no syllabus";
            # an empty or null field is the platform saying there is none (M09 table 2, row 22).
            raise lms_error("lms.forbidden")
        return RichText(
            html=_text(r.get("syllabus_body")),
            web_url=f"{_cfg(cfg).base_url}/courses/{course_id}/assignments/syllabus",
        )

    async def file(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, file_id: str
    ) -> FileMeta:
        r = cast(
            dict[str, Any],
            await self._get(io, cfg, creds, f"/courses/{quote(course_id)}/files/{quote(file_id)}"),
        )
        return self._file_meta(cfg, course_id, r, file_id)

    def _file_meta(
        self, cfg: BaseModel, course_id: str, r: dict[str, Any], file_id: str = ""
    ) -> FileMeta:
        file_id = str(r.get("id") or file_id)
        return FileMeta(
            external_id=file_id,
            web_url=f"{_cfg(cfg).base_url}/courses/{course_id}/files/{file_id}",
            raw_kind="file",
            name=_text(r.get("display_name")) or _text(r.get("filename")) or file_id,
            mime_type=_text(r.get("content-type")),
            size_bytes=_int(r.get("size")) if r.get("size") is not None else None,
            updated_at=r.get("updated_at"),
            content_at=r.get("modified_at"),
            locked=bool(r.get("locked_for_user")),
            download_url=_text(r.get("url")),
        )

    def _folder(self, cfg: BaseModel, course_id: str, r: dict[str, Any]) -> Folder:
        # `full_name` starts with the root folder's name ("course files/Lectures").
        full = _text(r.get("full_name")) or ""
        _, _, below = full.partition("/")
        folder_id = str(r.get("id") or "")
        return Folder(
            external_id=folder_id,
            web_url=f"{_cfg(cfg).base_url}/courses/{course_id}/files/folder/{quote(below)}"
            if below
            else f"{_cfg(cfg).base_url}/courses/{course_id}/files",
            raw_kind="folder",
            name=_text(r.get("name")) or folder_id,
            path=below,
            parent_id=_text(r.get("parent_folder_id")),
            files_count=_int(r.get("files_count")),
            folders_count=_int(r.get("folders_count")),
            locked=bool(r.get("locked_for_user")),
        )

    async def folder(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, folder_id: str | None
    ) -> FolderListing:
        """A folder of the course's files (the root when `folder_id` is None). The folder is
        looked up under the course first, so only that course's folders can be listed."""
        course = quote(course_id)
        raw = await self._get(
            io, cfg, creds, f"/courses/{course}/folders/{quote(folder_id or 'root')}"
        )
        current = self._folder(cfg, course_id, _dict(raw))
        fid = quote(current.external_id)
        folders, files = await asyncio.gather(
            self._list(io, cfg, creds, f"/folders/{fid}/folders"),
            self._list(io, cfg, creds, f"/folders/{fid}/files", [("sort", "name")]),
        )
        trail = [current]
        if current.path:
            # Every folder from the root down, in one request.
            by_path = "/".join(quote(p, safe="") for p in current.path.split("/") if p)
            rows = await self._get(
                io, cfg, creds, f"/courses/{course}/folders/by_path/{by_path}", key=None
            )
            trail = [
                self._folder(cfg, course_id, _dict(r))
                for r in cast(list[Any], rows if isinstance(rows, list) else [])
            ] or trail
        return FolderListing(
            folder=current,
            trail=trail,
            folders=[
                self._folder(cfg, course_id, f) for f in folders if not f.get("hidden_for_user")
            ],
            files=[
                self._file_meta(cfg, course_id, f) for f in files if not f.get("hidden_for_user")
            ],
        )

    @round_shared
    async def course_files(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[FileMeta]:
        course = quote(course_id)
        folders, files = await asyncio.gather(
            self._list(io, cfg, creds, f"/courses/{course}/folders"),
            self._list(io, cfg, creds, f"/courses/{course}/files", [("sort", "name")]),
        )
        paths = {
            str(f.get("id")): self._folder(cfg, course_id, f).path
            for f in folders
            if not f.get("hidden_for_user")
        }
        parents = {str(f.get("id")): _text(f.get("parent_folder_id")) for f in folders}

        def chain(folder: str) -> list[str]:
            """The folder's ids below the root, from the top (as `folder_path` names them)."""
            ids: list[str] = []
            while folder and (up := parents.get(folder)) and folder not in ids:
                ids.insert(0, folder)
                folder = up
            return ids

        out: list[FileMeta] = []
        for r in files:
            folder = str(r.get("folder_id") or "")
            # A file in a folder hidden from students is hidden too.
            if r.get("hidden_for_user") or (folder and folder not in paths):
                continue
            meta = self._file_meta(cfg, course_id, r)
            meta.folder_path = paths.get(folder) or None
            meta.folder_ids = chain(folder) if meta.folder_path else []
            out.append(meta)
        return out

    async def search_files(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, term: str
    ) -> list[FileMeta]:
        rows = await self._list(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/files",
            [("search_term", term), ("sort", "name")],
        )
        return [self._file_meta(cfg, course_id, r) for r in rows if not r.get("hidden_for_user")]

    async def submission(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, assignment_id: str
    ) -> SubmissionDetail:
        r = await self._get(
            io,
            cfg,
            creds,
            f"/courses/{quote(course_id)}/assignments/{quote(assignment_id)}/submissions/self",
            FEEDBACK,
        )
        return _submission_detail(_dict(r), assignment_id)

    @round_shared
    async def submissions(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str
    ) -> list[SubmissionDetail]:
        # Without `student_ids` Canvas lists the caller's own submissions.
        rows = await self._list(
            io, cfg, creds, f"/courses/{quote(course_id)}/students/submissions", FEEDBACK
        )
        return [
            _submission_detail(r, str(r["assignment_id"])) for r in rows if r.get("assignment_id")
        ]

    async def mark_announcement_read(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, announcement_id: str
    ) -> None:
        url = (
            f"{_cfg(cfg).base_url}{API_PREFIX}/courses/{quote(course_id)}"
            f"/discussion_topics/{quote(announcement_id)}/read"
        )
        response = await self._send(io, url, _token(creds), method="PUT")
        if error := _map_status(response):
            raise error

    def _allowed_hop(self, base: str, url: str) -> bool:
        if _origin(url) == _origin(base):
            return True
        parts = urlsplit(url)
        host = (parts.hostname or "").lower()
        return parts.scheme == "https" and any(
            host == s.lstrip(".") or host.endswith(s) for s in FILE_CDN_SUFFIXES
        )

    async def open_file(
        self, io: Io, cfg: BaseModel, creds: BaseModel, course_id: str, file: FileMeta
    ) -> AsyncIterator[bytes]:
        meta = file
        if meta.locked or not meta.download_url:
            raise lms_error("lms.forbidden")
        base = _cfg(cfg).base_url
        url = urljoin(f"{base}/", meta.download_url)
        for _ in range(MAX_REDIRECTS + 1):
            if not self._allowed_hop(base, url):
                raise lms_error("lms.blocked_address")
            await _check_host(io.settings, url)
            same = _origin(url) == _origin(base)
            response = await self._send(io, url, _token(creds) if same else None, stream=True)
            if 300 <= response.status_code < 400:
                location = response.headers.get("location")
                await response.aclose()
                if not location:
                    raise lms_error("lms.unreachable", reason="redirect")
                url = urljoin(url, location)
                continue
            if error := _map_status(response):
                await response.aclose()
                raise error
            try:
                async for chunk in response.aiter_bytes():
                    yield chunk
            except httpx.HTTPError:
                raise lms_error("lms.unreachable") from None
            finally:
                await response.aclose()
            return
        raise lms_error("lms.unreachable", reason="redirects")

    @round_shared
    async def calendar_events(
        self,
        io: Io,
        cfg: BaseModel,
        creds: BaseModel,
        course_ids: Sequence[str],
    ) -> list[LmsCalendarEvent]:
        out: list[LmsCalendarEvent] = []
        ids = list(dict.fromkeys(course_ids))
        for i in range(0, len(ids), CONTEXT_CODES_PER_REQUEST):
            chunk = ids[i : i + CONTEXT_CODES_PER_REQUEST]
            params: list[tuple[str, Any]] = [
                ("type", "event"),
                ("all_events", "true"),
                *(("context_codes[]", f"course_{c}") for c in chunk),
            ]
            for r in await self._list(io, cfg, creds, "/calendar_events", params):
                event = self._calendar_event(r)
                if event is not None:
                    out.append(event)
        return out

    def _calendar_event(self, r: dict[str, Any]) -> LmsCalendarEvent | None:
        # An event for one section has the section as its context and the course as its
        # effective one (M09 表 2 第 18 行).
        context = str(r.get("context_code") or "")
        if context.startswith("course_section_"):
            context = str(r.get("effective_context_code") or "")
        start = r.get("start_at")
        if not context.startswith("course_") or context.startswith("course_section_") or not start:
            return None
        return LmsCalendarEvent(
            external_id=str(r.get("id") or ""),
            web_url=_text(r.get("html_url")),
            raw_kind="event",
            external_course_id=context.removeprefix("course_"),
            title=_text(r.get("title")) or "",
            html=_text(r.get("description")),
            location=_text(r.get("location_name")),
            start_at=start,
            end_at=r.get("end_at"),
            all_day=bool(r.get("all_day")),
            all_day_date=r.get("all_day_date") if r.get("all_day") else None,
        )
