"""The announcements stage of the course sync (M09 §4.7): keeps the course's announcements as the
platform has them (`LmsAnnouncement`), those posted within `LOOKBACK`.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select

from semestra.core.context import Ctx, SyncCtx
from semestra.modules.lms.announcements import (
    AREA,
    KIND,
    changed_event,
    flag_query,
    kept_attachment,
)
from semestra.modules.lms.connection import calls
from semestra.modules.lms.connection.calls import Bound
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsCourseLink,
)
from semestra.modules.lms.providers import Call
from semestra.modules.lms.schemas.dto import Announcement
from semestra.modules.lms.settings import writes_allowed
from semestra.modules.lms.sync.round import Asked, SyncRound, one_by_one
from semestra.modules.lms.sync.stage import (
    Notice,
    Part,
    Shared,
    StageResult,
    SyncStage,
    cleaned,
    cleaned_html,
    hold,
    mirror,
)

# How far back the stage reads. Announcements posted before that stay as they are: the platform
# was not asked about them.
LOOKBACK = timedelta(days=180)

# A new announcement posted longer ago than this is not reported (the course was paused, the
# server was down): it is still unread.
STALE = timedelta(days=2)


async def stage(ctx: Ctx, link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> StageResult:
    now = ctx.now
    since = _since(sync_round, now)
    ext = link.external_course_id

    async def read_list() -> tuple[list[Announcement], bool]:
        return await calls.call(
            ctx, b, lambda i: b.provider.announcements(i, b.cfg, b.creds, [ext], since=since)
        )

    got = await sync_round.area(ctx, link, b, AREA, read_list, truncated=lambda r: r[1])
    found = got[0] if got is not None else []
    listed = {a.external_id for a in found}
    # Not listed this round: gone only as `rules.presence` says (one read alone when the list is
    # closed); posted before the window, never asked about.
    stored = await ctx.run(_stored, link)
    unlisted = {
        r.external_id: (r.posted_at is not None and r.posted_at < since)
        for r in stored
        if r.external_id not in listed
    }
    gone = await _gone(ctx, link, b, sync_round, unlisted)
    own = [a for a in found if a.external_course_id in ("", ext)]
    html = await cleaned(b, own, ext, lambda a: a.html)
    return await ctx.run(_apply, link, b, sync_round, own, html, gone, got is not None)


def _stored(ctx: SyncCtx, link: LmsCourseLink) -> list[LmsAnnouncement]:
    return list(ctx.db.scalars(select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id)))


def _apply(
    ctx: SyncCtx,
    link: LmsCourseLink,
    b: Bound,
    sync_round: SyncRound,
    found: list[Announcement],
    html: dict[str, str | Exception | None],
    gone: set[str],
    read: bool,
) -> StageResult:
    """What the stage read, written under the write lock."""
    hold(ctx, link, b.row)
    sync_round.save(ctx, link, ["announcement"])
    rows = {
        r.external_id: r
        for r in ctx.db.scalars(select(LmsAnnouncement).where(LmsAnnouncement.link_id == link.id))
    }
    first = link.watched_at is None

    def marks(c: SyncCtx) -> bool:
        return "mark_read" in b.provider.features and writes_allowed(c)

    platform_marks = Shared(marks)

    def write(a: Announcement, row: LmsAnnouncement | None) -> tuple[bool, list[Notice]]:
        return _write(ctx, link, a, cleaned_html(html, a.external_id), row, first, platform_marks)

    def drop(row: LmsAnnouncement) -> None:
        # Gone from the platform: deleted with it, quietly.
        ctx.db.delete(row)
        ctx.db.execute(flag_query(link.course_id, row.external_id, delete))

    result = StageResult()
    changed = mirror(ctx, link, result, KIND, found, rows, write, lambda _: gone, drop)
    # A course whose list was closed has read nothing yet: its first read is still to come.
    first = first and read
    if first:
        link.watched_at = ctx.now
    # The first read also changes what the lists say (no longer "not read yet").
    if changed or first:
        changed_event(ctx, link)
    return result


def _write(
    ctx: SyncCtx,
    link: LmsCourseLink,
    a: Announcement,
    html: str | None,
    row: LmsAnnouncement | None,
    first: bool,
    platform_marks: Shared[bool],
) -> tuple[bool, list[Notice]]:
    """Keeps one listed announcement as the platform has it: whether anything changed, and the
    notice of a new one."""
    now = ctx.now
    values = {
        "title": a.title,
        "html": html,
        "author": a.author,
        "web_url": a.web_url,
        "posted_at": a.posted_at,
        "updated_at": a.updated_at,
        "attachments": [kept_attachment(x) for x in a.attachments],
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
    if not a.unread and row.read_at is None and platform_marks.get(ctx):
        row.read_at = now
        changed = True
    ctx.db.flush()
    return changed, news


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
        got, _ = await calls.call(
            ctx, b, lambda i: b.provider.discussion(i, b.cfg, b.creds, ext, topic)
        )
        return got

    asked = [
        Asked(KIND, e, readable=readable, before_lookback=before) for e, before in unlisted.items()
    ]
    judged = await sync_round.judge(ctx, link, b, asked, areas=[AREA], read=one_by_one(one))
    return {e for (_, e), verdict in judged.verdicts.items() if verdict == "gone"}


def _announces(ctx: SyncCtx, link: LmsCourseLink, b: Bound) -> bool:
    del ctx, link
    return "announcements" in b.provider.features


def _since(sync_round: SyncRound, now: datetime) -> datetime:
    """The window the list reads, from when the round began (the same for `_reads`)."""
    return (sync_round.started or now) - LOOKBACK


def _reads(link: LmsCourseLink, b: Bound, sync_round: SyncRound) -> list[Call]:
    del b
    since = _since(sync_round, datetime.now(UTC))
    return [Call("announcements", ([link.external_course_id],), {"since": since})]


def _names(
    ctx: SyncCtx, link: LmsCourseLink, kind: str, ids: Sequence[str]
) -> dict[str, str | None]:
    del kind
    rows = ctx.db.scalars(
        select(LmsAnnouncement).where(
            LmsAnnouncement.link_id == link.id, LmsAnnouncement.external_id.in_(ids)
        )
    )
    return {r.external_id: r.title for r in rows}


ANNOUNCEMENTS = SyncStage(
    "announcements",
    stage,
    parts=(Part(AREA, closable=True),),
    enabled=_announces,
    reads=_reads,
    names=_names,
)
