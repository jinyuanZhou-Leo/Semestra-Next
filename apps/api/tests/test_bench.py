"""The benchmark (`devtools/bench`) is run by hand, so a request the API stopped accepting would
only be found much later, as a case nobody measured."""

import re
from pathlib import Path

from fastapi import FastAPI

from devtools.bench import cases


def test_the_benchmark_asks_for_no_more_than_a_list_gives(app: FastAPI) -> None:
    paths = app.openapi()["paths"]
    source = Path(cases.__file__).read_text(encoding="utf-8")
    asked = re.findall(r"\"(?:GET )?(/[^\"?]+)\?[^\"]*\blimit=(\d+)", source)
    assert asked
    too_many: list[str] = []
    for url, limit in asked:
        # A placeholder, as `{course}` or `{ids['course']}`, stands for one segment.
        segments = [None if "{" in part else part for part in url.split("/")]
        operation = next(
            item["get"]
            for path, item in paths.items()
            if "get" in item
            and [None if "{" in part else part for part in path.split("/")] == segments
        )
        schema = next(p["schema"] for p in operation["parameters"] if p["name"] == "limit")
        most = [s["maximum"] for s in [schema, *schema.get("anyOf", [])] if "maximum" in s]
        if most and int(limit) > most[0]:
            too_many.append(f"{url}: {limit} > {most[0]}")
    assert too_many == []
