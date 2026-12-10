"""File-search quality eval, in two steps.

  dump <repo> <work> <model...>   (needs the `embedding` extra and Hugging Face; run on a Mac)
      Embeds the corpus and the queries with each local model, writes <work>/semantic.json:
      {model: {query: [[chunk_id, cosine_distance], ...300 nearest]}} plus embed timings.
  analyze <repo> <work> <semantic.json>
      Builds the FTS index with this checkout's code and scores fusion variants.

Corpus: apps/docs (en + zh), one page per H2 section, plus docs/ specs as distractors. Chunk ids
are deterministic (file path + chunk number), so both steps agree.
"""

import asyncio
import glob
import json
import math
import re
import sys
import time
import uuid
from pathlib import Path

QUERIES = [
    ("what happens when I tick off a weekly reading that comes back every week", "para-en", [("tasks", "Repeating tasks")]),
    ("can I write the deadline inside the to-do name", "para-en", [("tasks", "Type dates, priorities and courses in the title")]),
    ("get my to-dos on my iPhone", "para-en", [("tasks", "See your tasks in Apple Reminders")]),
    ("the professor cancelled Monday's lecture", "para-en", [("calendar", "Move or cancel a class")]),
    ("show my timetable in Google Calendar", "para-en", [("calendar", "Export")]),
    ("I can't remember my login and I'm locked out", "para-en", [("account", "Forgot your password")]),
    ("sign in with my fingerprint instead of typing", "para-en", [("account", "Passkeys")]),
    ("are my secret keys saved in the zip I download", "para-en", [("data", "Back up")]),
    ("erase everything and load an old backup", "para-en", [("data", "Restore")]),
    ("remove my account forever", "para-en", [("data", "Delete your account")]),
    ("try made-up marks to see what my final could be", "para-en", [("grades", "Plan the rest of your grades")]),
    ("a course graded credit or no credit", "para-en", [("grades", "Pass/fail courses")]),
    ("keep my GPA private when someone looks at my screen", "para-en", [("grades", "Hide grades")]),
    ("a message every morning with what's due", "para-en", [("notifications", "Reminders")]),
    ("don't buzz me while I sleep", "para-en", [("notifications", "Quiet hours")]),
    ("put it on my phone's home screen like an app", "para-en", [("mobile", "Add to Home Screen")]),
    ("which model can read my handwriting", "para-en", [("ai/index", "Text recognition")]),
    ("how much will the AI features cost me", "para-en", [("ai/index", "Usage and cost")]),
    ("find passages that mean the same thing, not only the same words", "para-en", [("files", "Search inside files")]),
    ("the assistant should remember things about me between chats", "para-en", [("sem", "Memory")]),
    ("have the assistant do a job for me on a schedule", "para-en", [("sem", "Routines")]),
    ("hook up my university's Canvas", "para-en", [("lms/index", "1. Add a connection")]),
    ("install a newer release on my own server", "para-en", [("self-hosting/maintenance", "Upgrade")]),
    ("my TA's weekly drop-in hours", "para-en", [("calendar", "Enter your weekly meetings")]),
    ("how many days are left before an assignment is due", "para-en", [("grades", "Enter scores")]),
    ("change the weight of many assessments together", "para-en", [("grades", "Change several assessments at once")]),
    ("what do I need on the rest to reach my goal GPA", "para-en", [("grades", "See where a course is heading")]),
    ("a class that runs over two semesters", "para-en", [("grades", "Courses that span terms")]),
    ("turn deadlines in an email into to-dos", "para-en", [("tasks", "Add deadlines from pasted text")]),
    ("only show lectures on the calendar", "para-en", [("calendar", "Filter")]),
    ("alert me when the instructor posts something new", "para-en", [("notifications", "Activity")]),
    ("check what the assistant wants to change before it does", "para-en", [("sem", "Approve changes")]),
    ("the chat got really long", "para-en", [("sem", "Long conversations")]),
    ("stop AI spending more than ten dollars a month", "para-en", [("ai/index", "Usage and cost")]),
    ("忘记密码了怎么办", "para-zh", [("account", "Forgot your password")]),
    ("每周都要做的事怎么设置", "para-zh", [("tasks", "Repeating tasks")]),
    ("把课表放进手机自带的日历", "para-zh", [("calendar", "Export")]),
    ("备份文件里会不会有我的密钥", "para-zh", [("data", "Back up")]),
    ("成绩单出来以后在哪里填最终成绩", "para-zh", [("grades", "Final grade")]),
    ("晚上睡觉不想被打扰", "para-zh", [("notifications", "Quiet hours")]),
    ("让 Sem 每天早上自动帮我做事", "para-zh", [("sem", "Routines")]),
    ("自己服务器上的版本怎么更新", "para-zh", [("self-hosting/maintenance", "Upgrade")]),
    ("手写的笔记能不能识别出来", "para-zh", [("ai/index", "Text recognition")]),
    ("怎么连接学校的 Canvas 账号", "para-zh", [("lms/index", "1. Add a connection")]),
    ("怎么一次改好几个考核的权重", "para-zh", [("grades", "Change several assessments at once")]),
    ("跨两个学期的课怎么算成绩", "para-zh", [("grades", "Courses that span terms")]),
    ("把邮件里的截止日期变成待办", "para-zh", [("tasks", "Add deadlines from pasted text")]),
    ("日历上只看讲座", "para-zh", [("calendar", "Filter")]),
    ("AI 每个月最多花多少钱", "para-zh", [("ai/index", "Usage and cost")]),
    ("Sem 改数据之前先问我", "para-zh", [("sem", "Approve changes")]),
    ("对话太长了怎么办", "para-zh", [("sem", "Long conversations")]),
    ("passkey", "exact", [("account", "Passkeys")]),
    ("replace my data", "exact", [("data", "Restore")]),
    ("Smart parsing", "exact", [("tasks", "Type dates, priorities and courses in the title")]),
    ("LEC0101", "exact", [("calendar", "Enter your weekly meetings")]),
    ("Fill in to reach target", "exact", [("grades", "Plan the rest of your grades")]),
    ("提醒事项", "exact", [("tasks", "See your tasks in Apple Reminders")]),
    ("免打扰", "exact", [("notifications", "Quiet hours")]),
    ("/compact", "exact", [("sem", "Long conversations")]),
    ("Awaiting grade", "exact", [("grades", "Enter scores")]),
    ("best pizza near campus", "none", []),
    ("量子纠缠的哲学意义", "none", []),
    ("zxqv wobble frob", "none", []),
    ("recipe for banana bread", "none", []),
    ("who won the world cup", "none", []),
    ("巴黎明天的天气", "none", []),
    ("how to change a car tire", "none", []),
    ("猫为什么喜欢纸箱", "none", []),
    ("stock market prediction", "none", []),
]
NS = uuid.UUID("6f0d1a52-9f53-4f4e-9d39-6b3c2f1c0a11")


def strip_front(text: str) -> str:
    return re.sub(r"\A---\n.*?\n---\n", "", text, flags=re.S)


def sections(text: str) -> list[str]:
    parts = re.split(r"(?m)^(?=## )", strip_front(text))
    return [p for p in parts if p.strip()] if not parts[0].strip() else parts


def h2s(text: str) -> list[str]:
    return [m.group(1).strip() for m in re.finditer(r"(?m)^## (.+)$", strip_front(text))]


def corpus(repo: Path):
    """[(item_key, stem, [(chunk_id, chunk)])] in a fixed order."""
    from semestra.modules.files.chunking import chunk_pages

    docs = repo / "apps/docs/content/docs"
    out = []
    for path in sorted(docs.rglob("*.mdx")):
        key = str(path.relative_to(docs))
        stem = key.removesuffix(".mdx").removesuffix(".zh")
        pages = [(i + 1, s) for i, s in enumerate(sections(path.read_text(encoding="utf-8")))]
        out.append((key, stem, chunk_pages(pages)))
    for path in sorted(glob.glob(str(repo / "docs/**/*.md"), recursive=True)):
        text = Path(path).read_text(encoding="utf-8")
        pages, cur = [], ""
        for p in text.split("\n\n"):
            cur += p + "\n\n"
            if len(cur) > 3000:
                pages.append((len(pages) + 1, cur))
                cur = ""
        if cur:
            pages.append((len(pages) + 1, cur))
        key = str(Path(path).relative_to(repo))
        out.append((key, "spec:" + key, chunk_pages(pages)))
    return [
        (key, stem, [(str(uuid.uuid5(NS, f"{key}#{c.chunk_no}")), c) for c in chunks])
        for key, stem, chunks in out
    ]


async def dump(repo: Path, work: Path, models: list[str]) -> None:
    import numpy as np

    from semestra.core.config import Settings
    from semestra.modules.ai import local_embedding, local_embedding_runtime
    from semestra.modules.files.embeddings import embedding_text

    settings = Settings(data_dir=work / "data", database_url=f"sqlite:///{work / 'unused.db'}")
    files = corpus(repo)
    ids = [cid for _, _, chunks in files for cid, _ in chunks]
    texts = [embedding_text(c.heading_path, c.text) for _, _, chunks in files for _, c in chunks]
    out: dict = {"chunks": len(ids)}
    for model in models:
        await asyncio.to_thread(local_embedding.download_blocking, settings, model)
        folder = local_embedding.model_dir(settings, model)
        t = time.time()
        vecs = []
        for i in range(0, len(texts), 32):
            vecs += await local_embedding_runtime.embed(folder, settings, texts[i : i + 32], "passage")
        took = time.time() - t
        m = np.array(vecs, dtype=np.float32)
        m /= np.linalg.norm(m, axis=1, keepdims=True)
        per = {}
        qt = []
        for q, _, _ in QUERIES:
            t = time.perf_counter()
            v = np.array((await local_embedding_runtime.embed(folder, settings, [q], "query"))[0], dtype=np.float32)
            qt.append((time.perf_counter() - t) * 1000)
            v /= np.linalg.norm(v)
            dist = 1 - m @ v
            order = np.argsort(dist)[:300]
            per[q] = [[ids[i], round(float(dist[i]), 5)] for i in order]
        out[model] = {"embed_seconds": round(took, 1), "query_ms_median": sorted(qt)[len(qt) // 2], "hits": per}
        print(model, "embedded", len(ids), "chunks in", round(took), "s", flush=True)
    local_embedding_runtime.close()
    (work / "semantic.json").write_text(json.dumps(out))



# --- analyze ---------------------------------------------------------------------------------

USER, COURSE, PROGRAM = "u1", "c1", "01900000-0000-7000-8000-000000000000"
TOP_K = 8


def build_db(repo: Path, work: Path, files) -> Path:
    import os
    import shutil
    import sqlite3
    import subprocess

    from semestra.modules.files.keywords import index_text

    base = work / "base.db"
    if not base.exists():
        env = {**os.environ, "SEMESTRA_DATABASE_URL": f"sqlite:///{base}"}
        subprocess.run(["uv", "run", "alembic", "upgrade", "head"], check=True, env=env,
                       cwd=repo / "apps/api", capture_output=True)
    path = work / "eval.db"
    shutil.copy(base, path)
    con = sqlite3.connect(path)
    con.execute("PRAGMA foreign_keys=OFF")
    now = "2026-12-10 00:00:00"
    rowid = 0
    for key, stem, chunks in files:
        item = str(uuid.uuid5(NS, key))
        doc = str(uuid.uuid5(NS, key + "#doc"))
        con.execute(
            "INSERT INTO files_items(id, course_id, kind, display_name, size_bytes, pinned, doc_status,"
            " active_document_id, user_id, created_at, updated_at, unseen) VALUES (?,?,?,?,?,?,?,?,?,?,?,0)",
            (item, COURSE, "file", key, 1, 0, "ready", doc, USER, now, now),
        )
        for cid, ch in chunks:
            rowid += 1
            con.execute("INSERT INTO files_chunks_fts(rowid, text, heading_path) VALUES (?,?,?)",
                        (rowid, index_text(ch.text), index_text(" > ".join(ch.heading_path))))
            con.execute(
                "INSERT INTO files_chunks(id, document_id, item_id, course_id, chunk_no, page_from, page_to,"
                " heading_path, text, token_count, content_hash, fts_rowid, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (cid, doc, item, COURSE, ch.chunk_no, ch.page_from, ch.page_to, json.dumps(ch.heading_path),
                 ch.text, ch.token_count, ch.content_hash, rowid, USER),
            )
    con.commit()
    con.close()
    return path


def zscores(dists: list[float]) -> list[float]:
    """How far each distance stands out below the rest of the nearest ones (in standard deviations)."""
    if len(dists) < 3:
        return [0.0 for _ in dists]
    mean = sum(dists) / len(dists)
    sd = math.sqrt(sum((d - mean) ** 2 for d in dists) / len(dists)) or 1e-9
    return [(mean - d) / sd for d in dists]


def coverage(session, query: str, chunk_ids: list[str]) -> dict[str, float]:
    """For each chunk, the share of the query's word weight (BM25 idf) it contains."""
    from sqlalchemy import bindparam, text

    from semestra.modules.files import keywords

    terms = keywords.query_terms(query)
    if not terms or not chunk_ids:
        return {c: 0.0 for c in chunk_ids}
    rows = dict(session.execute(
        text("SELECT id, fts_rowid FROM files_chunks WHERE id IN :ids").bindparams(bindparam("ids", expanding=True)),
        {"ids": chunk_ids},
    ).all())
    total = session.execute(text("SELECT count(*) FROM files_chunks")).scalar() or 1
    weight: dict[str, float] = {}
    present: dict[str, set[int]] = {}
    for t in terms:
        m = keywords.match_expression([t])
        df = session.execute(text("SELECT count(*) FROM files_chunks_fts WHERE files_chunks_fts MATCH :m"), {"m": m}).scalar() or 0
        weight[t] = math.log((total - df + 0.5) / (df + 0.5) + 1)
        present[t] = set(session.execute(
            text("SELECT rowid FROM files_chunks_fts WHERE files_chunks_fts MATCH :m AND rowid IN :r").bindparams(bindparam("r", expanding=True)),
            {"m": m, "r": list(rows.values())},
        ).scalars().all())
    mass = sum(weight.values()) or 1.0
    return {c: sum(weight[t] for t in terms if rows[c] in present[t]) / mass for c in chunk_ids}


def main(repo: Path, work: Path, semantic_path: Path) -> None:
    from types import SimpleNamespace

    from sqlalchemy import select

    from semestra.core.config import Settings
    from semestra.core.db import make_engine, make_sessionmaker
    from semestra.modules.files import search
    from semestra.modules.files.models import FilesChunk, FilesItem

    files = corpus(repo)
    stems = {str(uuid.uuid5(NS, key)): stem for key, stem, _ in files}
    docs = repo / "apps/docs/content/docs"
    targets = {}
    for _, stem, _ in files:
        if not stem.startswith("spec:") and stem not in targets:
            targets[stem] = {h: i + 2 for i, h in enumerate(h2s((docs / f"{stem}.mdx").read_text(encoding="utf-8")))}
    db_path = build_db(repo, work, files)
    session = make_sessionmaker(make_engine(Settings(database_url=f"sqlite:///{db_path}")))()
    ctx = SimpleNamespace(db=session, user_id=USER)
    semantic = json.loads(semantic_path.read_text())

    def assemble(scores: dict[str, float], query: str):
        top = sorted(scores, key=lambda c: -scores[c])[: TOP_K * search.CANDIDATE_FACTOR]
        if not top:
            return []
        rows = session.execute(
            select(FilesChunk, FilesItem.display_name)
            .join(FilesItem, FilesItem.id == FilesChunk.item_id)
            .where(FilesChunk.id.in_(top))
        ).all()
        hits = search.merge_adjacent([(c, n, scores[c.id]) for c, n in rows], query)
        hits.sort(key=lambda h: -h.score)
        return hits[:TOP_K]

    def first_relevant(hits, want):
        for i, h in enumerate(hits):
            stem = stems[h.item_id]
            if any(stem == s and h.page_from <= targets[s][t] <= h.page_to for s, t in want):
                return i + 1
        return None

    def rrf(lists, weights, k=60):
        scores: dict[str, float] = {}
        for ranking, w in zip(lists, weights):
            for r, cid in enumerate(ranking):
                scores[cid] = scores.get(cid, 0.0) + w / (k + r + 1)
        return scores

    keyword = {q: search._keyword(ctx, q, [COURSE], None) for q, _, _ in QUERIES}
    covered = {q: coverage(session, q, keyword[q]) for q, _, _ in QUERIES}
    report: dict = {"chunks": semantic.get("chunks")}
    for model, data in semantic.items():
        if not isinstance(data, dict):
            continue
        nearest = data["hits"]
        z_top = {}
        for q, kind, _ in QUERIES:
            d = [x[1] for x in nearest[q][: TOP_K * 8]]
            z_top[q] = (round(zscores(d)[0], 2), round(d[0], 3))
        variants = {}

        def run(name, scored):
            rows = {}
            for q, kind, want in QUERIES:
                hits = assemble(scored(q), q)
                rows[q] = (kind, len(hits), first_relevant(hits, want) if want else None)
            variants[name] = rows

        sem = {q: [x[0] for x in nearest[q][: TOP_K * 8]] for q, _, _ in QUERIES}
        run("keyword", lambda q: rrf([keyword[q]], [1]))
        run("semantic", lambda q: rrf([sem[q]], [1]))
        run("hybrid (now)", lambda q: rrf([sem[q], keyword[q]], [1, 1]))
        for wk in (0.5, 0.3):
            run(f"hybrid kw×{wk}", lambda q, wk=wk: rrf([sem[q], keyword[q]], [1, wk]))
        run("hybrid k=10", lambda q: rrf([sem[q], keyword[q]], [1, 1], k=10))
        for need in (0.4, 0.6):
            strong = {q: [c for c in keyword[q] if covered[q][c] >= need] for q, _, _ in QUERIES}
            run(f"keyword cov>={need}", lambda q, strong=strong: rrf([strong[q]], [1]))
            run(f"hybrid kw cov>={need}", lambda q, strong=strong: rrf([sem[q], strong[q]], [1, 1]))
            for tau in (2.5, 3.0):
                def both(q, tau=tau, strong=strong):
                    d = nearest[q][: TOP_K * 8]
                    z = zscores([x[1] for x in d])
                    return rrf([[x[0] for x, zi in zip(d, z) if zi >= tau], strong[q]], [1, 1])
                run(f"hybrid kw cov>={need}, meaning z>={tau}", both)
        for tau in (2.0, 2.5, 3.0):
            def gated(q, tau=tau):
                d = nearest[q][: TOP_K * 8]
                z = zscores([x[1] for x in d])
                kept = [x[0] for x, zi in zip(d, z) if zi >= tau]
                return rrf([kept, keyword[q]], [1, 1])
            run(f"hybrid, meaning only if z>={tau}", gated)
        summary = {}
        for name, rows in variants.items():
            line = {}
            for kind in ("para-en", "para-zh", "exact"):
                sel = [r for r in rows.values() if r[0] == kind]
                line[kind] = "{:.2f}/{:.2f}/{:.2f}".format(
                    sum(1 for r in sel if r[2] == 1) / len(sel),
                    sum(1 for r in sel if r[2] and r[2] <= 5) / len(sel),
                    sum(1 / r[2] for r in sel if r[2]) / len(sel),
                )
            none = [r[1] for r in rows.values() if r[0] == "none"]
            line["none: queries with results"] = f"{sum(1 for n in none if n)}/{len(none)}"
            summary[name] = line
        report[model] = {
            "embed_seconds": data["embed_seconds"],
            "query_ms": data["query_ms_median"],
            "variants (hit@1/hit@5/MRR@8)": summary,
            "top1 z and distance by kind": {
                kind: sorted(z_top[q] for q, k, _ in QUERIES if k == kind) for kind in ("para-en", "para-zh", "exact", "none")
            },
            "rows": {name: {q: r[1:] for q, r in rows.items()} for name, rows in variants.items()},
        }
    out = work / "analysis.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1))
    for model in report:
        if isinstance(report[model], dict):
            print(f"== {model}")
            print(json.dumps(report[model]["variants (hit@1/hit@5/MRR@8)"], ensure_ascii=False, indent=1))
            print(json.dumps(report[model]["top1 z and distance by kind"], ensure_ascii=False))


def cli(argv: list[str]) -> None:
    cmd, repo, work = argv[0], Path(argv[1]), Path(argv[2])
    work.mkdir(parents=True, exist_ok=True)
    if cmd == "dump":
        asyncio.run(dump(repo, work, argv[3:]))
    else:
        main(repo, work, Path(argv[3]))
