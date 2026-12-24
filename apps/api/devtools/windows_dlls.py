"""What programs made for Windows need to have beside them, read from the files themselves: a
library that a computer happens to have hides that others lack it.

    uv run python -m devtools windows-dlls PROGRAM_FOLDER [FOLDER ...]
"""

import re
import sys
from collections.abc import Iterable
from pathlib import Path

import pefile

# Microsoft's C++ runtime, which Windows comes without. (`msvcrt.dll` is part of Windows.)
RUNTIME = re.compile(r"^(msvcp|vcruntime|concrt|vcomp)\w*\.dll$")


def imports(program: Path) -> set[str]:
    """The libraries `program` asks for, in lower case."""
    with pefile.PE(str(program), fast_load=True) as image:
        image.parse_data_directories(
            [
                pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"],
                pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT"],
            ]
        )
        entries = [
            *getattr(image, "DIRECTORY_ENTRY_IMPORT", []),
            *getattr(image, "DIRECTORY_ENTRY_DELAY_IMPORT", []),
        ]
        return {entry.dll.decode().lower() for entry in entries}


def programs(folder: Path) -> list[Path]:
    return [p for p in sorted(folder.rglob("*")) if p.suffix.lower() in {".exe", ".dll", ".pyd"}]


def names(folder: Path) -> set[str]:
    """The files in `folder` itself, in lower case."""
    return {p.name.lower() for p in folder.iterdir()}


def check(beside: Path, folders: Iterable[Path]) -> None:
    """Exits with what in `folders` needs a part of the C++ runtime that is not `beside` the
    program that loads it."""
    here = names(beside)
    missing = [
        f"{program} needs {library}"
        for folder in folders
        for program in programs(folder)
        for library in sorted(imports(program))
        if RUNTIME.match(library) and library not in here
    ]
    if missing:
        sys.exit("\n".join(missing))
