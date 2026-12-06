"""Backend benchmark: server time and SQL statements per request, page, write and background round.

    pnpm bench:api [--scenario large] [--compare OLD.json]   (from the repository root)
    uv run python -m devtools bench ...                      (from apps/api)

Seeds the `pnpm dev:demo` account into a temporary data directory (`world.py`), then calls the app
in this process as ASGI, so a timing is the server's work only. Each request is run `--warmup`
times, then `--runs` times; the tables show p50 and p95 and the SQL statements a call runs (event
subscribers that run after the response are shown apart, as "after"). Results go to
`apps/api/data/bench/` (not committed) as JSON; `--compare` prints before → after with the speed-up.
Not part of CI or of pytest. The cases are in `cases.py`.

    pnpm bench:api --only cache   Sem's prompt-cache hit rate on scripted conversations (`cache.py`)
"""

import asyncio
import os
import platform
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

API_DIR = Path(__file__).resolve().parents[2]
OUT_DIR = API_DIR / "data" / "bench"
GROUPS = ("pages", "writes", "background")


def _git(*args: str) -> str:
    try:
        out = subprocess.run(  # noqa: S603
            ["git", *args],  # noqa: S607
            cwd=API_DIR,
            capture_output=True,
            text=True,
            check=True,
        )
    except OSError, subprocess.CalledProcessError:
        return "?"
    return out.stdout.strip()


def _machine() -> str:
    cpu = platform.processor() or platform.machine()
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                cpu = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    if platform.system() == "Darwin":
        cpu = _sysctl_cpu() or cpu
    return f"{platform.system()} {platform.machine()}, {cpu}, {os.cpu_count()} CPUs"


def _sysctl_cpu() -> str:
    try:
        return subprocess.run(
            ["sysctl", "-n", "machdep.cpu.brand_string"],  # noqa: S607
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
    except OSError, subprocess.CalledProcessError:
        return ""


async def _idle(c: Any, world: Any, seconds: float) -> dict[str, float]:
    print(f"Idle job worker for {seconds:.0f} s…", flush=True)
    return await c.idle_cpu(world, seconds)


async def _run(args: Any) -> dict[str, Any]:
    from devtools.bench import cases as c
    from devtools.bench.harness import Driver, repeat
    from devtools.bench.report import page_totals
    from devtools.bench.world import build

    groups = set(args.only.split(",")) if args.only else set(GROUPS)
    if groups == {"cache"}:
        from devtools.bench.cache import measure

        return await measure(args)
    async with build(args.scenario, args.keep) as world:
        d = Driver(world.app, world.origin, world.cookies)
        runs, warmup = args.runs, args.warmup
        planned: list[tuple[str, c.Case]] = []
        if "pages" in groups:
            planned += [("page", case) for case in c.page_cases(d, world, runs, warmup)]
        if "background" in groups:
            planned += [("background", case) for case in c.background_cases(d, world, runs, warmup)]
        if "writes" in groups:
            planned += [("write", case) for case in c.write_cases(d, world, runs, warmup)]
        results: dict[str, Any] = {}
        idle = None
        started = time.monotonic()
        for n, (group, case) in enumerate(planned, 1):
            if group == "write" and idle is None and "background" in groups and args.idle > 0:
                # Before the writes, which leave files to process.
                idle = await _idle(c, world, args.idle)
            print(f"[{n}/{len(planned)}] {case.label}", flush=True)
            stats, error = await repeat(case.once, runs=case.runs, warmup=case.warmup)
            if stats is None:
                print(f"  error: {error}", flush=True)
                results[case.label] = {"group": group, "error": error}
            else:
                results[case.label] = {"group": group, **stats.as_json()}
        if idle is None and "background" in groups and args.idle > 0:
            idle = await _idle(c, world, args.idle)
        pages = {name: [g.label for g in reqs] for name, reqs in c.PAGES.items()}
        return {
            "meta": {
                "commit": _git("rev-parse", "--short", "HEAD"),
                "branch": _git("rev-parse", "--abbrev-ref", "HEAD"),
                "dirty": bool(_git("status", "--porcelain", "--untracked-files=no")),
                "date": datetime.now(UTC).isoformat(timespec="seconds"),
                "scenario": args.scenario,
                "machine": _machine(),
                "python": platform.python_version(),
                "runs": runs,
                "warmup": warmup,
                "seed_seconds": round(world.seconds, 1),
                "bench_seconds": round(time.monotonic() - started, 1),
                "notes": world.notes,
            },
            "pages": page_totals(pages, results) if "pages" in groups else {},
            "cases": results,
            "idle": idle,
        }


def run(args: Any) -> None:
    import json

    from devtools.bench.report import compare, print_result, save

    old = json.loads(Path(args.compare).read_text()) if args.compare else None
    result = asyncio.run(_run(args))
    if "cases" not in result:  # the cache run has its own report
        return
    print_result(result)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    out = Path(args.out) if args.out else OUT_DIR / f"{stamp}-{args.scenario}.json"
    save(result, out)
    print(f"\nSaved {out}")
    if old is not None:
        compare(old, result)
