"""Pure parts of `files.document.search`: query terms, fusion, snippets."""

import importlib.util
from pathlib import Path

from semestra.modules.files.keywords import index_text, query_terms
from semestra.modules.files.search import make_snippet, reciprocal_rank_fusion


def test_query_terms_are_words_and_cjk_pairs():
    assert query_terms("APS105 midterm 期中考试 of 课") == [
        "APS105", "midterm", "期中", "中考", "考试", "课",
    ]  # fmt: skip
    # Function words match nearly every passage; they count only when there is nothing else.
    assert query_terms("When can I ask the professor?") == ["ask", "professor"]
    assert query_terms("The Who") == ["The", "Who"]
    assert query_terms("“exam?”") == ["exam"]
    # Control characters would end the FTS5 string early.
    assert query_terms("x\x00bcd mid\nterm") == ["x", "bcd", "mid", "term"]
    # Folded like the index: a ligature and full-width letters are plain letters.
    assert query_terms("ﬁnal \uff21\uff30\uff33105期中") == ["final", "APS105", "期中"]


def test_the_migration_indexes_existing_chunks_like_new_ones():
    # 0112 rebuilt the index with its own copy of `index_text`; if the two differ, chunks stored
    # before it match differently from chunks stored after it. Changing `index_text` needs a new
    # migration that rebuilds the index again.
    path = Path(__file__).parents[5] / "migrations/versions/0112_files_fts_whole_words.py"
    spec = importlib.util.spec_from_file_location("m0112", path)
    assert spec
    assert spec.loader
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    sample = "Midterm ﬁnal \uff21\uff30\uff33105 期中考试\uff0cカタカナ 한국어 Café"
    assert migration._index_text(sample) == index_text(sample)


def test_rrf_rewards_items_found_by_both_rankings():
    scores = reciprocal_rank_fusion([["a", "b", "c"], ["c", "a"]])
    assert max(scores, key=lambda k: scores[k]) == "a"
    assert scores["c"] > scores["b"]


def test_snippet_marks_the_words_matched_and_trims():
    text = "x " * 300 + "The midterm exams are worth 30 percent." + " y" * 300
    snippet = make_snippet(text, "midterm exam")
    assert "<mark>midterm</mark> <mark>exams</mark>" in snippet
    assert snippet.startswith("…")
    assert snippet.endswith("…")
    assert len(snippet) < 300
    # Whole words only: "example" is not "exam".
    assert make_snippet("An example, then the exam.", "exam") == (
        "An example, then the <mark>exam</mark>."
    )
    assert make_snippet("期中考试时间", "考试时间") == "期中<mark>考试时间</mark>"
    assert make_snippet("ﬁnal exam", "final") == "<mark>ﬁnal</mark> exam"
    assert "<mark>" not in make_snippet("a <mark>fake</mark> tag", "")


def test_snippets_are_plain_text():
    snippet = make_snippet("## **Squeeze theorem**\nIf *g* ≤ f ≤ h, then `lim f` = L.", "squeeze")
    assert snippet == "<mark>Squeeze</mark> theorem If g ≤ f ≤ h, then lim f = L."
