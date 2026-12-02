"""Announcements of linked courses (M09 §4.3).

The course sync's announcements stage reads each course's announcements from the platform and
keeps them in `lms_announcements`, following the platform's edits and deletions; the course and
term announcements pages, the cards and Sem read the stored rows, so they show without the
platform and without waiting on it. What the stage finds on its first read of a course is kept
as read and not reported (linking a course is quiet); what it finds later is unread, and new
posts are reported to M18 as notices of the run.

Whether the user read one is the app's own (`read_at`): opening it marks it. While the user
allows writes (`lms.allow_writes`) and the platform supports it, opening it also marks it read
on the platform, and the stage takes the platform's read marks back. With writes off neither
side touches the other.

Platform links in the HTML stay marked as the cleaning left them (`data-lms-kind` /
`data-lms-ref`); reads add `targets`, what each one is in the app (a course file, the assessment
or to-do an assignment became), worked out when read, since the files and imports change after
the announcement was stored.
"""

import html as htmllib
import re
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, get_args

import structlog
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.sqlite import insert

from semestra.core.context import Ctx, run_as_system
from semestra.core.errors import AppError
from semestra.core.events import events, spawn
from semestra.modules.academics import service as academics
from semestra.modules.files import sources as files
from semestra.modules.lms import html, refs, service
from semestra.modules.lms.errors import lms_error
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAnnouncementFlag,
    LmsCourseLink,
    LmsImportedRef,
    LmsMaterial,
)
from semestra.modules.lms.providers import Call
from semestra.modules.lms.schemas.agent import (
    LmsFlaggedAnnouncement,
    LmsFlaggedInput,
    LmsFlaggedList,
)
from semestra.modules.lms.schemas.dto import Announcement, Attachment, FileMeta
from semestra.modules.lms.schemas.io import (
    AnnouncementAttachment,
    AnnouncementFlagInput,
    AnnouncementList,
    AnnouncementTask,
    AnnouncementTaskInput,
    AnnouncementTasks,
    AppTarget,
    CourseAnnouncement,
    CourseUnread,
    LinkTarget,
    NotRead,
    TermAnnouncementList,
    UnreadCounts,
)
from semestra.modules.lms.service import Bound
from semestra.modules.lms.settings import writes_allowed
from semestra.modules.lms.sync import (
    Notice,
    Shared,
    StageResult,
    active_course_ids,
    hold,
    one_item,
    register_sync_stage,
)
from semestra.modules.lms.sync_round import Asked, SyncRound, one_by_one
from semestra.modules.tasks import service as tasks
from semestra.modules.tasks.schemas import Task, TaskFields

log = structlog.get_logger()

# How far back the stage reads. Announcements posted before that stay as they are: the platform
# was not asked about them.
LOOKBACK = timedelta(days=180)
AREA = "announcements"
KIND = "announcement"
# A new announcement posted longer ago than this is not reported (the course was paused, the
# server was down): it is still unread.
STALE = timedelta(days=2)
# The course's stored announcements changed (the stage, a read mark): {course_id, program_id}.
UPDATED = "lms.announcement.updated"
events.coalesce(UPDATED)

# The to-do made from an announcement ("Add to to-dos"): one per announcement, its
# `source_ref` names the announcement in its course (`task_ref`).
TASK_SOURCE = "lms_announcement"
TASK_REF = re.compile(r"^lms:(?P<course>[^:]+):announcement:(?P<id>.+)$")


def task_ref(link: LmsCourseLink, external_id: str) -> str:
    """What a to-do made from an announcement is known by: the announcement's id in its course
    (the same LMS course linked in two Programs is two courses here). It survives relinking the
    course, and a backup restore remaps the course id in it (courses come in before to-dos)."""
    return f"lms:{link.course_id}:announcement:{external_id}"


_MARK = re.compile(r'data-lms-kind="([^"]*)" data-lms-ref="([^"]*)"')


# --- the sync stage -------------------------------------------------------------------------


async def stage(ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> StageResult:
    now = ctx.now
    since = _since(sync_round, now)
    ext = link.external_course_id

    async def read_list() -> tuple[list[Announcement], bool]:
        return await service.call(
            ctx, b, lambda i: b.provider.announcements(i, b.cfg, b.creds, [ext], since=since)
        )

    got = await sync_round.area(ctx, link, b, AREA, read_list, truncated=lambda r: r[1])
    found = got[0] if got is not None else []
    listed = {a.external_id for a in found}
    # Not listed this round: gone only as `rules.presence` says (one read alone when the list is
    # closed); posted before the window, never asked about.
    stored = list(
        await ctx.db.scalars(select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id))
    )
    unlisted = {
        r.external_id: (r.posted_at is not None and r.posted_at < since)
        for r in stored
        if r.external_id not in listed
    }
    gone = await _gone(ctx, link, b, sync_round, unlisted)
    await hold(ctx, link)
    await sync_round.save(ctx, link, ["announcement"])
    rows = {
        r.external_id: r
        for r in await ctx.db.scalars(
            select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id)
        )
    }
    first = link.watched_at is None

    async def marks() -> bool:
        return "mark_read" in b.provider.features and await writes_allowed(ctx)

    platform_marks = Shared(marks)
    result = StageResult()
    changed = False
    seen: set[str] = set()
    posted: list[LmsAnnouncement] = []  # new and reported: read for changed dates
    for a in found:
        if not a.external_id or a.external_course_id not in ("", ext) or a.external_id in seen:
            continue
        seen.add(a.external_id)
        async with one_item(ctx, link, result, KIND, a.external_id, a.title) as item:
            wrote, news, row = await _write(
                ctx, link, b, a, rows.get(a.external_id), first, platform_marks
            )
        if item.ok:
            changed |= wrote
            result.notices += news
            if news:
                posted.append(row)
    # Gone from the platform: deleted with it, quietly.
    for external_id in gone:
        if (row := rows.get(external_id)) is None or external_id in seen:
            continue
        async with one_item(ctx, link, result, KIND, external_id, row.title) as item:
            await ctx.db.delete(row)
            await ctx.db.execute(_flag_query(link.course_id, external_id, delete))
            await ctx.db.flush()
        changed |= item.ok
    # A first read of a course whose list was closed has read nothing yet.
    if got is not None:
        link.watched_at = now
    # The first read also changes what the lists say (no longer "not read yet").
    if changed or first:
        await _updated(ctx, link)
    return result


async def _write(
    ctx: Ctx,
    link: LmsCourseLink,
    b: Bound,
    a: Announcement,
    row: LmsAnnouncement | None,
    first: bool,
    platform_marks: Shared[bool],
) -> tuple[bool, list[Notice], LmsAnnouncement]:
    """Keeps one listed announcement as the platform has it: whether anything changed, the
    notice of a new one, and its row."""
    now, ext = ctx.now, link.external_course_id
    values = {
        "title": a.title,
        "html": b.clean(a.html, a.web_url, ext),
        "author": a.author,
        "web_url": a.web_url,
        "posted_at": a.posted_at,
        "updated_at": a.updated_at,
        "attachments": [_kept(x) for x in a.attachments],
    }
    changed = False
    news: list[Notice] = []
    if row is None:
        row = LmsAnnouncement(
            user_id=ctx.user_id,
            link_id=link.id,
            external_id=a.external_id,
            read_at=now if first else None,
            **values,
        )
        ctx.db.add(row)
        changed = True
        if not first and (a.posted_at is None or a.posted_at >= now - STALE):
            news.append(Notice("announcement", a.external_id, a.title))
    else:
        for name, value in values.items():
            if getattr(row, name) != value:
                setattr(row, name, value)
                changed = True
    if not a.unread and row.read_at is None and await platform_marks.get():
        row.read_at = now
        changed = True
    await ctx.db.flush()
    return changed, news, row


def _kept(x: Attachment) -> dict[str, Any]:
    """An attachment as the mirror keeps it: with what is not sent (its download address, when
    it changed)."""
    return x.model_dump(mode="json") | {
        "download_url": x.download_url,
        "updated_at": x.updated_at.isoformat() if x.updated_at else None,
        "content_at": x.content_at.isoformat() if x.content_at else None,
    }


def attachment_files(row: LmsAnnouncement) -> list[FileMeta]:
    """The files attached to a kept announcement, as files (M09 §4.6 table 4d row 7): from what
    the announcement gave, no lookup."""
    return [
        FileMeta(
            external_id=str(x.get("external_id")),
            name=str(x.get("name") or x.get("external_id")),
            mime_type=x.get("mime_type"),
            size_bytes=x.get("size_bytes"),
            download_url=x.get("download_url"),
            updated_at=x.get("updated_at"),
            content_at=x.get("content_at"),
        )
        for x in row.attachments
        if x.get("external_id") is not None
    ]


async def _gone(
    ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound, unlisted: dict[str, bool]
) -> set[str]:
    """Of the stored announcements not listed this round (each with whether it was posted
    before the window read), the ones gone from the platform (M09 table 3c, `SyncRound.judge`).
    One is read on its own when the provider reads discussions."""
    ext = link.external_course_id
    readable = "discussions" in b.provider.features

    async def one(kind: str, topic: str) -> object:
        del kind
        got, _ = await service.call(
            ctx, b, lambda i: b.provider.discussion(i, b.cfg, b.creds, ext, topic)
        )
        return got

    asked = [
        Asked(KIND, e, readable=readable, before_lookback=before) for e, before in unlisted.items()
    ]
    judged = await sync_round.judge(ctx, link, b, asked, areas=[AREA], read=one_by_one(one))
    return {e for (_, e), verdict in judged.verdicts.items() if verdict == "gone"}


async def _updated(ctx: Ctx, link: LmsCourseLink) -> None:
    await events.publish(ctx, UPDATED, {"course_id": link.course_id, "program_id": link.program_id})


async def _announces(ctx: Ctx, link: LmsCourseLink, b: Bound) -> bool:
    del ctx, link
    return "announcements" in b.provider.features


def _since(sync_round: SyncRound, now: datetime) -> datetime:
    """The window the list reads, from when the round began (the same for `_reads`)."""
    return (sync_round.started or now) - LOOKBACK


def _reads(link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> list[Call]:
    del b
    since = _since(sync_round, datetime.now(UTC))
    return [Call("announcements", ([link.external_course_id],), {"since": since})]


register_sync_stage(
    "announcements", stage, order=40, enabled=_announces, parts=(AREA,), reads=_reads
)


# --- reads ----------------------------------------------------------------------------------


async def course_list(ctx: Ctx, course_id: str, since: datetime | None = None) -> AnnouncementList:
    link = await service.link_row(ctx, course_id)
    if link is None:
        raise lms_error("lms.course_not_linked")
    query = select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id)
    if since is not None:
        query = query.where(LmsAnnouncement.posted_at > since)
    rows = list(await ctx.db.scalars(query))
    return AnnouncementList(
        items=await _out(ctx, rows, [link]), not_read=await _not_read(ctx, [link])
    )


async def term_list(ctx: Ctx, term_id: str) -> TermAnnouncementList:
    links = await service.term_links(ctx, term_id)
    rows = list(
        await ctx.db.scalars(
            select(LmsAnnouncement).where(LmsAnnouncement.link_id.in_([li.id for li in links]))
        )
    )
    return TermAnnouncementList(
        items=await _out(ctx, rows, links),
        linked_course_ids=sorted(li.course_id for li in links),
        not_read=await _not_read(ctx, links),
    )


async def _not_read(ctx: Ctx, links: Sequence[LmsCourseLink]) -> NotRead | None:
    """Why the announcements of these courses are not here yet: a course the sync has never read
    that it will read (`waiting`), or won't on its own because its term ended (`ended`, a manual
    sync still reads it) or its sync is off (`paused`). None: every course was read (or its
    platform has no announcements)."""
    unread = [
        li
        for li in links
        if li.watched_at is None
        and "announcements"
        in service.provider_features(
            (await service.get_connection_row(ctx, li.connection_id)).provider
        )
    ]
    if not unread:
        return None
    active = await active_course_ids(ctx)
    reasons = {
        "paused" if not li.sync_enabled else "waiting" if li.course_id in active else "ended"
        for li in unread
    }
    return next(r for r in get_args(NotRead) if r in reasons)


async def attachment_meta(ctx: Ctx, course_id: str, file_id: str) -> FileMeta | None:
    """An attachment of one of the course's stored announcements, as the file proxy opens it:
    from the address the announcement gave (no file lookup, which a course with its files
    hidden refuses). None: not an attachment kept here."""
    link = await service.link_row(ctx, course_id)
    if link is None:
        return None
    rows = await ctx.db.scalars(select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id))
    for row in rows:
        for meta in attachment_files(row):
            if meta.external_id == file_id and meta.download_url:
                return meta
    return None


async def find(ctx: Ctx, course_id: str, external_id: str) -> CourseAnnouncement:
    link = await service.link_row(ctx, course_id)
    row = await _row(ctx, link, external_id) if link is not None else None
    if link is None or row is None:
        raise lms_error("lms.not_found")
    return (await _out(ctx, [row], [link]))[0]


async def unread(ctx: Ctx, program_id: str, term_id: str | None) -> UnreadCounts:
    links = (
        await service.term_links(ctx, term_id)
        if term_id is not None
        else await service.program_links(ctx, program_id)
    )
    by_link = {li.id: li.course_id for li in links if li.program_id == program_id}
    counts = await ctx.db.execute(
        select(LmsAnnouncement.link_id, func.count())
        .where(
            LmsAnnouncement.user_id == ctx.user_id,
            LmsAnnouncement.link_id.in_(list(by_link)),
            LmsAnnouncement.read_at.is_(None),
        )
        .group_by(LmsAnnouncement.link_id)
    )
    return UnreadCounts(
        items=[CourseUnread(course_id=by_link[link_id], unread=n) for link_id, n in counts]
    )


async def _row(ctx: Ctx, link: LmsCourseLink, external_id: str) -> LmsAnnouncement | None:
    return await ctx.db.scalar(
        select(LmsAnnouncement).where(
            LmsAnnouncement.link_id == link.id, LmsAnnouncement.external_id == external_id
        )
    )


async def _out(
    ctx: Ctx, rows: Sequence[LmsAnnouncement], links: Iterable[LmsCourseLink]
) -> list[CourseAnnouncement]:
    """The rows newest first, with what their links and attachments are in the app."""
    by_id = {li.id: li for li in links}
    rows = sorted(rows, key=lambda r: r.posted_at.timestamp() if r.posted_at else 0, reverse=True)
    marks = {r.id: _marks(r.html) for r in rows}
    asked: dict[str, set[tuple[str, str]]] = {}
    for r in rows:
        wanted = asked.setdefault(r.link_id, set())
        wanted.update(marks[r.id])
        wanted.update(("file", str(x.get("external_id"))) for x in r.attachments)
    targets = await _targets(ctx, by_id, asked)
    refs = {r.id: task_ref(by_id[r.link_id], r.external_id) for r in rows}
    flags = await _flags(ctx, {by_id[r.link_id].course_id for r in rows})
    made = await tasks.existing_by_source(ctx, ((TASK_SOURCE, ref) for ref in refs.values()))
    out: list[CourseAnnouncement] = []
    for r in rows:
        mine = targets.get(r.link_id, {})
        course_id = by_id[r.link_id].course_id
        task = made.get((TASK_SOURCE, refs[r.id]))
        out.append(
            CourseAnnouncement(
                external_id=r.external_id,
                course_id=course_id,
                web_url=r.web_url,
                title=r.title,
                html=r.html,
                text=" ".join((html.to_text(r.html) or "").split()),
                author=r.author,
                posted_at=r.posted_at,
                updated_at=r.updated_at,
                unread=r.read_at is None,
                flagged=(course_id, r.external_id) in flags,
                task_id=task.id if task is not None else None,
                attachments=[
                    AnnouncementAttachment.model_validate(
                        {**x, "file": mine.get(("file", str(x.get("external_id"))))}
                    )
                    for x in r.attachments
                ],
                targets=[
                    LinkTarget(kind=kind, ref=ref, target=mine[(kind, ref)])
                    for kind, ref in dict.fromkeys(marks[r.id])
                    if (kind, ref) in mine
                ],
            )
        )
    return out


def _marks(html: str | None) -> list[tuple[str, str]]:
    """The platform links the cleaning marked in `html`, as `(kind, ref)`."""
    return [(htmllib.unescape(k), htmllib.unescape(v)) for k, v in _MARK.findall(html or "")]


async def link_targets(ctx: Ctx, link: LmsCourseLink, html: str | None) -> list[LinkTarget]:
    """What the platform links marked in `html` (an item of `link`'s course) are in the app."""
    marks = _marks(html)
    if not marks:
        return []
    mine = (await _targets(ctx, {link.id: link}, {link.id: set(marks)})).get(link.id, {})
    return [
        LinkTarget(kind=kind, ref=ref, target=mine[(kind, ref)])
        for kind, ref in dict.fromkeys(marks)
        if (kind, ref) in mine
    ]


async def _targets(
    ctx: Ctx, links: dict[str, LmsCourseLink], asked: dict[str, set[tuple[str, str]]]
) -> dict[str, dict[tuple[str, str], AppTarget]]:
    """What each `(kind, external id)` asked of a link is in the app, by link id: files and
    pages the course's files have, assignments imported. Anything else is left out."""
    out: dict[str, dict[tuple[str, str], AppTarget]] = {}
    materials: dict[str, list[tuple[str, tuple[str, str]]]] = {}
    for link_id, wanted in asked.items():
        materials_of = {ref for kind, ref in wanted if kind in ("file", "page")}
        assignments = {ref for kind, ref in wanted if kind == "assignment"}
        if materials_of:
            for m in await ctx.db.scalars(
                select(LmsMaterial).where(
                    LmsMaterial.link_id == link_id,
                    LmsMaterial.kind.in_(("file", "page")),
                    LmsMaterial.external_id.in_(materials_of),
                    LmsMaterial.item_id.is_not(None),
                )
            ):
                if (m.kind, m.external_id) in wanted and m.item_id is not None:
                    materials.setdefault(m.item_id, []).append((link_id, (m.kind, m.external_id)))
        if assignments:
            for r in await ctx.db.scalars(
                select(LmsImportedRef).where(
                    LmsImportedRef.link_id == link_id,
                    LmsImportedRef.external_id.in_(assignments),
                    LmsImportedRef.target_id.is_not(None),
                )
            ):
                if r.target_kind in ("assessment", "task") and r.target_id is not None:
                    out.setdefault(link_id, {})[("assignment", r.external_id)] = AppTarget(
                        kind=r.target_kind,  # pyright: ignore[reportArgumentType]
                        id=r.target_id,
                        course_id=links[link_id].course_id,
                    )
    for item in await files.find_items(ctx, list(materials)):
        for link_id, key in materials[item.id]:
            out.setdefault(link_id, {})[key] = AppTarget(
                kind="file", id=item.id, course_id=item.course_id, folder_id=item.folder_id
            )
    return out


# --- writes ---------------------------------------------------------------------------------


async def mark_read(ctx: Ctx, course_id: str, external_id: str) -> CourseAnnouncement:
    """Marks it read here, and on the platform when the user allows writes: after the commit,
    in the background (best effort: it is read here either way), so the platform's answer never
    holds the database's write lock."""
    write_back = await writes_allowed(ctx)  # read before the first write
    link = await service.link_row(ctx, course_id)
    row = await _row(ctx, link, external_id) if link is not None else None
    if link is None or row is None:
        raise lms_error("lms.not_found")
    if row.read_at is None:
        row.read_at = ctx.now
        await _updated(ctx, link)
        if write_back:
            state, user_id = ctx.state, ctx.user_id

            async def after() -> None:
                spawn(
                    state,
                    run_as_system(
                        state, user_id, lambda sys: _mark_on_platform(sys, course_id, external_id)
                    ),
                )

            ctx.after_commit.append(after)
    return (await _out(ctx, [row], [link]))[0]


async def _mark_on_platform(ctx: Ctx, course_id: str, external_id: str) -> None:
    link = await service.link_row(ctx, course_id)
    if link is None:
        return
    try:
        b = await service.bound(ctx, await service.get_connection_row(ctx, link.connection_id))
        if "mark_read" not in b.provider.features:
            return
        await service.call(
            ctx,
            b,
            lambda i: b.provider.mark_announcement_read(
                i, b.cfg, b.creds, link.external_course_id, external_id
            ),
        )
    except AppError as exc:
        log.info("lms.mark_read_failed", code=exc.code, course_id=link.course_id)


async def _linked_row(
    ctx: Ctx, course_id: str, external_id: str
) -> tuple[LmsCourseLink, LmsAnnouncement]:
    link = await service.link_row(ctx, course_id)
    row = await _row(ctx, link, external_id) if link is not None else None
    if link is None or row is None:
        raise lms_error("lms.not_found")
    return link, row


def _flag_query(course_id: str, external_id: str, verb: Any = select) -> Any:
    return verb(LmsAnnouncementFlag).where(
        LmsAnnouncementFlag.course_id == course_id,
        LmsAnnouncementFlag.external_id == external_id,
    )


async def _flags(ctx: Ctx, course_ids: Iterable[str]) -> set[tuple[str, str]]:
    """The flagged announcements of these courses, as (course id, platform id)."""
    rows = await ctx.db.execute(
        select(LmsAnnouncementFlag.course_id, LmsAnnouncementFlag.external_id).where(
            LmsAnnouncementFlag.course_id.in_(list(course_ids))
        )
    )
    return {(c, e) for c, e in rows}


async def set_flag(ctx: Ctx, inp: AnnouncementFlagInput) -> CourseAnnouncement:
    """Flags it, or takes the flag off: the app's own, the platform is not told (M09 §4.3)."""
    link, row = await _linked_row(ctx, inp.course_id, inp.announcement_id)
    # One statement either way: the page and Sem flagging it at once both succeed.
    if inp.flagged:
        stmt: Any = (
            insert(LmsAnnouncementFlag)
            .values(
                user_id=ctx.user_id,
                course_id=link.course_id,
                external_id=row.external_id,
                flagged_at=ctx.now,
            )
            .on_conflict_do_nothing()
        )
    else:
        stmt = _flag_query(link.course_id, row.external_id, delete)
    if (await ctx.db.execute(stmt)).rowcount:  # pyright: ignore[reportAttributeAccessIssue]
        await _updated(ctx, link)
    return (await _out(ctx, [row], [link]))[0]


async def preview_flag(ctx: Ctx, inp: AnnouncementFlagInput) -> dict[str, Any]:
    """The assistant's confirmation card (M12 §3.5): the announcement by its title."""
    link, row = await _linked_row(ctx, inp.course_id, inp.announcement_id)
    flagged = await ctx.db.scalar(_flag_query(link.course_id, row.external_id)) is not None
    return {
        "target": row.title,
        "changes": [{"field": "flagged", "before": flagged, "after": inp.flagged}],
    }


async def add_task(ctx: Ctx, inp: AnnouncementTaskInput) -> Task:
    """A to-do in the announcement's course that links back to it (M09 §4.3). An announcement
    has one: asked again, the one it has is given."""
    link, row = await _linked_row(ctx, inp.course_id, inp.announcement_id)
    fields = TaskFields(
        title=inp.title,
        due_date=inp.due_date,
        due_time=inp.due_time,
        priority=inp.priority,
        flagged=inp.flagged,
        repeat=inp.repeat,
        location=inp.location,
        course_id=link.course_id,
        source_kind=TASK_SOURCE,
        source_ref=task_ref(link, row.external_id),
    )
    made = await tasks.create_tasks(ctx, link.program_id, [fields])
    await _updated(ctx, link)
    if made.created:
        return made.created[0]
    return await tasks.item_out(ctx, await tasks.get_item_row(ctx, made.skipped[0].task_id))


async def task_targets(ctx: Ctx, program_id: str) -> AnnouncementTasks:
    """Which announcement each to-do made from one is: what its link opens. One no longer kept
    (deleted on the platform) is still given: its course's page says it was deleted. While its
    course is not linked the course has no announcements here, so the to-do has no link; it
    comes back when the course is linked again."""
    made = await tasks.program_by_source_kind(ctx, program_id, TASK_SOURCE)
    if not made:
        return AnnouncementTasks(items=[])
    linked = {li.course_id for li in await service.program_links(ctx, program_id)}
    items: list[AnnouncementTask] = []
    for t in made:
        if not t.source_ref or (m := TASK_REF.match(t.source_ref)) is None:
            continue
        if m["course"] in linked:
            items.append(
                AnnouncementTask(task_id=t.id, course_id=m["course"], announcement_id=m["id"])
            )
    return AnnouncementTasks(items=items)


async def flagged(ctx: Ctx, inp: LmsFlaggedInput) -> LmsFlaggedList:
    """The flagged announcements of a Program, a term or a course, most recently flagged
    first."""
    if inp.course_id is not None:
        link = await service.link_row(ctx, inp.course_id)
        links = [link] if link is not None and link.program_id == inp.program_id else []
    elif inp.term_id is not None:
        links = [
            li
            for li in await service.term_links(ctx, inp.term_id)
            if li.program_id == inp.program_id
        ]
    else:
        links = list(await service.program_links(ctx, inp.program_id))
    by_id = {li.id: li for li in links}
    rows = await ctx.db.execute(
        select(LmsAnnouncement, LmsAnnouncementFlag.flagged_at)
        .join(LmsCourseLink, LmsCourseLink.id == LmsAnnouncement.link_id)
        .join(
            LmsAnnouncementFlag,
            (LmsAnnouncementFlag.course_id == LmsCourseLink.course_id)
            & (LmsAnnouncementFlag.external_id == LmsAnnouncement.external_id),
        )
        .where(LmsAnnouncement.link_id.in_(list(by_id)))
        .order_by(LmsAnnouncementFlag.flagged_at.desc())
    )
    courses = {
        c.id: c.code or c.title
        for c in await academics.courses_by_id(ctx, [li.course_id for li in links])
    }
    return LmsFlaggedList(
        items=[
            LmsFlaggedAnnouncement(
                ref=refs.make("announcement", r.external_id),
                course_id=by_id[r.link_id].course_id,
                course=courses.get(by_id[r.link_id].course_id, ""),
                title=r.title,
                posted_at=r.posted_at,
                flagged_at=flagged_at,
            )
            for r, flagged_at in rows
        ]
    )
