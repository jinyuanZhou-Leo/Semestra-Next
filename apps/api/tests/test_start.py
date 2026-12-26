"""What the API leaves for later when it starts (M00 §3.6, M06 §2): the desktop app's user waits
for every start."""

import json
import subprocess
import sys
from pathlib import Path

from semestra.modules.auth import crypto

# Importing these takes about as long as everything else the server needs to start.
LATER = {"pydantic_ai", "openai", "anthropic", "google.genai", "mcp"}


def test_starting_imports_no_ai_library(tmp_path: Path) -> None:
    # A fresh interpreter: what an earlier test imported would hide it.
    code = (
        "import json, sys\n"
        "from semestra.core.config import Settings\n"
        "from semestra.main import create_app\n"
        f"create_app(Settings(data_dir={str(tmp_path)!r}))\n"
        f"print(json.dumps([name for name in {sorted(LATER)!r} if name in sys.modules]))\n"
    )
    out = subprocess.run(  # noqa: S603 (our own interpreter and code)
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60
    )
    assert json.loads(out.stdout.splitlines()[-1]) == []


def test_the_dummy_hash_costs_what_a_real_one_does() -> None:
    # Else signing in would answer faster (or slower) for an address without an account.
    assert not crypto.needs_rehash(crypto._DUMMY_HASH)  # pyright: ignore[reportPrivateUsage]
