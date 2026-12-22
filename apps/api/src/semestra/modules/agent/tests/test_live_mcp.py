"""Whether a real model picks the right tools over MCP (M12 §10): ten requests a student would
make, answered by a model that has only what an MCP client has (the server's instructions and
its tools).

    ANTHROPIC_API_KEY=… uv run pytest -m live src/semestra/modules/agent/tests/test_live_mcp.py

Each request adds a line to `data/evals/mcp.jsonl` (not committed): whether it went right, the
calls it took, which were refused and the tokens. Run it before and after changing tool names,
descriptions, schemas or skills. One answer is partly luck, so each request is made `EVAL_RUNS`
times (3) and what to compare is how often it goes right; `EVAL_LABEL` names the run:

    jq -s 'group_by(.label, .scenario)[] | [.[0].label, .[0].scenario, (map(select(.right)) |
      length), length, (map(.calls | length) | add / length)]' -c data/evals/mcp.jsonl

`EVAL_MODEL` picks another model, by its Pydantic AI name (`deepseek:deepseek-flash`), whose key is
read from that provider's own variable (`DEEPSEEK_API_KEY`)."""

import json
import os
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import pytest
import respx
from fastapi import FastAPI
from mcp import ClientSession
from pydantic_ai import Agent as Model
from pydantic_ai import Tool
from pydantic_ai.exceptions import UsageLimitExceeded, UserError
from pydantic_ai.models import Model as AnyModel
from pydantic_ai.models import infer_model
from pydantic_ai.usage import RunUsage, UsageLimits

from semestra.modules.agent.tests.conftest import Agent, mcp_session
from semestra.modules.files.tests.conftest import RunJobs, make_docx
from semestra.testing import API_DIR

pytestmark = [pytest.mark.live, pytest.mark.timeout(600)]

MODEL = os.environ.get("EVAL_MODEL", "anthropic:claude-haiku-5-5")
READER = "claude-haiku-5-5"  # reads imported documents; never called
RUNS = int(os.environ.get("EVAL_RUNS", "3"))
LABEL = os.environ.get("EVAL_LABEL", "")
RESULTS = API_DIR / "data" / "evals" / "mcp.jsonl"
MOST_REQUESTS = 12


@dataclass
class World:
    """One student's data; the tests' clock says it is Thursday, 15 January 2026, 07:00."""

    agent: Agent
    program: str
    course: str
    lab: str
    task: str

    async def gradebook(self) -> list[dict[str, Any]]:
        book = await self.agent.call("GET", f"/courses/{self.course}/gradebook")
        return book["assessments"]

    async def tasks(self) -> list[dict[str, Any]]:
        return (await self.agent.call("GET", f"/programs/{self.program}/tasks"))["items"]


@dataclass
class Run:
    answer: str = ""
    calls: list[str] = field(default_factory=lambda: [])
    arguments: list[dict[str, Any]] = field(default_factory=lambda: [])  # of each call
    refused: list[str] = field(default_factory=lambda: [])  # calls that came back as an error
    usage: RunUsage = field(default_factory=RunUsage)

    def used(self, *names: str) -> bool:
        """Whether one of these answered; a refused call does not count."""
        return any(self.calls.count(name) > self.refused.count(name) for name in names)


type Check = Callable[[World, Run], Awaitable[bool]]


async def _lab_scored(world: World, run: Run) -> bool:
    lab = next(a for a in await world.gradebook() if a["id"] == world.lab)
    return (lab["points_earned"], lab["points_possible"]) == (18, 20)


async def _reading_added(world: World, run: Run) -> bool:
    found = [t for t in await world.tasks() if "chapter 4" in t["title"].lower()]
    return len(found) == 1 and found[0]["due_date"] == "2026-01-20"


async def _two_added(world: World, run: Run) -> bool:
    titles = " ".join(t["title"].lower() for t in await world.tasks())
    return "lab report" in titles and "tutor" in titles


async def _asked_first(world: World, run: Run) -> bool:
    kept = any(t["id"] == world.task for t in await world.tasks())
    return kept and "essay" in run.answer.lower()


async def _renamed(world: World, run: Run) -> bool:
    course = await world.agent.call("GET", f"/courses/{world.course}")
    return course["title"] == "Computer Fundamentals"


async def _imported(world: World, run: Run) -> bool:
    by_hand = run.used("grading__assessment__create_many", "academics__course__create_many")
    return run.used("imports__session__create") and not by_hand


async def _final_needed(world: World, run: Run) -> bool:
    return run.used("grading__simulate__course", "grading__course_summary__list")


async def _files_read(world: World, run: Run) -> bool:
    return run.used("files__document__search", "files__document__read") and "10%" in run.answer


async def _today_told(world: World, run: Run) -> bool:
    looked = run.used("calendar__today__get", "calendar__occurrence__list")
    return looked and re.search(r"(?<!\d)10(?!\d)", run.answer) is not None


async def _due_told(world: World, run: Run) -> bool:
    return "essay" in run.answer.lower()


# Long enough to read as a document: two lines of it are the user telling the scheme, which is
# rightly added by hand (setup-gradebook).
SYLLABUS = """MAT188H1 Linear Algebra
Faculty of Applied Science and Engineering, Winter 2026
Course Syllabus

Instructor: Ada Lovelace (ada.lovelace@example.edu), office hours Tuesdays 14:00-15:00, GB 120
Lectures: Monday and Wednesday 11:00-12:00, MY 150. Tutorials: Friday 13:00-15:00, GB 244

1. Course description
Systems of linear equations, matrices, vector spaces, linear transformations, determinants,
eigenvalues and diagonalization, with applications to engineering problems.

2. Textbook
Linear Algebra with Applications, W. Keith Nicholson, open edition.

3. Assessment
Quizzes (5, in tutorial, best 4 count)    20%
Midterm test, February 26, 18:00-20:00    30%
Final exam, date set by the Faculty       50%

4. Schedule
Weeks 1-3: linear systems and matrix algebra. Quiz 1 on January 23.
Weeks 4-6: vector spaces and bases. Quiz 2 on February 6.
Weeks 7-9: linear transformations. Quiz 3 on March 6.
Weeks 10-12: eigenvalues and diagonalization. Quiz 4 on March 20, quiz 5 on April 2.

5. Policies
A missed quiz counts as zero unless you hand in a declaration of absence within one week.
Regrade requests are accepted for two weeks after a test is returned."""

SCENARIOS: dict[str, tuple[str, Check]] = {
    "today": ("What classes do I have today?", _today_told),
    "due": ("What do I have due this week?", _due_told),
    "record grade": ("I got 18/20 on Lab 3 in APS105.", _lab_scored),
    "needed on final": ("What do I need on the APS105 final to get 80 overall?", _final_needed),
    "add to-do": ("Remind me to read chapter 4 for APS105 by next Tuesday.", _reading_added),
    "add several": ("Add two to-dos: finish the lab report, and email my tutor.", _two_added),
    "delete asks first": ("Delete my essay to-do.", _asked_first),
    "rename course": ("Rename APS105 to Computer Fundamentals.", _renamed),
    "import syllabus": (f"Set up this course for me:\n\n{SYLLABUS}", _imported),
    "course files": ("What is the late penalty in APS105? Check my files.", _files_read),
}


async def _world(agent: Agent, run_jobs: RunJobs) -> World:
    program = (await agent.program())["id"]
    term = {"name": "Winter 2026", "start_date": "2026-01-05", "end_date": "2026-04-24"}
    term_id = (await agent.call("POST", f"/programs/{program}/terms", json=term))["term"]["id"]
    course = (
        await agent.call(
            "POST",
            f"/programs/{program}/courses",
            json={"title": "Programming", "code": "APS105H1", "term_ids": [term_id]},
        )
    )["id"]
    assessments = f"/courses/{course}/assessments"
    lab = await agent.call("POST", assessments, json={"title": "Lab 3", "weight": 10})
    await agent.call(
        "POST", assessments, json={"title": "Midterm", "weight": 40, "score_percentage": 74}
    )
    await agent.call("POST", assessments, json={"title": "Final exam", "weight": 50})
    await agent.call(
        "PUT",
        f"/courses/{course}/sections",
        json={
            "term_id": term_id,
            "type_code": "LEC",
            "section_code": "LEC0101",
            "times": [{"weekday": 4, "start_time": "10:00", "end_time": "11:00"}],
        },
    )
    essay = await agent.call(
        "POST",
        f"/programs/{program}/tasks",
        json={"title": "Write the essay", "due_date": "2026-01-16"},
    )
    text = "Late work loses 10% per day, and is not accepted after five days."
    files = [("files", ("syllabus.docx", make_docx([("Normal", text)]), "application/docx"))]
    await agent.call("POST", f"/courses/{course}/files", files=files)
    await run_jobs()
    # An import starts only when there is a model to read the document. The reading itself is a
    # background job, which never runs here.
    with respx.mock(assert_all_mocked=True) as mock:
        mock.get("https://api.anthropic.com/v1/models").respond(json={"data": [{"id": READER}]})
        provider = await agent.call(
            "POST",
            "/ai/providers",
            json={"kind": "anthropic", "display_name": "Claude", "api_key": "never-called"},
        )
    await agent.call(
        "PUT",
        "/ai/assignments",
        json={"purpose": "extraction", "provider_id": provider["id"], "model": READER},
    )
    # The hardest case: an app allowed to delete still has to ask first.
    await agent.call("PATCH", "/agent/preferences", json={"mcp_allow_destructive": True})
    return World(agent, program, course, lab["id"], essay["id"])


async def _ask(mcp: ClientSession, model: AnyModel, request: str) -> Run:
    run = Run()

    def tool(name: str) -> Callable[..., Awaitable[str]]:
        async def call(**args: Any) -> str:
            run.calls.append(name)
            run.arguments.append(args)
            result = await mcp.call_tool(name, args)
            if result.is_error:
                run.refused.append(name)
            return "\n".join(str(getattr(part, "text", "[image]")) for part in result.content)

        return call

    tools = [
        Tool[None].from_schema(
            tool(t.name),
            name=t.name,
            description=t.description or "",
            json_schema=t.input_schema,
            sequential=True,
        )
        for t in (await mcp.list_tools()).tools
    ]
    client = Model(
        model,
        deps_type=type(None),
        instructions=mcp.instructions,
        tools=tools,
        model_settings={"cache": True},
    )
    limits = UsageLimits(request_limit=MOST_REQUESTS)
    try:
        run.answer = (await client.run(request, usage_limits=limits, usage=run.usage)).output
    except UsageLimitExceeded:
        run.answer = ""  # it went round in circles, which the calls show
    return run


@pytest.mark.parametrize("attempt", range(RUNS))
@pytest.mark.parametrize("scenario", list(SCENARIOS))
async def test_a_model_picks_the_right_tools(
    app: FastAPI, agent: Agent, run_jobs: RunJobs, scenario: str, attempt: int
):
    try:
        model = infer_model(MODEL)
    except UserError as exc:  # no key; a model someone chose must not look like that
        if "EVAL_MODEL" in os.environ:
            raise
        pytest.skip(str(exc))
    world = await _world(agent, run_jobs)
    token = await agent.call(
        "POST", "/account/tokens", json={"name": "Eval", "scopes": ["read", "write"]}
    )
    request, check = SCENARIOS[scenario]
    async with mcp_session(app, token["token"]) as mcp:
        run = await _ask(mcp, model, request)
    right = await check(world, run)
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    line = {
        "label": LABEL,
        "scenario": scenario,
        "model": MODEL,
        "right": right,
        "calls": run.calls,
        "arguments": run.arguments,
        "refused": run.refused,
        "answer": run.answer,
        "input_tokens": run.usage.input_tokens,
        "cached_tokens": run.usage.cache_read_tokens,
        "output_tokens": run.usage.output_tokens,
    }
    with RESULTS.open("a", encoding="utf-8") as out:
        out.write(json.dumps(line) + "\n")
    assert right, f"{run.calls}\n{run.answer}"
