"""The way across from synchronous to still-asynchronous code (`core/bridge.py`,
`events.savepoint_async`, a raw `AsyncSession.run_sync`) exists only while modules move to
the sync engine (M00 §3.4).

`USERS` lists every file that still uses it and how often. A file that starts using it fails
this test; a file that uses it less must lower its count here (or leave the list), so the list
only shrinks. The engine swap empties it and deletes the bridge with this test.
"""

import re
from collections import Counter
from pathlib import Path

import semestra

USERS: dict[str, int] = {
    "core/capability.py": 1,  # require_plugin: the plugin gate is still async
    "core/events.py": 1,  # publish_in_transaction: in-transaction subscribers still async
    # A session without a ctx (rate limits before sign-in, test login, an agent step's own
    # session): becomes a plain synchronous session at the engine swap.
    "modules/agent/runtime.py": 1,
    "modules/ai/usage_limit.py": 1,  # the usage write's own session
    "modules/auth/oauth/provider.py": 1,
    "modules/auth/oauth/routes.py": 1,
    "testing.py": 2,
    "modules/academics/service/courses.py": 2,  # callbacks other modules register
    "modules/files/content.py": 1,  # source name callbacks other modules register
    "modules/imports/deps.py": 1,  # capabilities the commit calls may be written either way
    "modules/imports/service/committing.py": 1,  # the savepoint around moving a file to storage
    "modules/lms/announcement_changes.py": 1,
    "modules/lms/sync.py": 1,
    "modules/portability/tables.py": 1,
    "modules/schedule/calendar.py": 1,  # calendar sources' versions other modules register
    "modules/settings/registry.py": 2,
}

# A call through the module, a name imported from it, the async savepoint, or a session's
# `run_sync` outside `Ctx.run` (anyio's `to_thread.run_sync` is a thread, not the bridge).
_USE = re.compile(
    r"\bbridge\.\w+\(|from semestra\.core\.bridge import|\bsavepoint_async\("
    r"|(?<!to_thread)\.run_sync\("
)
_ROOT = Path(semestra.__file__).parent


def _uses() -> Counter[str]:
    found: Counter[str] = Counter()
    for path in _ROOT.rglob("*.py"):
        rel = path.relative_to(_ROOT).as_posix()
        if rel in {"core/bridge.py", "core/context.py"} or "/tests/" in f"/{rel}":
            continue
        for line in path.read_text().splitlines():
            if _USE.search(line) and not line.lstrip().startswith(("def ", "async def ")):
                found[rel] += 1
    return found


def test_the_transitional_bridge_only_loses_users():
    assert dict(_uses()) == USERS
