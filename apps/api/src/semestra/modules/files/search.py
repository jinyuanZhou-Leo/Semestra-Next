"""`files.document.search` (M07 §3.2): keywords (FTS5), meaning (vectors) or both, with RRF."""

import re
from collections.abc import Sequence
from dataclasses import dataclass

import structlog
from sqlalchemy import and_, bindparam, select, text

from semestra.core.context import AnyCtx, Ctx, SyncCtx, run_as_system
from semestra.core.errors import AppError
from semestra.core.jobs import enqueue
from semestra.modules import ai
from semestra.modules.academics import service as academics
from semestra.modules.files import keywords, service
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

# Smaller than the usual 60 so the top of each ranking counts for more: on the docs eval
# (`devtools/search_eval`, 2026-12-10) k=10 beat 60 for both e5-small and bge-m3 on paraphrased
# English and Chinese questions and on exact terms.
RRF_K = 10
CANDIDATE_FACTOR = 3  # fused candidates kept per requested result, before adjacent ones merge
# A neighbouring chunk joins a result only when it scores nearly as well. A k-NN query returns
# every chunk of a small file, so merging all neighbours would turn each file into one hit.
MERGE_SCORE_RATIO = 0.6
KEYWORD_LIMIT = 100
# Files the search did not cover that an agent gets by name, of each kind: enough to say which in
# an answer. While a term's files are being processed there can be hundreds.
NAMED_FILES = 5
# Share of a query's words (`keywords.counted_terms`) a passage must exceed to be a keyword match,
# for queries of two words or more. Words are OR-ed for ranking, so without it a question matched
# any passage with one of its words, and a question nothing answers still listed 100. A third: on
# the owner's library (2026-12-10, 73 questions) a half or two thirds lost paraphrased questions
# that share a few words with the answer, while a third kept them (hybrid scores unchanged or
# better) and cut unanswerable questions' keyword results from 735 to 399. More than a third, so
# one word of three is not enough.
MIN_COVERAGE = 1 / 3
SNIPPET_CHARS = 240


def _keyword(
    ctx: SyncCtx, query: str, course_ids: Sequence[str], item_ids: Sequence[str] | None
) -> list[str]:
    """Chunk ids whose text has the query's words (`keywords`), best match first. A passage that
    has only a small part of a longer query's words is not a match (`MIN_COVERAGE`)."""
    weighted = keywords.weighted_terms(query)
    match = keywords.match_expression([term for term, _ in weighted])
    if match is None:
        return []
    # The index is searched once, before the join: joined directly, SQLite drove the query
    # from the user's chunks and searched the whole index again for each of them (50 ms
    # for 230 chunks and a three-word query, growing with the library), where the index
    # alone takes under a millisecond.
    ctes = [
        """hits AS MATERIALIZED (
            SELECT rowid, bm25(files_chunks_fts) AS score FROM files_chunks_fts
            WHERE files_chunks_fts MATCH :match
        )"""
    ]
    params: dict[str, object] = {
        "match": match,
        "user_id": ctx.user_id,
        "courses": list(course_ids),
        "limit": KEYWORD_LIMIT,
    }
    where = "c.user_id = :user_id AND c.course_id IN :courses"
    stmt_binds = [bindparam("courses", expanding=True)]
    if item_ids is not None:
        where += " AND c.item_id IN :items"
        params["items"] = list(item_ids)
        stmt_binds.append(bindparam("items", expanding=True))
    counted = keywords.counted_terms(weighted)
    total = sum(weight for _, weight in counted)
    if total >= 2 and MIN_COVERAGE > 0:
        # Only numbered names are formatted into the SQL; every value is a parameter.
        # Counted before the best are kept: a passage with one word many times outranks one
        # with every word under bm25, and would push it out of the limit if counted after.
        shares = []
        for n, (term, weight) in enumerate(counted):
            ctes.append(
                f"t{n} AS MATERIALIZED (SELECT rowid FROM files_chunks_fts "  # noqa: S608
                f"WHERE files_chunks_fts MATCH :t{n})"
            )
            params[f"t{n}"] = keywords.match_expression([term])
            params[f"w{n}"] = weight
            shares.append(f"(CASE WHEN hits.rowid IN t{n} THEN :w{n} ELSE 0 END)")
        where += f" AND {' + '.join(shares)} > :needed"
        params["needed"] = MIN_COVERAGE * total
    sql = f"""
        WITH {", ".join(ctes)}
        SELECT c.id FROM hits
        JOIN files_chunks c ON c.fts_rowid = hits.rowid
        JOIN files_items i ON i.id = c.item_id AND i.active_document_id = c.document_id
        WHERE {where}
        ORDER BY hits.score LIMIT :limit"""  # noqa: S608
    return list(ctx.db.scalars(text(sql).bindparams(*stmt_binds), params))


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
        space, vector, max_distance = await embed_query(ctx, query)
    except AppError as exc:
        if exc.code == "ai.usage_limit_reached":
            raise  # said in the result (`usage_limited`)
        log.info("files_semantic_unavailable", code=exc.code)
        return None
    return await ctx.run(_nearest, space, vector, max_distance, course_ids, item_ids, top_k)


def _nearest(
    ctx: SyncCtx,
    space: str,
    vector: list[float],
    max_distance: float | None,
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
    if not hits:
        _rebuild_if_stale(ctx, space)
        return []
    # Past the model's distance a text is unrelated, however near it is among the rest.
    ordered = [c for c, d in hits if max_distance is None or d <= max_distance]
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


def _marked(text: str, spans: Sequence[tuple[int, int]]) -> str:
    """`text` with each span wrapped in <mark></mark>; touching or overlapping spans join (the
    overlapping character pairs of a Chinese word make one mark)."""
    out: list[str] = []
    at = 0
    for start, end in _joined(spans):
        out += [text[at:start], "<mark>", text[start:end], "</mark>"]
        at = end
    out.append(text[at:])
    return "".join(out)


def _joined(spans: Sequence[tuple[int, int]]) -> list[tuple[int, int]]:
    joined: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if joined and start <= joined[-1][1]:
            joined[-1] = (joined[-1][0], max(joined[-1][1], end))
        else:
            joined.append((start, end))
    return joined


def make_snippets(chunk_texts: Sequence[str], query: str) -> list[str]:
    """For each chunk, about `SNIPPET_CHARS` characters of plain text around its first match,
    the words the search matched (`keywords`) in <mark></mark>."""
    plains = [
        re.sub(r"\s+", " ", re.sub(r"</?mark>", "", plain_text(t))).strip() for t in chunk_texts
    ]
    found = keywords.marks(plains, keywords.match_expression(keywords.query_terms(query)))
    snippets: list[str] = []
    for plain, spans in zip(plains, found, strict=True):
        start = max(0, (spans[0][0] if spans else 0) - SNIPPET_CHARS // 3)
        end = start + SNIPPET_CHARS
        inside = [
            (max(a, start) - start, min(b, end) - start) for a, b in spans if a < end and b > start
        ]
        prefix = "…" if start > 0 else ""
        suffix = "…" if end < len(plain) else ""
        snippets.append(f"{prefix}{_marked(plain[start:end], inside)}{suffix}")
    return snippets


def make_snippet(chunk_text: str, query: str) -> str:
    return make_snippets([chunk_text], query)[0]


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
    query: str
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
    pending = _pending(ctx, course_ids, item_ids)
    unindexed = _pending(ctx, course_ids, item_ids, ("none",))
    unreadable = _unreadable(ctx, course_ids, item_ids)
    return _Scope(course_ids, item_ids, inp.query, pending, unindexed, unreadable)


def _finish(
    ctx: SyncCtx, inp: SearchInput, found: _Scope, semantic: list[str] | None, limited: bool
) -> SearchResult:
    mode: SearchMode = inp.mode
    course_ids, item_ids = found.course_ids, found.item_ids
    rankings: list[list[str]] = []
    mode_used: SearchMode = "keyword"
    if semantic is not None:
        rankings.append(semantic)
        mode_used = mode
    if mode_used != "semantic":
        rankings.append(_keyword(ctx, inp.query, course_ids, item_ids))
    scores = reciprocal_rank_fusion(rankings)
    top = sorted(scores, key=lambda c: -scores[c])[: inp.top_k * CANDIDATE_FACTOR]
    if not top:
        return _result(ctx, found, [], mode_used, limited)

    rows = (
        ctx.db.execute(
            select(FilesChunk, FilesItem.display_name)
            .join(FilesItem, FilesItem.id == FilesChunk.item_id)
            .where(FilesChunk.id.in_(top), FilesChunk.user_id == ctx.user_id)
        )
    ).all()
    hits = merge_adjacent([(chunk, name, scores[chunk.id]) for chunk, name in rows], inp.query)
    hits.sort(key=lambda h: -h.score)
    hits = hits[: inp.top_k]
    _mark_visual(ctx, hits)
    return _result(ctx, found, hits, mode_used, limited)


def _result(
    ctx: SyncCtx, found: _Scope, hits: list[SearchHit], mode_used: SearchMode, limited: bool
) -> SearchResult:
    named = None if ctx.surface == "http" else NAMED_FILES
    return SearchResult(
        results=hits,
        pending_items=found.pending[:named],
        pending_count=len(found.pending),
        unindexed_items=found.unindexed[:named],
        unindexed_count=len(found.unindexed),
        unreadable_items=found.unreadable[:named],
        unreadable_count=len(found.unreadable),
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


def merge_adjacent(found: Sequence[tuple[FilesChunk, str, float]], query: str) -> list[SearchHit]:
    """Chunks that follow each other in one file become a single result."""
    by_item: dict[str, list[tuple[FilesChunk, str, float]]] = {}
    for entry in found:
        by_item.setdefault(entry[0].item_id, []).append(entry)
    runs_found: list[list[tuple[FilesChunk, str, float]]] = []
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
        runs_found += runs
    best_of = [max(run, key=lambda e: e[2]) for run in runs_found]
    snippets = make_snippets([chunk.text for chunk, _, _ in best_of], query)
    hits: list[SearchHit] = []
    for run, (best_chunk, name, _), snippet in zip(runs_found, best_of, snippets, strict=True):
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
                snippet=snippet,
                score=round(max(e[2] for e in run), 6),
                citation_id=f"{best_chunk.item_id}:p{page_from}-{page_to}",
            )
        )
    return hits
