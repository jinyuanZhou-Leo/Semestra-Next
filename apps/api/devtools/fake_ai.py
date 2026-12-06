"""A fake OpenAI-compatible model server, for working on AI features without a provider key.

Add it in Semestra as an "OpenAI-compatible" provider (base URL `http://127.0.0.1:8091/v1`, any
key, capabilities chat, tools, vision, structured and embedding; `pnpm dev:demo` does this). It
answers deterministically:

- Chat: with tools offered and none called yet, it calls one: `/call <tool> {json}` in the last
  user message picks it, otherwise `search_tools` when offered. Then it answers in Markdown,
  in Chinese when the user wrote Chinese. Short requests without tools (titles) get a short title.
- Structured output (`response_format: json_schema`): data that fits the schema. Extraction leaves
  (`value`, `quote`, `page`, `confidence`) are filled from the document text in the request: lines
  with a date or a percentage become the items, quoted verbatim with their `[page N]`; lines
  with a weekday and hours ("Office hours: Ada, Wed 15:00-16:00, BA 4120") become weekly meetings.
  An announcement's changes (M09 §4.3) name the listed items by key: a sentence with an item's
  title and a day, time or room changes it ("Lab 3 is extended to Monday 23:59").
- Images (vision, OCR): a few lines of Markdown with LaTeX formulas.
- Embeddings: hashed bag of words, so texts sharing words are close.
- Prompt cache (OpenAI-style automatic caching): `usage.prompt_tokens_details.cached_tokens` is the
  longest prefix a request shares with an earlier one of the same `prompt_cache_key` (one shared
  key if absent), in 128-token blocks, 0 below 1024 tokens (four characters a token; the prompt is
  the tools, then the messages). Entries live 5 minutes after their last use, 24 h with
  `prompt_cache_retention: "24h"`. `python -m devtools fake --server ai clock '{"advance": 600}'`
  moves the cache's clock ahead; `fake --server ai reset` clears it.

Real-model checks still use a real provider (the cheapest model); this server only exercises
Semestra's side. Faults and the request log: `devtools/control.py`.
"""

import hashlib
import json
import math
import re
import time
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from devtools.control import Control, ControlMiddleware

Json = dict[str, Any]
MODELS = ("fake-chat", "fake-embed")
DIMENSIONS = 384
OCR_TEXT = (
    "## Midterm solutions\n\n"
    "1. By Ohm's law, $V = IR = 12\\,\\text{V}$.\n"
    "2. The Thevenin resistance is the parallel combination\n\n"
    "$$R_{th} = \\frac{R_1 R_2}{R_1 + R_2} = 4\\,\\text{k}\\Omega$$\n\n"
    "3. The capacitor voltage is $v_C(t) = V_s\\left(1 - e^{-t/RC}\\right)$ for $t \\ge 0$."
)
DATE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
PERCENT = re.compile(r"(\d+(?:\.\d+)?)\s*%")
LEAF = {"value", "quote", "page", "confidence"}
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
WEEKLY = re.compile(
    r"\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s+(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})", re.I
)


def error_body(status: int, message: str) -> Json:
    kinds = {401: "invalid_api_key", 402: "insufficient_quota", 429: "rate_limit_exceeded"}
    return {
        "error": {
            "message": message,
            "type": kinds.get(status, "server_error"),
            "code": kinds.get(status, "server_error"),
        }
    }


# --- reading the request ------------------------------------------------------------------------


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(str(p.get("text", "")) for p in content if isinstance(p, dict))
    return ""


def _has_image(messages: list[Json]) -> bool:
    return any(
        isinstance(m.get("content"), list)
        and any(
            isinstance(p, dict) and p.get("type") in ("image_url", "input_image")
            for p in m["content"]
        )
        for m in messages
    )


def _question(text: str) -> str:
    """What the user typed, without the lines Semestra adds around it ("[Sent …]", "User:")."""
    lines = [ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("[")]
    return re.sub(r"^\s*User:\s*", "", lines[-1] if lines else text).strip()


def _chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


class Row:
    """A line of the document that looks like an item (it has a date or a percentage)."""

    def __init__(self, page: int, line: str):
        self.page = page
        self.line = line.strip()
        self.date = m.group(1) if (m := DATE.search(line)) else None
        self.percent = float(m.group(1)) if (m := PERCENT.search(line)) else None
        rest = PERCENT.sub(" ", DATE.sub(" ", self.line))
        title = re.split(r"[:|\t]| - |–", rest.strip("|- "), maxsplit=1)[0]
        title = re.sub(r"\b(due|on|by)\s*$", "", re.sub(r"\s+", " ", title).strip(), flags=re.I)
        self.title = title.strip(" :|-") or self.line[:40]
        # A weekly time: "Lecture: Tue 09:00-10:00, BA 1130", "Office hours: Ada, Wed 15:00-16:00".
        self.weekly = WEEKLY.search(self.line)
        head, _, tail = self.line.partition(":")
        parts = [p.strip() for p in tail.split(",")]
        self.kind = head.strip() if self.weekly else None
        self.host = parts[0] if self.weekly and len(parts) > 2 else None
        self.location = parts[-1] if self.weekly and len(parts) > 1 else None


def _lines(text: str) -> list[str]:
    """The document's lines, without the tags Semestra wraps documents in."""
    return [
        ln
        for ln in text.splitlines()
        if ln.strip() and not re.fullmatch(r"\s*</?[\w-][^>]*>\s*", ln)
    ]


def _rows(text: str) -> list[Row]:
    rows, fallback, page = [], [], 1
    for line in _lines(text):
        if m := re.match(r"\s*\[page (\d+)\]", line):
            page = int(m.group(1))
            continue
        row = Row(page, line)
        (rows if row.date or row.percent is not None or row.weekly else fallback).append(row)
    return rows or fallback[:5] or [Row(1, "Example item")]


# --- filling a JSON schema ----------------------------------------------------------------------


class Filler:
    def __init__(self, schema: Json, text: str):
        self.defs: Json = schema.get("$defs", {}) | schema.get("definitions", {})
        self.rows = _rows(text)
        self.all_rows = [Row(1, line) for line in _lines(text)] or self.rows
        self.text = text
        self.codes = re.findall(r"\b[A-Z]{3}\d{3}[HY]\d\b", text)

    def rows_for(self, name: str) -> list[Row]:
        """Weighted lines without a date for categories, dated lines for everything else."""
        name = name.lower()
        weights = [r for r in self.rows if r.percent is not None and not r.date]
        dated = [r for r in self.rows if r.date]
        weekly = [r for r in self.rows if r.weekly]
        if any(w in name for w in ("categor", "component", "weight")):
            return weights or self.rows
        if any(w in name for w in ("meeting", "cell")):
            return weekly or dated or self.rows
        if weekly:
            return [r for r in self.rows if not r.weekly] or self.rows
        return dated or self.rows

    def nullable(self, schema: Json) -> bool:
        options = schema.get("anyOf") or schema.get("oneOf") or []
        kind = schema.get("type")
        return any(o.get("type") == "null" for o in options) or (
            isinstance(kind, list) and "null" in kind
        )

    def resolve(self, schema: Json) -> Json:
        while "$ref" in schema:
            schema = self.defs.get(schema["$ref"].rsplit("/", 1)[-1], {})
        if options := schema.get("anyOf") or schema.get("oneOf"):
            schema = next((o for o in options if o.get("type") != "null"), options[0])
            return self.resolve(schema)
        if "allOf" in schema and len(schema["allOf"]) == 1:
            return self.resolve(schema["allOf"][0])
        return schema

    def fill(self, schema: Json, name: str = "", row: Row | None = None) -> Any:
        schema = self.resolve(schema)
        if "enum" in schema:
            return schema["enum"][0]
        if "const" in schema:
            return schema["const"]
        kind = schema.get("type")
        if isinstance(kind, list):
            kind = next((k for k in kind if k != "null"), "string")
        props: Json = schema.get("properties", {})
        if kind == "object" or props:
            if set(props) == LEAF:
                if row is None and "code" in name and self.codes:
                    row = next(r for r in self.all_rows if self.codes[0] in r.line)
                if row is None and self.nullable(props["value"]):
                    # A field of the whole document (the course title…): not stated.
                    return {"value": None, "quote": "", "page": 0, "confidence": 0}
                row = row or self.all_rows[0]
                return {
                    "value": self.fill(props["value"], name, row),
                    "quote": row.line[:200],
                    "page": row.page,
                    "confidence": 0.9,
                }
            return {key: self.fill(sub, key, row) for key, sub in props.items()}
        if kind == "array":
            items = self.resolve(schema.get("items", {}))
            if items.get("type") == "object" or items.get("properties"):
                return [self.fill(items, name, r) for r in self.rows_for(name)[:8]]
            return [self.fill(items, name, row) for _ in range(2)]
        if kind in ("number", "integer"):
            value = self.number(name.lower(), row)
            return int(value) if kind == "integer" else value
        if kind == "boolean":
            return False
        return self.string(name.lower(), schema, row)

    def number(self, name: str, row: Row | None) -> float:
        if any(w in name for w in ("weight", "percent", "share")):
            return row.percent if row and row.percent is not None else 10.0
        if "page" in name:
            return row.page if row else 1
        if "credit" in name:
            return 0.5
        if any(w in name for w in ("score", "grade", "mark")):
            return 85.0
        if any(w in name for w in ("point", "max", "out_of")):
            return 100.0
        if "confidence" in name:
            return 0.9
        if "weekday" in name or "day" in name:
            if row and row.weekly:
                return WEEKDAYS.index(row.weekly.group(1).lower()) + 1
            return 1
        return 1.0

    def string(self, name: str, schema: Json, row: Row | None) -> str:
        fmt = schema.get("format", "")
        soon = (datetime.now(UTC) + timedelta(days=7)).date().isoformat()
        if fmt == "date" or (any(w in name for w in ("date", "due", "day")) and "time" not in name):
            return row.date if row and row.date else soon
        if fmt == "date-time" or name.endswith("_at"):
            return f"{row.date if row and row.date else soon}T23:59:00Z"
        if "time" in name:
            if row and row.weekly:
                return row.weekly.group(3 if "end" in name else 2).zfill(5)
            return "09:00"
        if row and row.weekly and name in ("type", "host", "location", "weeks_text"):
            return {"type": row.kind, "host": row.host, "location": row.location}.get(name) or ""
        if "code" in name:
            return self.codes[0] if self.codes else "ECE201H1"
        if "email" in name:
            return "instructor@example.edu"
        if "url" in name:
            return "https://example.edu"
        if "color" in name:
            return "blue"
        if any(w in name for w in ("location", "room")):
            return "BA 1130"
        if any(w in name for w in ("type", "kind", "category")):
            return "Exams" if row and "exam" in row.line.lower() else "Assignments"
        if (
            row
            and self.codes
            and self.codes[0] in row.line
            and any(w in name for w in ("title", "name"))
        ):
            return row.line.split(self.codes[0], 1)[1].strip(" :-") or row.title
        return row.title if row else self.rows[0].title


# --- what an announcement changes (M09 §4.3) ----------------------------------------------------

LISTED = re.compile(r"^- ([ATCEL]\d+): (.+?)(?: \((.*)\))?$", re.M)
DAY_WORDS = r"(?:next |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)"
DAY_TEXT = re.compile(rf"\b{DAY_WORDS}\b", re.I)
TIME = re.compile(r"\b([01]?\d|2[0-3]):([0-5]\d)\b")
ROOM = re.compile(r"\bin ([A-Z]{2,}\s?\d{2,})")
NEW = re.compile(
    r"\b(review session|extra (?:class|session|lecture)|make-?up (?:class|quiz))\b", re.I
)


def _is_announcement_schema(schema: Json) -> bool:
    defs = schema.get("$defs", {}) | schema.get("definitions", {})
    return set(schema.get("properties", {})) == {"changes"} and any(
        "class_day_text" in d.get("properties", {}) for d in defs.values()
    )


def _leaf(value: Any, quote: str) -> Json:
    if value is None:
        return {"value": None, "quote": "", "page": 0, "confidence": 0}
    return {"value": value, "quote": quote[:200], "page": 1, "confidence": 0.9}


def _change_fields(schema: Json) -> Json:
    """Each field of a change, empty: null, or "" for text."""
    defs = schema.get("$defs", {}) | schema.get("definitions", {})
    props = next(
        d["properties"] for d in defs.values() if "class_day_text" in d.get("properties", {})
    )
    out: Json = {}
    for name, ref in props.items():
        node = Filler(schema, "").resolve(ref)
        value = node.get("properties", {}).get("value", {})
        text = value.get("type") == "string" and "format" not in value
        out[name] = {"value": "" if text else None, "quote": "", "page": 0, "confidence": 0}
    return out


def _announcement_changes(listing: str, text: str, empty: Json) -> Json:
    """The changes a teacher's announcement makes to the listed items, read by plain matching:
    a sentence naming an item's title with a day, time or room changes that item (a class:
    "no lecture"/"cancelled" with a weekday); "review session" and the like on a day is a new
    event. Keys and wording follow the instructions, so the import review shows real items."""
    listed = [(m.group(1), m.group(2).strip()) for m in LISTED.finditer(listing)]
    sentences = [
        s.strip()
        for line in _lines(text)
        if not line.lstrip().startswith("[")
        for s in re.split(r"(?<=[.!?])\s+", line)
        if s.strip()
    ]
    changes: list[Json] = []
    for sentence in sentences:
        lower = sentence.lower()
        day = DAY_TEXT.search(sentence)
        full = DATE.search(sentence)
        clock = TIME.search(sentence)
        room = ROOM.search(sentence)
        later = any(w in lower for w in ("extend", "extension", "postpone", "pushed back"))
        shift = "later" if later else "earlier" if "moved up" in lower else None
        fields = {
            "day_text": _leaf(day.group(0) if day else None, sentence),
            "day": _leaf(full.group(1) if full else None, sentence),
            "start_time": _leaf(
                f"{int(clock.group(1)):02d}:{clock.group(2)}" if clock else None, sentence
            ),
            "location": _leaf(room.group(1) if room else None, sentence),
            "shift": _leaf(shift, sentence),
        }
        if match := NEW.search(sentence):
            if day or full:
                changes.append(
                    {"kind": _leaf("new_event", sentence), "item": _leaf(None, sentence),
                     "title": _leaf(match.group(1).capitalize(), sentence)} | fields
                )  # fmt: skip
            continue
        if re.search(r"\b(no (?:lecture|class|tutorial|lab)|(?:lecture|class) is cancel)", lower):
            classes = [key for key, _ in listed if key.startswith("C")]
            if classes and day:
                changes.append({
                    "kind": _leaf("class_cancelled", sentence),
                    "item": _leaf(classes[0], sentence),
                    "class_day_text": _leaf(day.group(0), sentence),
                })  # fmt: skip
            continue
        if not (day or full or clock or room):
            continue
        for key, title in listed:
            if key[0] in "CL" or title.lower() not in lower:
                continue
            kind = "event_changed" if key[0] == "E" else "deadline"
            changes.append({"kind": _leaf(kind, sentence), "item": _leaf(key, sentence)} | fields)
            break
    # Every field is answered (strict structured output): the ones not read are empty.
    return {
        "changes": [empty | {k: v for k, v in c.items() if v["value"] is not None} for c in changes]
    }


# --- answers ------------------------------------------------------------------------------------


def _tool_call(messages: list[Json], tools: list[Json]) -> tuple[str, Json] | None:
    if any(m.get("role") == "tool" for m in messages):
        return None
    users = [m for m in messages if m.get("role") == "user"]
    last = _question(_text(users[-1].get("content"))) if users else ""
    functions = {t["function"]["name"]: t["function"] for t in tools if t.get("type") == "function"}
    if (m := re.search(r"/call\s+(\S+)\s*(\{.*\})?", last, re.S)) and m.group(1) in functions:
        return m.group(1), json.loads(m.group(2) or "{}")
    if "search_tools" in functions:
        params = functions["search_tools"].get("parameters", {})
        filler = Filler(params, last)
        args = {
            k: (last[:80] if filler.resolve(v).get("type") == "string" else filler.fill(v, k))
            for k, v in params.get("properties", {}).items()
        }
        return "search_tools", args
    return None


def _answer(messages: list[Json], tools: list[Json]) -> str:
    users = [_text(m.get("content")) for m in messages if m.get("role") == "user"]
    last = _question(users[-1]) if users else ""
    zh = _chinese(last)
    if not tools and len(messages) <= 3 and len(last) < 2000:
        words = re.sub(r"\s+", " ", last).strip()[:24]
        return f"关于“{words}”" if zh else f"About {words}"
    used = [m for m in messages if m.get("role") == "tool"]
    if zh:
        lines = [
            "这是假模型的回答，用来检查界面和流程。",
            "",
            f"- 你问的是：{last[:60]}",
            f"- 这次对话调用了 {len(used)} 个工具",
            "",
            "| 项目 | 状态 |",
            "|---|---|",
            "| 期中 | 还有 6 天 |",
            "| Lab 3 | 已提交 |",
        ]
    else:
        lines = [
            "This answer comes from the fake model, for checking the UI and the flow.",
            "",
            f"- You asked: {last[:60]}",
            f"- Tools called in this conversation: {len(used)}",
            "",
            "| Item | Status |",
            "|---|---|",
            "| Midterm | in 6 days |",
            "| Lab 3 | submitted |",
        ]
    return "\n".join(lines)


def reply(body: Json) -> tuple[Json, str]:
    """The assistant message and the finish reason."""
    messages: list[Json] = body.get("messages", [])
    tools: list[Json] = body.get("tools") or []
    fmt = body.get("response_format") or {}
    if fmt.get("type") == "json_schema":
        schema = fmt["json_schema"].get("schema", {})
        text = "\n".join(_text(m.get("content")) for m in messages if m.get("role") == "user")
        if _is_announcement_schema(schema):
            system = "\n".join(
                _text(m.get("content")) for m in messages if m.get("role") == "system"
            )
            content = _announcement_changes(system, text, _change_fields(schema))
            return {"role": "assistant", "content": json.dumps(content)}, "stop"
        return {
            "role": "assistant",
            "content": json.dumps(Filler(schema, text).fill(schema)),
        }, "stop"
    if fmt.get("type") == "json_object":
        return {"role": "assistant", "content": "{}"}, "stop"
    if _has_image(messages):
        return {"role": "assistant", "content": OCR_TEXT}, "stop"
    if tools and (call := _tool_call(messages, tools)):
        name, args = call
        calls = [
            {
                "id": f"call_{int(time.time() * 1000)}",
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(args)},
            }
        ]
        return {"role": "assistant", "content": None, "tool_calls": calls}, "tool_calls"
    return {"role": "assistant", "content": _answer(messages, tools)}, "stop"


def render_prompt(body: Json) -> str:
    """The request as the provider sees it, in request order: tools, then the messages (system
    included). Deterministic, so two requests share a prefix exactly when the provider would."""
    parts = [json.dumps(body.get("tools") or [], sort_keys=True, separators=(",", ":"))]
    for m in body.get("messages", []):
        parts.append(json.dumps({**m, "content": _text(m.get("content"))}, ensure_ascii=False))
    return "\n".join(parts)


def tokens_of(text: str) -> int:
    """The fake's token estimate: four characters a token."""
    return len(text) // 4


CACHE_BLOCK = 128  # tokens: a hit covers whole blocks
CACHE_MIN = 1024  # tokens: shorter prefixes are not cached
CACHE_KEEP = {"in_memory": 300.0, "24h": 24 * 3600.0}  # seconds an entry lives after its last use
CACHE_ENTRIES = 64  # per key


class PrefixCache:
    """A provider prefix cache the way OpenAI's automatic caching behaves: per cache key, the
    prompts seen recently; a request's cached tokens are its longest common prefix with a live
    entry, in whole blocks, and nothing below the minimum. An entry lives for the retention
    window after its last use (a hit renews it). `advance` moves this clock for tests and
    `python -m devtools fake clock`."""

    def __init__(self) -> None:
        self.offset = 0.0
        self.entries: dict[str, list[tuple[str, float, float]]] = {}  # text, last used, keep
        self.keep = CACHE_KEEP["in_memory"]  # default retention, set by `reset`

    def now(self) -> float:
        return time.time() + self.offset

    def advance(self, seconds: float) -> None:
        self.offset += seconds

    def reset(self, keep: float | None = None) -> None:
        """Empty, with the clock back at zero; `keep` changes the default retention (seconds),
        to stand in for another provider's tier, e.g. Anthropic's 1 hour."""
        self.offset = 0.0
        self.entries.clear()
        self.keep = CACHE_KEEP["in_memory"] if keep is None else keep

    def lookup(self, key: str, prompt: str, retention: str | None) -> int:
        """The cached tokens for this request; records the prompt for later ones."""
        now = self.now()
        live = [e for e in self.entries.get(key, []) if now - e[1] <= e[2]]
        best, best_at = 0, -1
        for i, (text, _, _) in enumerate(live):
            common = _common_chars(text, prompt) // 4
            if common > best:
                best, best_at = common, i
        cached = best // CACHE_BLOCK * CACHE_BLOCK
        if cached < CACHE_MIN:
            cached = 0
        elif best_at >= 0:
            text, _, keep = live[best_at]
            live[best_at] = (text, now, keep)
        keep = CACHE_KEEP["24h"] if retention == "24h" else self.keep
        live.append((prompt, now, keep))
        self.entries[key] = live[-CACHE_ENTRIES:]
        return cached


def _common_chars(a: str, b: str) -> int:
    n = 0
    for x, y in zip(a, b, strict=False):
        if x != y:
            break
        n += 1
    return n


def _usage(body: Json, message: Json, cached: int = 0) -> Json:
    prompt = tokens_of(render_prompt(body)) + 1
    completion = len(json.dumps(message)) // 4 + 1
    return {
        "prompt_tokens": prompt,
        "completion_tokens": completion,
        "total_tokens": prompt + completion,
        "prompt_tokens_details": {"cached_tokens": min(cached, prompt)},
    }


def _chunks(body: Json, message: Json, finish: str, cached: int) -> Iterator[bytes]:
    base = {
        "id": "chatcmpl-fake",
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": body.get("model", MODELS[0]),
    }

    def event(delta: Json, reason: str | None = None, **extra: Any) -> bytes:
        data = base | {"choices": [{"index": 0, "delta": delta, "finish_reason": reason}]} | extra
        return f"data: {json.dumps(data)}\n\n".encode()

    if message.get("tool_calls"):
        yield event(
            {
                "role": "assistant",
                "tool_calls": [c | {"index": i} for i, c in enumerate(message["tool_calls"])],
            }
        )
    else:
        text = message["content"]
        yield event({"role": "assistant", "content": ""})
        for i in range(0, len(text), 24):
            yield event({"content": text[i : i + 24]})
    yield event({}, finish, usage=_usage(body, message, cached))
    yield b"data: [DONE]\n\n"


def embedding(text: str, dimensions: int) -> list[float]:
    vector = [0.0] * dimensions
    for word in re.findall(r"\w+", text.lower()):
        h = int.from_bytes(hashlib.blake2b(word.encode(), digest_size=8).digest())
        vector[h % dimensions] += 1.0 if (h >> 32) & 1 else -1.0
    norm = math.sqrt(sum(v * v for v in vector)) or 1.0
    return [v / norm for v in vector]


# --- the app ------------------------------------------------------------------------------------


async def models(request: Request) -> Response:
    return JSONResponse(
        {
            "object": "list",
            "data": [
                {"id": m, "object": "model", "created": 0, "owned_by": "fake"} for m in MODELS
            ],
        }
    )


async def chat(request: Request) -> Response:
    body = await request.json()
    message, finish = reply(body)
    cache: PrefixCache = request.app.state.cache
    cached = cache.lookup(
        str(body.get("prompt_cache_key") or ""),
        render_prompt(body),
        body.get("prompt_cache_retention"),
    )
    if body.get("stream"):
        return StreamingResponse(
            _chunks(body, message, finish, cached), media_type="text/event-stream"
        )
    return JSONResponse(
        {
            "id": "chatcmpl-fake",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": body.get("model", MODELS[0]),
            "choices": [{"index": 0, "message": message, "finish_reason": finish}],
            "usage": _usage(body, message, cached),
        }
    )


async def embeddings(request: Request) -> Response:
    body = await request.json()
    inputs = body.get("input")
    texts = [inputs] if isinstance(inputs, str) else list(inputs or [])
    dims = int(body.get("dimensions") or DIMENSIONS)
    return JSONResponse(
        {
            "object": "list",
            "model": body.get("model", MODELS[1]),
            "data": [
                {"object": "embedding", "index": i, "embedding": embedding(str(t), dims)}
                for i, t in enumerate(texts)
            ],
            "usage": {
                "prompt_tokens": sum(len(str(t)) // 4 + 1 for t in texts),
                "total_tokens": sum(len(str(t)) // 4 + 1 for t in texts),
            },
        }
    )


async def clock(request: Request) -> Response:
    cache: PrefixCache = request.app.state.cache
    if request.method == "POST":
        cache.advance(float((await request.json()).get("advance", 0)))
    return JSONResponse({"offset_seconds": cache.offset, "cache_keys": len(cache.entries)})


async def reset(request: Request) -> Response:
    body = await request.json() if await request.body() else {}
    keep = body.get("keep_seconds")
    request.app.state.cache.reset(None if keep is None else float(keep))
    return JSONResponse({"offset_seconds": 0, "keep_seconds": request.app.state.cache.keep})


def create_app(control: Control | None = None) -> ControlMiddleware:
    routes = [
        Route("/_fake/clock", clock, methods=["GET", "POST"]),
        Route("/_fake/reset", reset, methods=["POST"]),
        Route("/v1/models", models),
        Route("/v1/chat/completions", chat, methods=["POST"]),
        Route("/v1/embeddings", embeddings, methods=["POST"]),
    ]
    app = Starlette(routes=routes)
    app.state.cache = PrefixCache()
    return ControlMiddleware(app, control or Control(), error_body, canvas=False)
