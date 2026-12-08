"""`files.document.search` (M07 §3.2): keywords (FTS5), meaning (vectors) or both, with RRF."""

import heapq
import re
import string
from collections.abc import Sequence
from dataclasses import dataclass

import structlog
from sqlalchemy import ColumnElement, and_, bindparam, or_, select, text
from sqlalchemy.orm import InstrumentedAttribute

from semestra.core.context import AnyCtx, Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError
from semestra.core.jobs import enqueue
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.files import service
from semestra.modules.files.chunking import plain_text
from semestra.modules.files.embeddings import embed_query
from semestra.modules.files.folders import descendants
from semestra.modules.files.models import (
    FilesChunk,
    FilesDocumentPage,
    FilesFolder,
    FilesIndexState,
    FilesItem,
)
from semestra.modules.files.schemas import (
    Citation,
    PendingItem,
    SearchHit,
    SearchInput,
    SearchMode,
    SearchResult,
    UnreadableItem,
)
from semestra.modules.files.vectors import MAX_K, get_vector_store

log = structlog.get_logger()

RRF_K = 60
CANDIDATE_FACTOR = 3  # fused candidates kept per requested result, before adjacent ones merge
# A neighbouring chunk joins a result only when it scores nearly as well. A k-NN query returns
# every chunk of a small file, so merging all neighbours would turn each file into one hit.
MERGE_SCORE_RATIO = 0.6
KEYWORD_LIMIT = 100
LIKE_LIMIT = 200
STREAM_ROWS = 500
SNIPPET_CHARS = 240
MAX_FTS_TERMS = 40

_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯]")
_PUNCT = string.punctuation + "，。！？、；：“”‘’（）《》【】…—·"  # noqa: RUF001


@dataclass(frozen=True)
class Terms:
    fts: list[str]  # three or more characters: matched by the trigram index
    short: list[str]  # one or two characters: only a substring scan can find them

    @property
    def needles(self) -> list[str]:
        return [*self.fts, *self.short]


def query_terms(query: str) -> Terms:
    """Splits a query into what the trigram index can match and what needs a substring scan.

    Chinese has no spaces, so a long run is turned into overlapping three-character pieces that
    are matched with OR and ranked by how many of them a chunk contains.
    """
    fts: list[str] = []
    short: list[str] = []
    for raw in _CONTROL.sub(" ", query).split():
        token = raw.strip(_PUNCT)
        if not token:
            continue
        if len(token) < 3:
            short.append(token)
        elif _CJK.search(token) and len(token) > 3:
            fts += [token[i : i + 3] for i in range(len(token) - 2)]
        else:
            fts.append(token)
    return Terms(list(dict.fromkeys(fts))[:MAX_FTS_TERMS], list(dict.fromkeys(short)))


def _match_expression(terms: Sequence[str]) -> str:
    return " OR ".join('"' + t.replace('"', '""') + '"' for t in terms)


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _contains(
    column: ColumnElement[str] | InstrumentedAttribute[str], term: str
) -> ColumnElement[bool]:
    return column.like(f"%{_like_escape(term)}%", escape="\\")


def _keyword(
    ctx: SyncCtx, terms: Terms, course_ids: Sequence[str], item_ids: Sequence[str] | None
) -> list[str]:
    """Chunk ids, best match first."""
    if terms.fts:
        # The index is searched once, before the join: joined directly, SQLite drove the query
        # from the user's chunks and searched the whole index again for each of them (50 ms
        # for 230 chunks and a three-word query, growing with the library), where the index
        # alone takes under a millisecond.
        sql = """
            WITH hits AS MATERIALIZED (
                SELECT rowid, bm25(files_chunks_fts) AS score FROM files_chunks_fts
                WHERE files_chunks_fts MATCH :match
            )
            SELECT c.id FROM hits
            JOIN files_chunks c ON c.fts_rowid = hits.rowid
            JOIN files_items i ON i.id = c.item_id AND i.active_document_id = c.document_id
            WHERE c.user_id = :user_id AND c.course_id IN :courses"""
        params: dict[str, object] = {
            "match": _match_expression(terms.fts),
            "user_id": ctx.user_id,
            "courses": list(course_ids),
            "limit": KEYWORD_LIMIT,
        }
        stmt_binds = [bindparam("courses", expanding=True)]
        if item_ids is not None:
            sql += " AND c.item_id IN :items"
            params["items"] = list(item_ids)
            stmt_binds.append(bindparam("items", expanding=True))
        sql += " ORDER BY hits.score LIMIT :limit"
        rows = ctx.db.execute(text(sql).bindparams(*stmt_binds), params)
        found = [r[0] for r in rows.all()]
    else:
        found = []
    # One- and two-character terms are too short for the trigram index: a substring scan of
    # the scope finds them, ranked after the index's matches.
    if terms.short:
        seen = set(found)
        found += [c for c in _substring(ctx, terms.short, course_ids, item_ids) if c not in seen]
    return found


def _substring(
    ctx: SyncCtx, terms: Sequence[str], course_ids: Sequence[str], item_ids: Sequence[str] | None
) -> list[str]:
    """Chunk ids containing any of `terms` (like the index's OR), those with the most of the
    terms first, then the most occurrences; the best `LIKE_LIMIT`.

    SQLite finds the chunks; they are ranked here, as they stream in, keeping only the best so
    far. Counting in SQL (`lower`, `replace` and `length` over each matching chunk, per term)
    took longer than finding them: a common one- or two-character word is in most chunks."""
    stmt = (
        select(FilesChunk.id, FilesChunk.text)
        .join(
            FilesItem,
            and_(
                FilesItem.id == FilesChunk.item_id,
                FilesItem.active_document_id == FilesChunk.document_id,
            ),
        )
        .where(
            FilesChunk.user_id == ctx.user_id,
            FilesChunk.course_id.in_(course_ids),
            or_(*(_contains(FilesChunk.text, t) for t in terms)),
        )
    )
    if item_ids is not None:
        stmt = stmt.where(FilesChunk.item_id.in_(item_ids))
    # Like SQLite's LIKE, a term matches regardless of case; a term without letters that have a
    # case (Chinese, digits) is counted in the text as it is, without a lowered copy of it.
    cased = [t.lower() != t.upper() for t in terms]
    lowered = [t.lower() for t in terms]

    def rank(chunk_id: str, body: str) -> tuple[int, int, str]:
        low = body.lower() if any(cased) else body
        counts = [(low if c else body).count(t) for t, c in zip(lowered, cased, strict=True)]
        return -sum(1 for n in counts if n), -sum(counts), chunk_id

    best: list[tuple[int, int, str]] = []
    result = ctx.db.execute(stmt, execution_options={"stream_results": True})
    for rows in result.partitions(STREAM_ROWS):
        best = heapq.nsmallest(LIKE_LIMIT, [*best, *(rank(i, b) for i, b in rows)])
    return [chunk_id for _, _, chunk_id in best]


def _rebuild_if_stale(ctx: SyncCtx, space: str) -> None:
    """The user's vectors are in another space than their model writes now (the way a provider's
    model is called changed with an update, or a local model's file did): rebuild them, after
    this request, as when the model is changed in the settings. Only documents with retries
    left, as the periodic retry does: one that keeps failing is not sent again on every search."""
    assert ctx.user_id is not None
    user_id = ctx.user_id
    # The job imports the pipeline, which imports this module.
    from semestra.modules.files.jobs import ReindexPayload
    from semestra.modules.files.pipeline import retries_left

    stale = ctx.db.scalar(
        select(FilesIndexState.item_id)
        .where(
            FilesIndexState.user_id == user_id,
            FilesIndexState.vector_fingerprint.is_not(None),
            FilesIndexState.vector_fingerprint != space,
            retries_left(),
        )
        .limit(1)
    )
    if stale is None:
        return

    def rebuild(system: SyncCtx) -> None:
        payload = ReindexPayload(retry=True)
        enqueue(system, "files.reindex_vectors", payload, dedupe_key="reindex")

    async def later() -> None:
        await run_as_system(ctx.state, user_id, rebuild)

    ctx.after_commit.append(later)


def _restore_local_model(ctx: AnyCtx) -> None:
    """After this request, downloads the user's local embedding model again if it was deleted:
    files already have their vectors, so nothing else would bring it back until a new file."""
    assert ctx.user_id is not None
    user_id = ctx.user_id

    async def later() -> None:
        await run_as_system(ctx.state, user_id, ai.local_jobs.restore_embedding)

    ctx.after_commit.append(later)


def _semantic_ready(ctx: SyncCtx) -> bool:
    store = get_vector_store()
    if not ai.available(ctx, "embedding"):
        _restore_local_model(ctx)
        return False
    return store.available(ctx.db)


async def _semantic(
    ctx: Ctx, query: str, course_ids: Sequence[str], item_ids: Sequence[str] | None, top_k: int
) -> list[str] | None:
    """Chunk ids by meaning, or None when semantic search is not available right now."""
    try:
        if not await ctx.run(_semantic_ready):
            return None
        space, vector = await embed_query(ctx, query)
    except AppError as exc:
        if exc.code == "ai.usage_limit_reached":
            raise  # said in the result (`usage_limited`)
        log.info("files_semantic_unavailable", code=exc.code)
        return None
    return await ctx.run(_nearest, space, vector, course_ids, item_ids, top_k)


def _nearest(
    ctx: SyncCtx,
    space: str,
    vector: list[float],
    course_ids: Sequence[str],
    item_ids: Sequence[str] | None,
    top_k: int,
) -> list[str] | None:
    store = get_vector_store()
    if space not in store.spaces(ctx.db):
        _rebuild_if_stale(ctx, space)
        return None
    k = min(MAX_K, max(top_k * 8, 40))
    if item_ids is not None:
        # The nearest chunks of the whole course may all be in other files: search these only.
        chunk_ids = ctx.db.scalars(
            select(FilesChunk.id)
            .join(
                FilesItem,
                and_(
                    FilesItem.id == FilesChunk.item_id,
                    FilesItem.active_document_id == FilesChunk.document_id,
                ),
            )
            .where(
                FilesChunk.user_id == ctx.user_id,
                FilesChunk.course_id.in_(course_ids),
                FilesChunk.item_id.in_(item_ids),
            )
        )
        hits = store.nearest_of(
            ctx.db, space, user_id=ctx.user_id, vector=vector, chunk_ids=list(chunk_ids), k=k
        )
    else:
        hits = store.knn(
            ctx.db, space, user_id=ctx.user_id, vector=vector, k=k, course_ids=course_ids
        )
    ordered = [chunk_id for chunk_id, _ in hits]
    if not ordered:
        _rebuild_if_stale(ctx, space)
        return []
    stmt = (
        select(FilesChunk.id)
        .join(
            FilesItem,
            and_(
                FilesItem.id == FilesChunk.item_id,
                FilesItem.active_document_id == FilesChunk.document_id,
            ),
        )
        .where(FilesChunk.id.in_(ordered), FilesChunk.user_id == ctx.user_id)
    )
    if item_ids is not None:
        stmt = stmt.where(FilesChunk.item_id.in_(item_ids))
    live = set((ctx.db.scalars(stmt)).all())
    return [c for c in ordered if c in live]


def reciprocal_rank_fusion(rankings: Sequence[Sequence[str]]) -> dict[str, float]:
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, chunk_id in enumerate(ranking):
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (RRF_K + rank + 1)
    return scores


def _mark(text: str, needles: Sequence[str]) -> str:
    """Wrap every (possibly overlapping) match in one <mark> span."""
    lowered = text.lower()
    covered = [False] * len(text)
    for needle in {n.lower() for n in needles if n}:
        start = lowered.find(needle)
        while start != -1:
            covered[start : start + len(needle)] = [True] * len(needle)
            start = lowered.find(needle, start + 1)
    out: list[str] = []
    for i, ch in enumerate(text):
        if covered[i] and (i == 0 or not covered[i - 1]):
            out.append("<mark>")
        out.append(ch)
        if covered[i] and (i == len(text) - 1 or not covered[i + 1]):
            out.append("</mark>")
    return "".join(out)


def make_snippet(chunk_text: str, needles: Sequence[str]) -> str:
    """About `SNIPPET_CHARS` characters around the first match, matches in <mark></mark>."""
    plain = re.sub(r"</?mark>", "", plain_text(chunk_text))
    plain = re.sub(r"\s+", " ", plain).strip()
    lowered = plain.lower()
    hits = [i for i in (lowered.find(n.lower()) for n in needles if n) if i != -1]
    start = max(0, (min(hits) if hits else 0) - SNIPPET_CHARS // 3)
    piece = plain[start : start + SNIPPET_CHARS]
    prefix = "…" if start > 0 else ""
    suffix = "…" if start + SNIPPET_CHARS < len(plain) else ""
    return f"{prefix}{_mark(piece, needles)}{suffix}"


def _pending(
    ctx: SyncCtx,
    course_ids: Sequence[str],
    item_ids: Sequence[str] | None,
    statuses: Sequence[str] = ("pending", "processing"),
) -> list[PendingItem]:
    stmt = select(FilesItem.id, FilesItem.display_name, FilesItem.course_id).where(
        FilesItem.user_id == ctx.user_id,
        FilesItem.course_id.in_(course_ids),
        FilesItem.doc_status.in_(statuses),
    )
    if item_ids is not None:
        stmt = stmt.where(FilesItem.id.in_(item_ids))
    return [
        PendingItem(item_id=i, display_name=n, course_id=c)
        for i, n, c in (ctx.db.execute(stmt.order_by(FilesItem.display_name))).all()
    ]


def _unreadable(
    ctx: SyncCtx, course_ids: Sequence[str], item_ids: Sequence[str] | None
) -> list[UnreadableItem]:
    """Files whose text could not be read and that have no earlier readable version."""
    stmt = select(
        FilesItem.id,
        FilesItem.display_name,
        FilesItem.course_id,
        FilesItem.doc_status,
        FilesItem.doc_error_code,
    ).where(
        FilesItem.user_id == ctx.user_id,
        FilesItem.course_id.in_(course_ids),
        FilesItem.doc_status.in_(("failed", "unsupported")),
        FilesItem.active_document_id.is_(None),
    )
    if item_ids is not None:
        stmt = stmt.where(FilesItem.id.in_(item_ids))
    return [
        UnreadableItem.model_validate(
            {
                "item_id": i,
                "display_name": n,
                "course_id": c,
                "doc_status": st,
                "doc_error_code": code,
            }
        )
        for i, n, c, st, code in (ctx.db.execute(stmt.order_by(FilesItem.display_name))).all()
    ]


def citation(hit: SearchHit) -> Citation:
    return Citation(
        id=hit.citation_id,
        title=hit.display_name,
        item_id=hit.item_id,
        page_from=hit.page_from,
        page_to=hit.page_to,
        snippet=re.sub(r"</?mark>", "", hit.snippet),
    )


def _scope(ctx: SyncCtx, inp: SearchInput) -> list[str]:
    """The courses to search; course ids outside the Program (or term) are an error, not an
    empty result."""
    course_ids = [c.id for c in academics.program_courses(ctx, inp.program_id, inp.term_id)]
    if inp.course_ids is None:
        return course_ids
    known = set(course_ids)
    unknown = [c for c in inp.course_ids if c not in known]
    if unknown:
        raise AppError(
            "common.validation",
            422,
            errors=[{"loc": ["course_ids"], "code": "not_in_scope", "ids": unknown}],
        )
    return [c for c in course_ids if c in set(inp.course_ids)]


def _in_folder(
    ctx: SyncCtx, folder_id: str, course_ids: list[str], item_ids: list[str] | None
) -> tuple[list[str], list[str]]:
    """The folder's course and the files in it or its subfolders (of `item_ids` when given); a
    folder outside the searched courses is an error, like a course outside them."""
    folder = service.get_folder(ctx, folder_id)
    if folder.course_id not in course_ids:
        raise AppError(
            "common.validation",
            422,
            errors=[{"loc": ["folder_id"], "code": "not_in_scope", "ids": [folder_id]}],
        )
    course_folders = (
        ctx.db.scalars(
            select(FilesFolder).where(
                FilesFolder.user_id == ctx.user_id, FilesFolder.course_id == folder.course_id
            )
        )
    ).all()
    inside = {folder_id} | descendants(folder_id, course_folders)
    found = (
        ctx.db.scalars(
            select(FilesItem.id).where(
                FilesItem.user_id == ctx.user_id,
                FilesItem.course_id == folder.course_id,
                FilesItem.folder_id.in_(inside),
            )
        )
    ).all()
    wanted = None if item_ids is None else set(item_ids)
    return [folder.course_id], [i for i in found if wanted is None or i in wanted]


@dataclass(frozen=True)
class _Scope:
    """What a search looks in, and what is still unread there (the start of `search`)."""

    course_ids: list[str]
    item_ids: list[str] | None
    terms: Terms
    pending: list[PendingItem]
    unindexed: list[PendingItem]
    unreadable: list[UnreadableItem]


def _begin(ctx: SyncCtx, inp: SearchInput) -> _Scope | SearchResult:
    academics.get_program_row(ctx, inp.program_id)
    course_ids = _scope(ctx, inp)
    item_ids = inp.item_ids
    if inp.folder_id is not None:
        course_ids, item_ids = _in_folder(ctx, inp.folder_id, course_ids, item_ids)
    mode: SearchMode = inp.mode
    if not course_ids or item_ids == []:
        return SearchResult(
            results=[],
            pending_items=[],
            unindexed_items=[],
            unreadable_items=[],
            mode_used=mode,
            citations=[],
        )
    terms = query_terms(inp.query)
    pending = _pending(ctx, course_ids, item_ids)
    unindexed = _pending(ctx, course_ids, item_ids, ("none",))
    unreadable = _unreadable(ctx, course_ids, item_ids)
    return _Scope(course_ids, item_ids, terms, pending, unindexed, unreadable)


def _finish(
    ctx: SyncCtx, inp: SearchInput, found: _Scope, semantic: list[str] | None, limited: bool
) -> SearchResult:
    mode: SearchMode = inp.mode
    course_ids, item_ids, terms = found.course_ids, found.item_ids, found.terms
    rankings: list[list[str]] = []
    mode_used: SearchMode = "keyword"
    if semantic is not None:
        rankings.append(semantic)
        mode_used = mode
    if mode_used != "semantic":
        rankings.append(_keyword(ctx, terms, course_ids, item_ids))
    scores = reciprocal_rank_fusion(rankings)
    top = sorted(scores, key=lambda c: -scores[c])[: inp.top_k * CANDIDATE_FACTOR]
    if not top:
        return SearchResult(
            results=[],
            pending_items=found.pending,
            unindexed_items=found.unindexed,
            unreadable_items=found.unreadable,
            mode_used=mode_used,
            usage_limited=limited,
            citations=[],
        )

    rows = (
        ctx.db.execute(
            select(FilesChunk, FilesItem.display_name)
            .join(FilesItem, FilesItem.id == FilesChunk.item_id)
            .where(FilesChunk.id.in_(top), FilesChunk.user_id == ctx.user_id)
        )
    ).all()
    hits = merge_adjacent([(chunk, name, scores[chunk.id]) for chunk, name in rows], terms.needles)
    hits.sort(key=lambda h: -h.score)
    hits = hits[: inp.top_k]
    _mark_visual(ctx, hits)
    return SearchResult(
        results=hits,
        pending_items=found.pending,
        unindexed_items=found.unindexed,
        unreadable_items=found.unreadable,
        mode_used=mode_used,
        usage_limited=limited,
        citations=[citation(h) for h in hits],
    )


def _search_by_keyword(ctx: SyncCtx, inp: SearchInput) -> SearchResult:
    found = _begin(ctx, inp)
    if isinstance(found, SearchResult):
        return found
    return _finish(ctx, inp, found, None, False)


async def search(ctx: Ctx, inp: SearchInput) -> SearchResult:
    if inp.mode not in ("hybrid", "semantic"):
        return await ctx.run(_search_by_keyword, inp)
    found = await ctx.run(_begin, inp)
    if isinstance(found, SearchResult):
        return found
    limited = False
    try:
        semantic = await _semantic(ctx, inp.query, found.course_ids, found.item_ids, inp.top_k)
    except AppError as exc:
        if exc.code != "ai.usage_limit_reached":
            raise
        semantic, limited = None, True
    return await ctx.run(_finish, inp, found, semantic, limited)


def _mark_visual(ctx: SyncCtx, hits: list[SearchHit]) -> None:
    """Fills in each hit's `visual_pages` from its file's active document."""
    if not hits:
        return
    rows = ctx.db.execute(
        select(FilesItem.id, FilesDocumentPage.page_no)
        .join(FilesDocumentPage, FilesDocumentPage.document_id == FilesItem.active_document_id)
        .where(
            FilesItem.id.in_({h.item_id for h in hits}),
            FilesItem.user_id == ctx.user_id,
            FilesDocumentPage.visual.is_(True),
        )
    )
    visual = {(item_id, page_no) for item_id, page_no in rows.all()}
    for hit in hits:
        hit.visual_pages = [
            n for n in range(hit.page_from, hit.page_to + 1) if (hit.item_id, n) in visual
        ]


def merge_adjacent(
    found: Sequence[tuple[FilesChunk, str, float]], needles: Sequence[str]
) -> list[SearchHit]:
    """Chunks that follow each other in one file become a single result."""
    by_item: dict[str, list[tuple[FilesChunk, str, float]]] = {}
    for entry in found:
        by_item.setdefault(entry[0].item_id, []).append(entry)
    hits: list[SearchHit] = []
    for entries in by_item.values():
        entries.sort(key=lambda e: e[0].chunk_no)
        runs: list[list[tuple[FilesChunk, str, float]]] = []
        best = max(e[2] for e in entries)
        for entry in entries:
            strong = entry[2] >= best * MERGE_SCORE_RATIO
            last = runs[-1][-1] if runs else None
            if (
                last is not None
                and strong
                and last[2] >= best * MERGE_SCORE_RATIO
                and entry[0].chunk_no - last[0].chunk_no <= 1
            ):
                runs[-1].append(entry)
            else:
                runs.append([entry])
        for run in runs:
            best_chunk, name, _ = max(run, key=lambda e: e[2])
            page_from = min(e[0].page_from for e in run)
            page_to = max(e[0].page_to for e in run)
            hits.append(
                SearchHit(
                    item_id=best_chunk.item_id,
                    display_name=name,
                    course_id=best_chunk.course_id,
                    page_from=page_from,
                    page_to=page_to,
                    heading_path=[str(h) for h in best_chunk.heading_path],
                    snippet=make_snippet(best_chunk.text, needles),
                    score=round(max(e[2] for e in run), 6),
                    citation_id=f"{best_chunk.item_id}:p{page_from}-{page_to}",
                )
            )
    return hits
