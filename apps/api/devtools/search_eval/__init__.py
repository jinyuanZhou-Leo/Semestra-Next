"""File-search quality eval: how often `files.document.search` puts the right passage first.

    uv run python -m devtools search-eval embed [--model multilingual-e5-small ...]
    uv run python -m devtools search-eval score [--semantic FILE]

The corpus is the docs site (`apps/docs/content/docs`, English and Chinese, one page per H2
section) with the module specs in `docs/` as distractors, cut by the real chunker. The questions
are in `queries.py`; a hit is relevant when its page range covers the section that answers it.

`embed` embeds the corpus and the questions with local models (needs the `embedding` extra and
Hugging Face, so not in the cloud sandbox) and writes each question's 300 nearest chunks to
`data/search-eval/semantic.json`. `score` builds a database at the migration head, indexes the
corpus with this checkout's keyword rule, and scores keyword, meaning and hybrid search with the
real ranking code (`search._keyword`, `reciprocal_rank_fusion`, `merge_adjacent`), reading
meaning from that file; without it, keyword only. So a change to the keyword rule or the fusion is
measured without embedding again. It prints hit@1 / hit@5 / MRR@8 per kind of question, how many
unrelated questions still get results, and the top hit's distance per kind (whether a distance
cut could drop unrelated results). Not part of CI or of pytest.
"""

import asyncio
import json
import os
import re
import subprocess
import tempfile
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from devtools.search_eval.queries import QUERIES, Target

API_DIR = Path(__file__).resolve().parents[2]
REPO = API_DIR.parents[1]
OUT_DIR = API_DIR / "data" / "search-eval"
DOCS = REPO / "apps/docs/content/docs"
MODELS = ("multilingual-e5-small", "bge-m3")
NEAREST = 300
TOP_K = 8
KINDS = ("para-en", "para-zh", "exact")
USER, COURSE = "u1", "c1"
# Ids are derived from paths, so `embed` and `score` agree without sharing a database.
NS = uuid.UUID("6f0d1a52-9f53-4f4e-9d39-6b3c2f1c0a11")

Chunks = list[tuple[str, Any]]  # (chunk id, files.chunking.Chunk)


def _sections(text: str) -> list[str]:
    """An mdx page cut before each H2, front matter dropped."""
    body = re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.S)
    return [part for part in re.split(r"(?m)^(?=## )", body) if part.strip()]


def _h2s(text: str) -> list[str]:
    return [m.group(1).strip() for m in re.finditer(r"(?m)^## (.+)$", text)]


def corpus() -> list[tuple[str, str, Chunks]]:
    """(item key, docs page stem or "spec:<path>", chunks), in a fixed order."""
    from semestra.modules.files.chunking import chunk_pages

    found: list[tuple[str, str, list[Any]]] = []
    for path in sorted(DOCS.rglob("*.mdx")):
        key = str(path.relative_to(DOCS))
        stem = key.removesuffix(".mdx").removesuffix(".zh")
        sections = _sections(path.read_text(encoding="utf-8"))
        found.append((key, stem, chunk_pages([(n + 1, s) for n, s in enumerate(sections)])))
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
        found.append((key, f"spec:{key}", chunk_pages(pages)))
    return [
        (key, stem, [(str(uuid.uuid5(NS, f"{key}#{c.chunk_no}")), c) for c in chunks])
        for key, stem, chunks in found
    ]


async def _embed(models: list[str], files: list[tuple[str, str, Chunks]]) -> dict[str, Any]:
    import numpy as np

    from semestra.core.config import Settings
    from semestra.modules.ai import local_embedding, local_embedding_runtime
    from semestra.modules.files.embeddings import embedding_text

    settings = Settings(data_dir=OUT_DIR / "models")
    ids = [cid for _, _, chunks in files for cid, _ in chunks]
    texts = [embedding_text(c.heading_path, c.text) for _, _, chunks in files for _, c in chunks]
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
            seconds = time.monotonic() - start
            matrix = np.array(vectors, dtype=np.float32)
            matrix /= np.linalg.norm(matrix, axis=1, keepdims=True)
            nearest: dict[str, list[tuple[str, float]]] = {}
            for query, _, _ in QUERIES:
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


def embed(models: list[str], out: Path) -> None:
    result = asyncio.run(_embed(models, corpus()))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result))
    print(out)


def _build_db(files: list[tuple[str, str, Chunks]], folder: Path) -> Path:
    """A database at the migration head with the corpus indexed like `files.indexing` does."""
    import sqlite3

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
    for key, _, chunks in files:
        item, document = str(uuid.uuid5(NS, key)), str(uuid.uuid5(NS, f"{key}#doc"))
        db.execute(
            "INSERT INTO files_items(id, course_id, kind, display_name, size_bytes, pinned, "
            "doc_status, active_document_id, user_id, created_at, updated_at, unseen) "
            "VALUES (?, ?, 'file', ?, 1, 0, 'ready', ?, ?, ?, ?, 0)",
            (item, COURSE, key, document, USER, now, now),
        )
        for chunk_id, c in chunks:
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
                    *(chunk_id, document, item, COURSE, c.chunk_no, c.page_from, c.page_to),
                    *(json.dumps(c.heading_path), c.text, c.token_count, c.content_hash),
                    *(rowid, USER),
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


def score(semantic_path: Path | None) -> dict[str, Any]:
    from sqlalchemy import select

    from semestra.core.config import Settings
    from semestra.core.db import make_engine, make_sessionmaker
    from semestra.modules.files import search
    from semestra.modules.files.models import FilesChunk, FilesItem

    files = corpus()
    stems = {str(uuid.uuid5(NS, key)): stem for key, stem, _ in files}
    # Section n of a docs page is page n + 1 of its item: page 1 is the text before the first H2.
    sections: dict[str, dict[str, int]] = {}
    for _, stem, _ in files:
        if not stem.startswith("spec:") and stem not in sections:
            text = (DOCS / f"{stem}.mdx").read_text(encoding="utf-8")
            sections[stem] = {title: n + 2 for n, title in enumerate(_h2s(text))}
    semantic = json.loads(semantic_path.read_text())["models"] if semantic_path else {}

    with tempfile.TemporaryDirectory() as folder:
        engine = make_engine(Settings(database_url=f"sqlite:///{_build_db(files, Path(folder))}"))
        session = make_sessionmaker(engine)()
        ctx = SimpleNamespace(db=session, user_id=USER)

        def first_relevant(rankings: list[list[str]], query: str, want: list[Target]) -> int | None:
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
                stem = stems[hit.item_id]
                if any(
                    stem == page and hit.page_from <= sections[page][title] <= hit.page_to
                    for page, title in want
                ):
                    return rank
            return 0  # results, none relevant

        keyword = {q: search._keyword(ctx, q, [COURSE], None) for q, _, _ in QUERIES}  # pyright: ignore[reportPrivateUsage, reportArgumentType]

        def table(rankings: Callable[[str], list[list[str]]]) -> dict[str, str]:
            ranks: dict[str, list[int | None]] = {kind: [] for kind in (*KINDS, "none")}
            for query, kind, want in QUERIES:
                ranks[kind].append(first_relevant(rankings(query), query, want))
            row = {k: _metrics([r or None for r in ranks[k]]) for k in KINDS}
            row["unrelated with results"] = (
                f"{sum(r == 0 for r in ranks['none'])}/{len(ranks['none'])}"
            )
            return row

        report: dict[str, Any] = {"keyword": table(lambda q: [keyword[q]])}
        for model, data in semantic.items():
            meaning = {
                q: [cid for cid, _ in data["nearest"][q][: TOP_K * 8]] for q, _, _ in QUERIES
            }
            report[model] = {
                "embed_seconds": data["embed_seconds"],
                "meaning": table(lambda q, meaning=meaning: [meaning[q]]),
                "hybrid": table(lambda q, meaning=meaning: [meaning[q], keyword[q]]),
                "top distance": {
                    kind: [
                        min(d for _, d in data["nearest"][q][:1])
                        for q, k, _ in QUERIES
                        if k == kind
                    ]
                    for kind in (*KINDS, "none")
                },
            }
        session.close()
        engine.dispose()
    return report


def print_report(report: dict[str, Any]) -> None:
    print("hit@1/hit@5/MRR@8 by kind of question")
    rows = [("keyword", report["keyword"])]
    for model, data in report.items():
        if model != "keyword":
            rows += [(f"{model} meaning", data["meaning"]), (f"{model} hybrid", data["hybrid"])]
    width = max(len(name) for name, _ in rows) + 2
    print(" " * width + "".join(f"{k:<16}" for k in (*KINDS, "unrelated with results")))
    for name, row in rows:
        print(f"{name:<{width}}" + "".join(f"{v:<16}" for v in row.values()))
    for model, data in report.items():
        if model == "keyword":
            continue
        print(f"\n{model}: top hit's distance (min–max); a cut works only if 'none' sits apart")
        for kind, values in data["top distance"].items():
            print(f"  {kind:<8} {min(values):.3f}–{max(values):.3f}")


def run(args: Any) -> None:
    out = Path(args.out) if args.out else OUT_DIR / "semantic.json"
    if args.step == "embed":
        embed(args.model or list(MODELS), out)
        return
    semantic = Path(args.semantic) if args.semantic else (out if out.exists() else None)
    report = score(semantic)
    print_report(report)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "score.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
