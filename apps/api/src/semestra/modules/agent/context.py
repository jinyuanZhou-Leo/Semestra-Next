"""The system prompt (M12 §3.4), ordered for prompt-cache reuse: most stable first.

1. `STATIC_PROMPT` (`prompts/system.md` with the shared `prompts/rules.md`): fixed instructions,
   no variables at all.
2. Tool definitions (core tools and `search_tools`/`load_capability`/`read_tool_result` in a fixed
   order; tools found later are only appended, see `tools.toolset` and `loop._tool_order`).
3. `work_context`: the user's name, where the assistant works (Program or term), the time zone,
   the current term (with its dates and breaks), the reply language. Stable until the user renames
   themselves, edits the term, switches the scope or a new term starts.
4. The history. Each user message carries a `[Sent …]` note made from its own stored time: the
   day, the time and the teaching week, so earlier messages never change (nothing is persisted;
   see `history.user_request`). A run on a later day than the latest message (a card approved the
   next morning) ends the request with a `[Now …]` note, also not stored.

Neither the date nor the time of day appears in 1-3: a "today" there would invalidate the whole
cached conversation at midnight, and a minute-precise "now" every minute. The latest message's
note says when "now" is.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, tzinfo
from pathlib import Path
from string import Template
from zoneinfo import ZoneInfo

from semestra.core.context import ScopeRef, SyncCtx
from semestra.core.errors import AppError
from semestra.modules.academics import rules
from semestra.modules.academics import service as academics
from semestra.modules.academics.models import AcademicsProgram, AcademicsTerm
from semestra.modules.ai import UNTRUSTED_NOTICE

_PROMPTS = Path(__file__).parent / "prompts"


class _Prompt(Template):
    """A prompt file with `$name` placeholders, where every other `$` is text as written: math
    such as `$$…$$` reaches the model unchanged (`Template` would read `$$` as an escaped `$`)."""

    # `Template` compiles the string itself (case-insensitive, verbose); `escaped` never matches.
    pattern = (  # pyright: ignore[reportAssignmentType]
        r"""
    \$(?:
      (?P<escaped>(?!))                 |
      (?P<named>[_a-z][_a-z0-9]*)       |
      {(?P<braced>[_a-z][_a-z0-9]*)}    |
      (?P<invalid>)
    )
    """
    )


def prompt(name: str) -> str:
    return (_PROMPTS / f"{name}.md").read_text(encoding="utf-8").strip()


def instructions(name: str, untrusted: str = "") -> str:
    """A surface's fixed instructions (`prompts/<name>.md`) with the rules every surface shares
    (`prompts/rules.md`): Sem's system prompt, and what MCP clients get at initialization.
    `untrusted`: how this surface marks untrusted text, when it does. A surface's own rules
    (`prompts/<name>-rules.md`, when there is one) go where `$surface` stands."""
    rules = _Prompt(prompt("rules")).substitute(untrusted=f" {untrusted}" if untrusted else "")
    own = _PROMPTS / f"{name}-rules.md"
    surface = prompt(f"{name}-rules") if own.exists() else ""
    return (
        _Prompt(prompt(name)).safe_substitute(rules=rules, surface=surface, about=prompt("about"))
        + "\n"
    )


STATIC_PROMPT = instructions("system", UNTRUSTED_NOTICE)
_LANGUAGES = {"en": "English", "zh-CN": "Simplified Chinese"}


def _quoted(name: str) -> str:
    """A user-set name as one quoted line: whitespace collapsed, capped, quotes escaped, so it
    cannot start a new section of the prompt."""
    return json.dumps(" ".join(name.split())[:120], ensure_ascii=False)


@dataclass(frozen=True)
class _TermWeeks:
    start: date
    end: date
    weeks: tuple[rules.Week, ...]


@dataclass(frozen=True)
class WorkContext:
    text: str
    timezone: tzinfo
    # The Program's terms and their weeks, for the notes on user messages.
    terms: tuple[_TermWeeks, ...] = ()

    def sent_note(self, at: datetime) -> str:
        """The note on a user message: when it was written, in the Program's time zone, and the
        teaching week of that day (or the break it fell in). Made from the message's own time,
        so it reads the same in every later request."""
        local = at.astimezone(self.timezone)
        when = _week_note(self.terms, local.date())
        return f"[Sent {local.strftime('%a %Y-%m-%d %H:%M')}{f', {when}' if when else ''}]"

    def now_note(self, last_sent: datetime | None, now: datetime) -> str | None:
        """The note at the end of a request when the run is on another day than the latest user
        message (a card approved the next day, an old answer regenerated): what "today" is, so
        relative dates are not read from that message's day. None on the same day, where the
        message's own note already says it."""
        today = now.astimezone(self.timezone)
        if last_sent is not None and last_sent.astimezone(self.timezone).date() == today.date():
            return None
        when = _week_note(self.terms, today.date())
        return f"[Now {today.strftime('%a %Y-%m-%d %H:%M')}{f', {when}' if when else ''}]"


def _week_note(terms: Sequence[_TermWeeks], day: date) -> str | None:
    term = next((t for t in terms if t.start <= day <= t.end), None)
    week = rules.term_week_of(term.weeks, day) if term is not None else None
    if isinstance(week, rules.BreakSpan):
        return f"during {_quoted(week.name)}"
    return f"teaching week {week}" if week is not None else None


def _terms(ctx: SyncCtx, program: AcademicsProgram | None) -> tuple[_TermWeeks, ...]:
    if program is None:
        return ()
    terms = sorted(academics.program_terms(ctx, program.id), key=rules.term_sort_key)
    start = academics.week_start(ctx)
    return tuple(
        _TermWeeks(t.start_date, t.end_date, tuple(academics.term_weeks(t, start))) for t in terms
    )


def _program(ctx: SyncCtx, scope: ScopeRef | None) -> AcademicsProgram | None:
    if scope is not None:
        try:
            return academics.get_program_row(ctx, scope.program_id)
        except AppError:
            return None
    return academics.only_program_row(ctx)


def _scope_line(
    ctx: SyncCtx,
    program: AcademicsProgram | None,
    scope: ScopeRef | None,
    current: AcademicsTerm | None,
) -> str:
    if program is None:
        return "no particular Program (ask or list programs when it matters)."
    parts = [f"Program {_quoted(program.name)} (program_id {program.id})"]
    if scope is not None and scope.term_id:
        try:
            term = academics.get_term_row(ctx, scope.term_id)
            # The current term's dates and breaks are on its own line below.
            about = "the current term" if current and term.id == current.id else _dates(term)
            parts.append(f"term {_quoted(term.name)} (term_id {term.id}, {about})")
        except AppError:
            pass
    elif current is not None:
        # Conversations started on a Program-level page work in its current term, whichever
        # term that is when the step starts.
        parts.append("its current term (below)")
    if scope is None:
        parts.append("(their only Program)")
    return ", ".join(parts) + "."


def _scope_why(program: AcademicsProgram | None, scope: ScopeRef | None) -> list[str]:
    """Why the conversation works where it does, so that Sem can say so when asked (owner
    2026-12-10: a conversation is about the term of the page it was opened from)."""
    if program is None or scope is None:
        return []
    if scope.term_id:
        return [
            "- Why there: the conversation was opened from that term's pages (a term's or one of "
            "its courses'), so it is about that term, past or future ones too. To work in another "
            "term, the user opens Sem from that term's pages; you can still read other terms when "
            "asked."
        ]
    return [
        "- Why there: the conversation was opened from a Program page, so it follows the current "
        "term. Opened from a term's or course's pages, a conversation is about that term instead."
    ]


def _current_term(ctx: SyncCtx, program: AcademicsProgram | None) -> AcademicsTerm | None:
    if program is None:
        return None
    today = academics.program_today(ctx, program)
    return rules.current_term(academics.program_terms(ctx, program.id), today)


def _term_line(program: AcademicsProgram | None, term: AcademicsTerm | None) -> str:
    """The current term; which teaching week it is is on each message's note."""
    if program is None:
        return "Current term: unknown."
    if term is None:
        return "The Program has no terms yet."
    return f"Current term: {_quoted(term.name)} (term_id {term.id}, {_dates(term)})."


def _dates(term: AcademicsTerm) -> str:
    """The term's dates and its breaks (holidays, reading weeks): a few dates that change what
    any plan or date in the term means, so they are given rather than left to be looked up."""
    days = [
        f"{_quoted(b.name)} {b.start_date}"
        + (f" to {b.end_date}" if b.end_date != b.start_date else "")
        for b in academics.term_breaks(term)
    ]
    breaks = f"breaks: {', '.join(days)}" if days else "no breaks"
    return f"{term.start_date} to {term.end_date}; {breaks}"


def work_context(ctx: SyncCtx, scope: ScopeRef | None) -> WorkContext:
    """Part 3 of the prompt: changes only with the name, the scope, the term or the interface
    language."""
    program = _program(ctx, scope)
    tz = ZoneInfo(program.timezone) if program is not None else ZoneInfo("UTC")
    name = ctx.user.display_name.strip() if ctx.user is not None else ""
    current = _current_term(ctx, program)
    text = "\n".join(
        [
            "# Context (read when this step started)",
            *([f"- The user's name: {_quoted(name)}."] if name else []),
            f"- You work in: {_scope_line(ctx, program, scope, current)}",
            *_scope_why(program, scope),
            f"- Time zone: {tz}. Today's date and teaching week are on the latest note.",
            f"- {_term_line(program, current)}",
            f"- Answer in the user's interface language: {_LANGUAGES.get(ctx.locale, 'English')}.",
        ]
    )
    return WorkContext(text, tz, _terms(ctx, program))
