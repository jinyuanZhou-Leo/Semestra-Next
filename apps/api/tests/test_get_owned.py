"""Ownership of a row is checked by `ctx.get_owned`, never by comparing `user_id` by hand,
so every module answers "not yours" the same way and a new one cannot forget it."""

import re
from pathlib import Path

import semestra.modules

HAND_WRITTEN_CHECK = re.compile(r"\.user_id\s*!=\s*ctx\.user_id")


def test_modules_use_get_owned_instead_of_comparing_user_id() -> None:
    root = Path(semestra.modules.__file__).parent
    found = [
        f"{path.relative_to(root)}:{number}: {line.strip()}"
        for path in sorted(root.rglob("*.py"))
        if "tests" not in path.relative_to(root).parts and not path.name.startswith("test_")
        for number, line in enumerate(path.read_text().splitlines(), 1)
        if HAND_WRITTEN_CHECK.search(line)
    ]
    assert not found, (
        "use ctx.get_owned(...) instead of a hand-written ownership check:\n" + "\n".join(found)
    )
