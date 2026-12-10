"""File-search quality eval: how often `files.document.search` puts the right passage first.

    uv run python -m devtools search-eval embed [--model multilingual-e5-small ...]
    uv run python -m devtools search-eval score [--semantic FILE]

The corpus is the docs site (`apps/docs/content/docs`, English and Chinese, one page per H2
section) with the module specs in `docs/` as distractors, cut by the real chunker. The questions
are in `queries.py`; a hit is relevant when its page range covers the section that answers it.

With `--db` the corpus is instead the processed files in a copy of a Semestra database (one
user's, the one with the most chunks unless `--user`), and the questions are in a JSON file
(`--queries`, default `data/search-eval/local/queries.json`): a list of
`{"query", "kind", "targets": [{"item_id", "page"?}]}`, where a hit is relevant when it is in
that file and, if `page` is given, covers it. `sample` writes random passages from the database
to `local/sample.json` to write the questions from. A real library and questions about it are
personal: they stay in `data/` (not committed), and so does everything derived from them.

`embed` embeds the corpus and the questions with local models (needs the `embedding` extra and
Hugging Face, so not in the cloud sandbox) and writes each question's 300 nearest chunks to
`semantic.json`. `score` builds a database at the migration head, indexes the corpus with this
checkout's keyword rule, and scores keyword, meaning and hybrid search with the real ranking
code (`search._keyword`, `reciprocal_rank_fusion`, `merge_adjacent`), reading meaning from that
file; without it, keyword only. So a change to the keyword rule or the fusion is measured
without embedding again. It prints hit@1 / hit@5 / MRR@8 per kind of question, how many
unrelated questions still get results, and the top hit's distance per kind (whether a distance
cut could drop unrelated results). Not part of CI or of pytest.
"""

import asyncio
import json
import os
import random
import re
import sqlite3
import subprocess
import tempfile
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from devtools.search_eval.queries import QUERIES

API_DIR = Path(__file__).resolve().parents[2]
REPO = API_DIR.parents[1]
OUT_DIR = API_DIR / "data" / "search-eval"
DOCS = REPO / "apps/docs/content/docs"
MODELS = ("multilingual-e5-small", "bge-m3")
NEAREST = 300
TOP_K = 8
KINDS = ("para-en", "para-zh", "exact")
USER = "u1"
# Ids are derived from paths, so `embed` and `score` agree without sharing a database.
NS = uuid.UUID("6f0d1a52-9f53-4f4e-9d39-6b3c2f1c0a11")


@dataclass
class Item:
    id: str
    course_id: str
    name: str
    chunks: list[tuple[str, Any]]  # (chunk id, files.chunking.Chunk or a row like it)


@dataclass
class Eval:
    items: list[Item]
    queries: list[tuple[str, str, Any]]  # (question, kind, what answers it)
    relevant: Callable[[Any, Any], bool]  # (SearchHit, what answers it)
    out: Path


def _sections(text: str) -> list[str]:
    """An mdx page cut before each H2, front matter dropped."""
    body = re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.S)
    return [part for part in re.split(r"(?m)^(?=## )", body) if part.strip()]


def _h2s(text: str) -> list[str]:
    return [m.group(1).strip() for m in re.finditer(r"(?m)^## (.+)$", text)]


def docs_eval() -> Eval:
    """The docs site, with the specs as distractors, and the questions in `queries.py`."""
    from semestra.modules.files.chunking import chunk_pages

    found: list[tuple[str, list[Any]]] = []
    stems: dict[str, str] = {}
    sections: dict[str, dict[str, int]] = {}
    for path in sorted(DOCS.rglob("*.mdx")):
        key = str(path.relative_to(DOCS))
        stem = key.removesuffix(".mdx").removesuffix(".zh")
        text = path.read_text(encoding="utf-8")
        found.append((key, chunk_pages([(n + 1, s) for n, s in enumerate(_sections(text))])))
        stems[str(uuid.uuid5(NS, key))] = stem
        # Section n of a page is page n + 1 of its item: page 1 is the text before the first H2.
        if not key.endswith(".zh.mdx"):
            sections[stem] = {title: n + 2 for n, title in enumerate(_h2s(text))}
    for path in sorted((REPO / "docs").rglob("*.md")):
        pages: list[tuple[int, str]] = []
        page = ""
        for paragraph in path.read_text(encoding="utf-8").split("\n\n"):
            page += paragraph + "\n\n"
            if len(page) > 3000:
                pages.append((len(pages) + 1, page))
                page = ""
        if page:
            pages.append((len(pages) + 1, page))
        key = str(path.relative_to(REPO))
        found.append((key, chunk_pages(pages)))
        stems[str(uuid.uuid5(NS, key))] = f"spec:{key}"

    def relevant(hit: Any, want: list[tuple[str, str]]) -> bool:
        stem = stems[hit.item_id]
        return any(
            stem == page and hit.page_from <= sections[page][title] <= hit.page_to
            for page, title in want
        )

    items = [
        Item(
            str(uuid.uuid5(NS, key)),
            "c1",
            key,
            [(str(uuid.uuid5(NS, f"{key}#{c.chunk_no}")), c) for c in chunks],
        )
        for key, chunks in found
    ]
    return Eval(items, QUERIES, relevant, OUT_DIR)


def _read_items(db_path: Path, user: str | None) -> list[Item]:
    """The processed files of one user in a copy of a Semestra database, read only."""
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    if user is None:
        (user,) = db.execute(
            "SELECT user_id FROM files_chunks GROUP BY user_id ORDER BY count(*) DESC LIMIT 1"
        ).fetchone()
    elif "@" in user:
        (user,) = db.execute("SELECT id FROM auth_users WHERE email = ?", (user,)).fetchone()
    rows = db.execute(
        "SELECT c.id, c.item_id, c.course_id, i.display_name, c.chunk_no, c.page_from, "
        "c.page_to, c.heading_path, c.text, c.token_count, c.content_hash "
        "FROM files_chunks c JOIN files_items i "
        "ON i.id = c.item_id AND i.active_document_id = c.document_id "
        "WHERE c.user_id = ? ORDER BY c.item_id, c.chunk_no",
        (user,),
    ).fetchall()
    db.close()
    items: dict[str, Item] = {}
    for cid, item_id, course_id, name, no, p_from, p_to, heading, text, tokens, digest in rows:
        chunk = SimpleNamespace(
            chunk_no=no,
            page_from=p_from,
            page_to=p_to,
            heading_path=json.loads(heading),
            text=text,
            token_count=tokens,
            content_hash=digest,
        )
        items.setdefault(item_id, Item(item_id, course_id, name, [])).chunks.append((cid, chunk))
    return list(items.values())


def _rechunk(db_path: Path, user: str | None, tokens: int | None, per_page: bool) -> list[Item]:
    """The user's processed files cut again from their stored pages: `tokens` as the chunk size
    (the overlap and the smallest section scale with it), or `per_page`: one page at a time,
    without a page whose text is all in the next one (a slide exported once per animation step).
    """
    from semestra.modules.files import chunking

    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    if user is None:
        (user,) = db.execute(
            "SELECT user_id FROM files_chunks GROUP BY user_id ORDER BY count(*) DESC LIMIT 1"
        ).fetchone()
    elif "@" in user:
        (user,) = db.execute("SELECT id FROM auth_users WHERE email = ?", (user,)).fetchone()
    rows = db.execute(
        "SELECT i.id, i.course_id, i.display_name, p.page_no, p.markdown FROM files_items i "
        "JOIN files_document_pages p ON p.document_id = i.active_document_id "
        "WHERE i.user_id = ? AND i.doc_status = 'ready' ORDER BY i.id, p.page_no",
        (user,),
    ).fetchall()
    db.close()
    files: dict[str, tuple[str, str, list[tuple[int, str]]]] = {}
    for item_id, course_id, name, page_no, markdown in rows:
        files.setdefault(item_id, (course_id, name, []))[2].append((page_no, markdown or ""))

    saved = (
        chunking.TARGET_TOKENS,
        chunking.OVERLAP_TOKENS,
        chunking.MIN_SECTION_TOKENS,
        chunking.split_block.__defaults__,
    )
    if tokens:
        chunking.TARGET_TOKENS = tokens
        chunking.OVERLAP_TOKENS = round(tokens * saved[1] / saved[0])
        chunking.MIN_SECTION_TOKENS = min(saved[2], tokens // 2)
        chunking.split_block.__defaults__ = (tokens,)
    variant = f"{tokens or 'default'}{'-page' if per_page else ''}"
    items: list[Item] = []
    try:
        for item_id, (course_id, name, pages) in files.items():
            if per_page:
                flat = [" ".join(text.split()) for _, text in pages]
                kept = [
                    page
                    for n, page in enumerate(pages)
                    if not (n + 1 < len(pages) and flat[n] and flat[n] in flat[n + 1])
                ]
                cut = [c for page in kept for c in chunking.chunk_pages([page])]
            else:
                cut = chunking.chunk_pages(pages)
            chunks = [
                (str(uuid.uuid5(NS, f"{item_id}#{variant}#{n}")), replace(c, chunk_no=n))
                for n, c in enumerate(cut)
            ]
            if chunks:
                items.append(Item(item_id, course_id, name, chunks))
    finally:
        (
            chunking.TARGET_TOKENS,
            chunking.OVERLAP_TOKENS,
            chunking.MIN_SECTION_TOKENS,
            chunking.split_block.__defaults__,
        ) = saved
    chunk_count = sum(len(item.chunks) for item in items)
    tokens_total = sum(c.token_count for item in items for _, c in item.chunks)
    print(f"cut again ({variant}): {chunk_count} chunks, {tokens_total} tokens", flush=True)
    return items


def local_eval(
    db_path: Path,
    user: str | None,
    queries_path: Path | None,
    chunk_tokens: int | None = None,
    per_page: bool = False,
) -> Eval:
    out = OUT_DIR / "local"
    path = queries_path or out / "queries.json"
    queries = [
        (q["query"], q["kind"], q.get("targets", []))
        for q in (json.loads(path.read_text(encoding="utf-8")) if path.exists() else [])
    ]

    def relevant(hit: Any, want: list[dict[str, Any]]) -> bool:
        return any(
            hit.item_id == t["item_id"]
            and ("page" not in t or hit.page_from <= t["page"] <= hit.page_to)
            for t in want
        )

    if chunk_tokens or per_page:
        items = _rechunk(db_path, user, chunk_tokens, per_page)
        out /= f"chunks-{chunk_tokens or 'default'}{'-page' if per_page else ''}"
    else:
        items = _read_items(db_path, user)
    return Eval(items, queries, relevant, out)


def sample(ev: Eval, n: int) -> None:
    """`n` passages from different files, to write questions from."""
    rng = random.Random(20261210)  # noqa: S311 (a repeatable sample, not a secret)
    passages = []
    for item in rng.sample(ev.items, min(n, len(ev.items))):
        _, c = rng.choice(item.chunks)
        passages.append(
            {
                "item_id": item.id,
                "file": item.name,
                "course_id": item.course_id,
                "pages": [c.page_from, c.page_to],
                "heading_path": c.heading_path,
                "text": c.text,
            }
        )
    ev.out.mkdir(parents=True, exist_ok=True)
    path = ev.out / "sample.json"
    path.write_text(json.dumps(passages, ensure_ascii=False, indent=1), encoding="utf-8")
    chunks = sum(len(item.chunks) for item in ev.items)
    courses = len({item.course_id for item in ev.items})
    print(f"{len(ev.items)} files, {chunks} chunks, {courses} courses → {path}")


async def _embed(models: list[str], ev: Eval) -> dict[str, Any]:
    import numpy as np

    from semestra.core.config import Settings
    from semestra.modules.ai import local_embedding, local_embedding_runtime
    from semestra.modules.files.embeddings import embedding_text

    settings = Settings(data_dir=OUT_DIR / "models")
    ids = [cid for item in ev.items for cid, _ in item.chunks]
    texts = [embedding_text(c.heading_path, c.text) for item in ev.items for _, c in item.chunks]
    result: dict[str, Any] = {"chunks": len(ids), "models": {}}
    try:
        for model in models:
            await asyncio.to_thread(local_embedding.download_blocking, settings, model)
            folder = local_embedding.model_dir(settings, model)
            start = time.monotonic()
            vectors: list[list[float]] = []
            for n in range(0, len(texts), 32):
                batch = texts[n : n + 32]
                vectors += await local_embedding_runtime.embed(folder, settings, batch, "passage")
                done = len(vectors)
                if done == len(texts) or done // 32 % 20 == 0:
                    rate = done / (time.monotonic() - start)
                    left = (len(texts) - done) / rate
                    print(
                        f"{model}: {done}/{len(texts)}, {rate:.1f}/s, ~{left:.0f} s left",
                        flush=True,
                    )
            seconds = time.monotonic() - start
            matrix = np.array(vectors, dtype=np.float32)
            matrix /= np.linalg.norm(matrix, axis=1, keepdims=True)
            nearest: dict[str, list[tuple[str, float]]] = {}
            for query, _, _ in ev.queries:
                (vector,) = await local_embedding_runtime.embed(folder, settings, [query], "query")
                q = np.array(vector, dtype=np.float32)
                distance = 1 - matrix @ (q / np.linalg.norm(q))
                order = np.argsort(distance)[:NEAREST]
                nearest[query] = [(ids[i], round(float(distance[i]), 5)) for i in order]
            result["models"][model] = {"embed_seconds": round(seconds, 1), "nearest": nearest}
            print(f"{model}: embedded {len(ids)} chunks in {seconds:.0f} s", flush=True)
    finally:
        local_embedding_runtime.close()
    return result


def embed(models: list[str], ev: Eval, out: Path) -> None:
    result = asyncio.run(_embed(models, ev))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result))
    print(out)


def _build_db(items: list[Item], folder: Path) -> Path:
    """A database at the migration head with the corpus indexed like `files.indexing` does."""
    from semestra.modules.files.keywords import index_text

    path = folder / "eval.db"
    env = {**os.environ, "SEMESTRA_DATABASE_URL": f"sqlite:///{path}"}
    subprocess.run(
        ["uv", "run", "--no-sync", "alembic", "upgrade", "head"],  # noqa: S607
        check=True,
        env=env,
        cwd=API_DIR,
        capture_output=True,
    )
    db = sqlite3.connect(path)
    db.execute("PRAGMA foreign_keys=OFF")
    now = "2026-12-10 00:00:00"
    rowid = 0
    for item in items:
        document = str(uuid.uuid5(NS, f"{item.id}#doc"))
        db.execute(
            "INSERT INTO files_items(id, course_id, kind, display_name, size_bytes, pinned, "
            "doc_status, active_document_id, user_id, created_at, updated_at, unseen) "
            "VALUES (?, ?, 'file', ?, 1, 0, 'ready', ?, ?, ?, ?, 0)",
            (item.id, item.course_id, item.name, document, USER, now, now),
        )
        for chunk_id, c in item.chunks:
            rowid += 1
            db.execute(
                "INSERT INTO files_chunks_fts(rowid, text, heading_path) VALUES (?, ?, ?)",
                (rowid, index_text(c.text), index_text(" > ".join(c.heading_path))),
            )
            db.execute(
                "INSERT INTO files_chunks(id, document_id, item_id, course_id, chunk_no, "
                "page_from, page_to, heading_path, text, token_count, content_hash, fts_rowid, "
                "user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    *(chunk_id, document, item.id, item.course_id, c.chunk_no, c.page_from),
                    *(c.page_to, json.dumps(c.heading_path), c.text, c.token_count),
                    *(c.content_hash, rowid, USER),
                ),
            )
    db.commit()
    db.close()
    return path


def _metrics(ranks: list[int | None]) -> str:
    n = len(ranks) or 1
    hit1 = sum(1 for r in ranks if r == 1) / n
    hit5 = sum(1 for r in ranks if r is not None and r <= 5) / n
    mrr = sum(1 / r for r in ranks if r is not None) / n
    return f"{hit1:.2f}/{hit5:.2f}/{mrr:.2f}"


def score(
    ev: Eval, semantic_path: Path | None, coverages: list[float] | None = None
) -> dict[str, Any]:
    """The report, or with `coverages` one report per value of `search.MIN_COVERAGE`."""
    from sqlalchemy import select

    from semestra.core.config import Settings
    from semestra.core.db import make_engine, make_sessionmaker
    from semestra.modules.files import search
    from semestra.modules.files.models import FilesChunk, FilesItem

    semantic = json.loads(semantic_path.read_text())["models"] if semantic_path else {}
    courses = sorted({item.course_id for item in ev.items})
    with tempfile.TemporaryDirectory() as folder:
        db_path = _build_db(ev.items, Path(folder))
        engine = make_engine(Settings(database_url=f"sqlite:///{db_path}"))
        session = make_sessionmaker(engine)()
        ctx = SimpleNamespace(db=session, user_id=USER)

        def first_relevant(rankings: list[list[str]], query: str, want: Any) -> int | None:
            """Fuses and merges like `search._finish`: the rank of the first relevant result, 0
            when there are results but none is relevant, None when there are none."""
            scores = search.reciprocal_rank_fusion(rankings)
            top = sorted(scores, key=lambda c: -scores[c])[: TOP_K * search.CANDIDATE_FACTOR]
            if not top:
                return None
            rows = session.execute(
                select(FilesChunk, FilesItem.display_name)
                .join(FilesItem, FilesItem.id == FilesChunk.item_id)
                .where(FilesChunk.id.in_(top))
            ).all()
            hits = search.merge_adjacent([(c, name, scores[c.id]) for c, name in rows], query)
            hits.sort(key=lambda h: -h.score)
            for rank, hit in enumerate(hits[:TOP_K], start=1):
                if ev.relevant(hit, want):
                    return rank
            return 0  # results, none relevant

        def report_for(coverage: float) -> dict[str, Any]:
            search.MIN_COVERAGE = coverage
            keyword = {q: search._keyword(ctx, q, courses, None) for q, _, _ in ev.queries}  # pyright: ignore[reportPrivateUsage, reportArgumentType]

            def table(rankings: Callable[[str], list[list[str]]]) -> dict[str, str]:
                ranks: dict[str, list[int | None]] = {kind: [] for kind in (*KINDS, "none")}
                for query, kind, want in ev.queries:
                    ranks[kind].append(first_relevant(rankings(query), query, want))
                row = {k: _metrics([r or None for r in ranks[k]]) for k in KINDS}
                row["unrelated with results"] = (
                    f"{sum(r == 0 for r in ranks['none'])}/{len(ranks['none'])}"
                )
                return row

            report: dict[str, Any] = {
                "questions": {k: sum(q[1] == k for q in ev.queries) for k in (*KINDS, "none")},
                "keyword": table(lambda q: [keyword[q]]),
            }
            for model, data in semantic.items():
                meaning = {
                    q: [cid for cid, _ in data["nearest"][q][: TOP_K * 8]] for q, _, _ in ev.queries
                }
                report[model] = {
                    "embed_seconds": data["embed_seconds"],
                    "meaning": table(lambda q, meaning=meaning: [meaning[q]]),
                    "hybrid": table(lambda q, meaning=meaning: [meaning[q], keyword[q]]),
                    "top distance": {
                        kind: [data["nearest"][q][0][1] for q, k, _ in ev.queries if k == kind]
                        for kind in (*KINDS, "none")
                    },
                }
            return report

        default = search.MIN_COVERAGE
        if coverages is None:
            result = report_for(default)
        else:
            result = {f"coverage {c}": report_for(c) for c in coverages}
        search.MIN_COVERAGE = default
        session.close()
        engine.dispose()
    return result


def print_report(report: dict[str, Any]) -> None:
    print("questions per kind:", report["questions"])
    print("hit@1/hit@5/MRR@8 by kind of question")
    rows = [("keyword", report["keyword"])]
    models = {k: v for k, v in report.items() if k not in ("keyword", "questions")}
    for model, data in models.items():
        rows += [(f"{model} meaning", data["meaning"]), (f"{model} hybrid", data["hybrid"])]
    width = max(len(name) for name, _ in rows) + 2
    print(" " * width + "".join(f"{k:<16}" for k in (*KINDS, "unrelated with results")))
    for name, row in rows:
        print(f"{name:<{width}}" + "".join(f"{v:<16}" for v in row.values()))
    for model, data in models.items():
        print(f"\n{model}: top hit's distance (min–max); a cut works only if 'none' sits apart")
        for kind, values in data["top distance"].items():
            if values:
                print(f"  {kind:<8} {min(values):.3f}–{max(values):.3f}")


def run(args: Any) -> None:
    if args.db:
        queries = Path(args.queries) if args.queries else None
        ev = local_eval(Path(args.db), args.user, queries, args.chunk_tokens, args.per_page)
    else:
        ev = docs_eval()
    if args.step == "sample":
        if not args.db:
            raise SystemExit("sample needs --db")
        sample(ev, args.n)
        return
    if not ev.queries:
        raise SystemExit("no questions: write them to the --queries file first")
    out = Path(args.out) if args.out else ev.out / "semantic.json"
    if args.step == "embed":
        embed(args.model or list(MODELS), ev, out)
        return
    semantic = Path(args.semantic) if args.semantic else (out if out.exists() else None)
    report = score(ev, semantic, args.coverage)
    if args.coverage:
        for name, each in report.items():
            print(f"\n== {name}")
            print_report(each)
    else:
        print_report(report)
    ev.out.mkdir(parents=True, exist_ok=True)
    (ev.out / "score.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
