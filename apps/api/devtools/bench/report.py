"""The terminal tables, the JSON result and the comparison with an earlier result."""

import json
from pathlib import Path
from typing import Any

Result = dict[str, Any]


def _ms(v: float | None) -> str:
    if v is None:
        return "—"
    return f"{v:.1f}" if v < 1000 else f"{v / 1000:.2f}s"


def _row(cols: list[str], widths: list[int]) -> str:
    first, *rest = cols
    return (
        "  "
        + first.ljust(widths[0])
        + "".join(c.rjust(w) for c, w in zip(rest, widths[1:], strict=True))
    )


def _table(title: str, header: list[str], rows: list[list[str]]) -> None:
    widths = [max(len(r[0]) for r in [header, *rows]) + 2]
    widths += [max(len(r[i]) for r in [header, *rows]) + 2 for i in range(1, len(header))]
    print(f"\n{title}")
    print(_row(header, widths))
    for r in rows:
        print(_row(r, widths))


def print_result(result: Result) -> None:
    cases = result["cases"]
    header = ["", "p50 ms", "p95 ms", "SQL", "after ms", "after SQL"]

    def line(label: str, shown: str | None = None) -> list[str]:
        c = cases.get(label)
        if c is None:
            return [shown or label, "—", "—", "—", "—", "—"]
        if c.get("error"):
            return [shown or label, "error", "", "", "", ""]
        after = c["bg_stmts"] > 0 or c["bg_p50"] >= 0.5
        return [
            shown or label,
            _ms(c["p50"]),
            _ms(c["p95"]),
            str(c["stmts"]),
            _ms(c["bg_p50"]) if after else "",
            str(c["bg_stmts"]) if after else "",
        ]

    pages = result["pages"]
    shell_labels = pages["Shell (every page)"]["requests"] if pages else []
    shell = set(shell_labels)
    if pages:
        rows = [line(label) for label in shell_labels]
        _table("Shell requests (every signed-in page sends these)", header, rows)
    for name, page in pages.items():
        if name.startswith("Shell"):
            continue
        rows = [line(label) for label in page["requests"] if label not in shell]
        rows.append(["+ shell", _ms(page["shell_p50"]), "", str(page["shell_stmts"]), "", ""])
        _table(f"{name} ({page['count']} requests)", header, rows)
    if pages:
        _table(
            "Pages: sum over the requests of a cold open (server time, one after another)",
            ["", "requests", "p50 sum ms", "p95 sum ms", "SQL"],
            [
                [name, str(p["count"]), _ms(p["p50"]), _ms(p["p95"]), str(p["stmts"])]
                for name, p in result["pages"].items()
            ],
        )
    for group, title in (("write", "Writes"), ("background", "Background")):
        rows = [line(label) for label, c in cases.items() if c["group"] == group]
        if rows:
            _table(title, header, rows)
    if idle := result.get("idle"):
        print(f"\nIdle job worker: {idle['cpu_percent']:.2f}% of a core over {idle['seconds']} s")
    if errors := {k: c["error"] for k, c in cases.items() if c.get("error")}:
        print("\nErrors (not fixed here; see the JSON for the response):")
        for label, error in errors.items():
            print(f"  {label}: {error[:200]}")
    for note in result["meta"].get("notes", []):
        print(f"\nNote: {note}")


def page_totals(pages: dict[str, list[str]], cases: dict[str, Any]) -> dict[str, Any]:
    shell = pages["Shell (every page)"]
    out: dict[str, Any] = {}
    for name, labels in pages.items():
        ok = [cases[label] for label in labels if label in cases and not cases[label].get("error")]
        sh = [cases[label] for label in shell if label in cases and not cases[label].get("error")]
        out[name] = {
            "requests": labels,
            "count": len(labels),
            "measured": len(ok),
            "p50": round(sum(c["p50"] for c in ok), 3),
            "p95": round(sum(c["p95"] for c in ok), 3),
            "cpu_p50": round(sum(c["cpu_p50"] for c in ok), 3),
            "stmts": sum(c["stmts"] for c in ok),
            "shell_p50": round(sum(c["p50"] for c in sh), 3),
            "shell_stmts": sum(c["stmts"] for c in sh),
        }
    return out


def save(result: Result, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")


def _ratio(old: float, new: float) -> str:
    if not old or not new:
        return "—"
    return f"{old / new:.2f}x"


def compare(old: Result, new: Result) -> None:
    """Before → after for everything both results measured; N x is old time / new time."""
    om, nm = old["meta"], new["meta"]
    print(
        f"\nCompared with {om.get('commit', '?')} ({om.get('date', '?')}, {om.get('scenario')})"
        f" → {nm.get('commit', '?')} ({nm.get('scenario')})"
    )
    if om.get("scenario") != nm.get("scenario"):
        print("  Warning: different scenarios; the numbers are not comparable.")
    if om.get("machine") != nm.get("machine"):
        print("  Warning: measured on different machines.")
    header = ["", "p50 before", "p50 after", "faster", "SQL before", "SQL after"]
    rows = []
    for name, p in new["pages"].items():
        if (q := old["pages"].get(name)) is None:
            continue
        rows.append(
            [name, _ms(q["p50"]), _ms(p["p50"]), _ratio(q["p50"], p["p50"]), str(q["stmts"]),
             str(p["stmts"])]
        )  # fmt: skip
    _table("Pages (sum of p50)", header, rows)
    for group, title in (("page", "Requests"), ("write", "Writes"), ("background", "Background")):
        rows = []
        for label, c in new["cases"].items():
            o = old["cases"].get(label)
            if c["group"] != group or o is None or c.get("error") or o.get("error"):
                continue
            rows.append(
                [label, _ms(o["p50"]), _ms(c["p50"]), _ratio(o["p50"], c["p50"]), str(o["stmts"]),
                 str(c["stmts"])]
            )  # fmt: skip
        if rows:
            _table(title, header, rows)
    gone = sorted(set(old["cases"]) - set(new["cases"]))
    added = sorted(set(new["cases"]) - set(old["cases"]))
    if gone:
        print("\nOnly in the earlier result: " + "; ".join(gone))
    if added:
        print("\nOnly in this result: " + "; ".join(added))
    if (oi := old.get("idle")) and (ni := new.get("idle")):
        print(f"\nIdle job worker: {oi['cpu_percent']:.2f}% → {ni['cpu_percent']:.2f}% of a core")
