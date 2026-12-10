"""What a keyword is in file search (M07 §3.2): one rule for the index, the query and the marks.

Text is matched by whole words, the way people read it: `exam` finds "exam" and "exams" but not
"example", `lab` does not find "available". Words are compared after Unicode compatibility
folding (PDF ligatures such as "ﬁ", full-width letters), without case or accents, and English
words by their stem (the FTS5 `porter` tokenizer). Chinese, Japanese and Korean characters are
words of one character each: a query's run of them matches as overlapping pairs, so 期中 finds
"期中考试" and a question finds the passages that share most of its pairs.

The index is the FTS5 table `files_chunks_fts` (`TOKENIZER`). It is contentless, so what it
indexes can differ from the stored text: `index_text` puts an invisible separator between
adjacent CJK characters, which the tokenizer treats like a space. Marks in snippets come from
the same tokenizer (FTS5 `highlight` over a temporary table), so a marked word is exactly a word
the search matched.
"""

import re
import sqlite3
import unicodedata
from collections.abc import Sequence

TOKENIZER = "porter unicode61 remove_diacritics 2"
MAX_TERMS = 40

_SEPARATOR = "​"  # zero width space: a separator for unicode61, invisible if ever shown
_CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯豈-﫿]")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_OPEN, _CLOSE = "\x01", "\x02"
# English function words: Lucene's English stop set plus the pronouns and question words students'
# questions are full of. Nearly every passage has them, so they would match and be marked
# everywhere ("the", "I" in "I/O"). Kept when a query has nothing else.
STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "if", "in", "into", "is", "it",
    "no", "not", "of", "on", "or", "such", "that", "the", "their", "then", "there", "these",
    "they", "this", "to", "was", "will", "with", "i", "me", "my", "we", "our", "you", "your",
    "he", "she", "his", "her", "its", "them", "what", "when", "where", "which", "who", "whom",
    "why", "how", "do", "does", "did", "can", "could", "should", "would", "am", "been", "has",
    "have", "had", "about", "from",
})  # fmt: skip


def _is_cjk(ch: str) -> bool:
    return bool(_CJK.match(ch))


def _prepare(text: str) -> tuple[str, list[int]]:
    """`text` as the index sees it, and for each of its characters the position in `text` it
    came from. Folded one character at a time, so positions map back."""
    out: list[str] = []
    origin: list[int] = []
    previous_cjk = False
    for index, ch in enumerate(text):
        folded = unicodedata.normalize("NFKC", ch)
        cjk = _is_cjk(ch)
        if cjk and previous_cjk:
            out.append(_SEPARATOR)
            origin.append(index)
        previous_cjk = cjk
        out.append(folded)
        origin += [index] * len(folded)
    return "".join(out), origin


def index_text(text: str) -> str:
    """What `files_chunks_fts` indexes for `text`."""
    return _prepare(text)[0]


def weighted_terms(query: str) -> list[tuple[str, float]]:
    """The query's words, folded like the index: each Latin word on its own, CJK runs as
    overlapping pairs (a single character alone). `STOPWORDS` dropped unless that leaves nothing,
    duplicates dropped, at most `MAX_TERMS`.

    Each term comes with its share of the query: a word counts 1, and a run of CJK characters
    counts 1 in all, shared by its pairs (a question in Chinese is one long run, so counting each
    pair as a word would make it look like many words, few of which any passage has).
    """
    folded = unicodedata.normalize("NFKC", _CONTROL.sub(" ", query))
    terms: list[tuple[str, float]] = []
    for word in re.findall(r"[^\W_]+", folded):
        run = ""
        latin = ""
        for ch in word + " ":
            if ch != " " and _is_cjk(ch):
                if latin:
                    terms.append((latin, 1.0))
                    latin = ""
                run += ch
                continue
            if run:
                pairs = [run] if len(run) == 1 else [run[i : i + 2] for i in range(len(run) - 1)]
                terms += [(pair, 1 / len(pairs)) for pair in pairs]
                run = ""
            if ch != " ":
                latin += ch
        if latin:
            terms.append((latin, 1.0))
    content = [t for t in terms if t[0].casefold() not in STOPWORDS]
    kept: dict[str, float] = {}
    for term, weight in content or terms:
        kept.setdefault(term, weight)
    return list(kept.items())[:MAX_TERMS]


def query_terms(query: str) -> list[str]:
    return [term for term, _ in weighted_terms(query)]


def counted_terms(terms: Sequence[tuple[str, float]]) -> list[tuple[str, float]]:
    """The terms whose share a passage must have (`search.MIN_COVERAGE`): the Latin words when
    the query has any, else all. A question written in Chinese around English terms ("MOSFET
    饱和区的例题") is mostly asked about English material, where its Chinese never matches."""
    latin = [(term, weight) for term, weight in terms if not _is_cjk(term[0])]
    return latin or list(terms)


def match_expression(terms: Sequence[str]) -> str | None:
    """An FTS5 query that matches any of `terms` (a CJK pair as a phrase); None without terms."""
    if not terms:
        return None
    return " OR ".join('"' + index_text(t).replace('"', '""') + '"' for t in terms)


def marks(texts: Sequence[str], match: str | None) -> list[list[tuple[int, int]]]:
    """For each text, the `[start, end)` spans the search matched in it, in order."""
    spans: list[list[tuple[int, int]]] = [[] for _ in texts]
    if match is None or not texts:
        return spans
    prepared = [_prepare(_CONTROL.sub(" ", t)) for t in texts]
    db = sqlite3.connect(":memory:")
    try:
        db.execute(f"CREATE VIRTUAL TABLE t USING fts5(body, tokenize='{TOKENIZER}')")
        db.executemany(
            "INSERT INTO t(rowid, body) VALUES (?, ?)",
            [(n, indexed) for n, (indexed, _) in enumerate(prepared)],
        )
        rows = db.execute(
            "SELECT rowid, highlight(t, 0, ?, ?) FROM t WHERE t MATCH ?", (_OPEN, _CLOSE, match)
        ).fetchall()
    finally:
        db.close()
    for row, marked in rows:
        origin = prepared[row][1]
        position, start = 0, 0
        for ch in marked:
            if ch == _OPEN:
                start = position
            elif ch == _CLOSE:
                if position > start:
                    spans[row].append((origin[start], origin[position - 1] + 1))
            else:
                position += 1
    return spans
