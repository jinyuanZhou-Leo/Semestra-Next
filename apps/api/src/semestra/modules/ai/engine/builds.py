"""Which build of llama.cpp runs here, and getting it.

One release, pinned: a new one comes with an update of Semestra, after the models were checked on
it. To move to another, change `RELEASE` and every hash (`sha256sum` of the release's files).
"""

import platform
import shutil
import sys
import tarfile
import tempfile
import threading
import zipfile
from dataclasses import dataclass
from pathlib import Path

from semestra.core.config import Settings
from semestra.modules.ai import local_download
from semestra.modules.ai.local_download import Download, RemoteFile

RELEASE = "b12939"
_URL = "https://github.com/ggml-org/llama.cpp/releases/download"
# The folder inside the archives; the zip has none.
_TOP = f"llama-{RELEASE}"
_FETCHING = threading.Lock()


@dataclass(frozen=True)
class Build:
    name: str
    archive: str
    size: int
    sha256: str

    @property
    def file(self) -> RemoteFile:
        archive = f"llama-{RELEASE}-bin-{self.name}{self.archive}"
        return RemoteFile(f"{_URL}/{RELEASE}/{archive}", self.size, self.sha256)


# By `sys.platform` and machine. The Vulkan builds run on NVIDIA, AMD and Intel graphics, and on
# the CPU where there are none.
BUILDS: dict[tuple[str, str], Build] = {
    ("darwin", "arm64"): Build(
        *("macos-arm64", ".tar.gz", 17_064_534),
        "040040768b96fb282c6529b8df45d4b09e63bfb94e895d550c2ef1bf3143a917",
    ),
    ("win32", "x86_64"): Build(
        *("win-vulkan-x64", ".zip", 38_115_951),
        "c12b1deb323c3ec7158d6c16184fcd701b7da2ec5ad1c7d929c50931d3c14edf",
    ),
    ("linux", "x86_64"): Build(
        *("ubuntu-vulkan-x64", ".tar.gz", 36_022_718),
        "059d59e6debfc0888d2784d99413688fc5d7f2cbf1f51077b2523f9264d8a447",
    ),
    ("linux", "arm64"): Build(
        *("ubuntu-arm64", ".tar.gz", 19_284_412),
        "5053685e9da677cd272417ce2cc219dbf6667b004b71263a22d54c206bc2a1c8",
    ),
}
# For images, where there is no graphics card to use.
CPU_BUILDS: dict[tuple[str, str], Build] = {
    ("linux", "x86_64"): Build(
        *("ubuntu-x64", ".tar.gz", 23_748_482),
        "eebe8be35ecdb31d4c34ee1c80bcc3e8b197c5373874a37818e170d60679cdd6",
    ),
    ("linux", "arm64"): BUILDS["linux", "arm64"],
}


def _machine() -> tuple[str, str]:
    name = platform.machine().lower()
    return sys.platform, {"amd64": "x86_64", "aarch64": "arm64"}.get(name, name)


def supported(settings: Settings) -> bool:
    return settings.local_engine_dir is not None or _machine() in BUILDS


def _root(settings: Settings) -> Path:
    return settings.data_dir / "engine"


def _folder(settings: Settings) -> Path:
    if settings.local_engine_dir is not None:
        return settings.local_engine_dir
    return _root(settings) / f"{RELEASE}-{BUILDS[_machine()].name}"


def program(settings: Settings) -> Path:
    """`llama-server`, whether or not it is here yet."""
    return _folder(settings) / ("llama-server.exe" if sys.platform == "win32" else "llama-server")


def installed(settings: Settings) -> bool:
    return program(settings).is_file()


def missing_bytes(settings: Settings) -> int:
    """What `fetch` would download."""
    return 0 if installed(settings) else BUILDS[_machine()].size


def fetch(settings: Settings, state: Download) -> None:
    """Puts the build for this machine in place (blocking), and removes those of earlier
    releases."""
    with _FETCHING:  # the downloads of two models both bring it
        if installed(settings):
            return
        folder = _folder(settings)
        unpack(BUILDS[_machine()], state.staging, folder)
        for other in _root(settings).iterdir():
            if other != folder:
                shutil.rmtree(other, ignore_errors=True)


def install_for_image(folder: Path) -> None:
    """The build for an image, in `folder` (`semestra local-engine`)."""
    with tempfile.TemporaryDirectory() as staging:
        unpack(CPU_BUILDS[_machine()], Path(staging), folder)


def unpack(build: Build, staging: Path, folder: Path) -> None:
    """Downloads `build` into `staging` and unpacks it next to `folder`, which it then becomes."""
    archive = staging / f"engine{build.archive}"
    local_download.fetch_file(build.file, archive)
    folder.parent.mkdir(parents=True, exist_ok=True)
    unpacked = Path(tempfile.mkdtemp(prefix=".unpacking-", dir=folder.parent))
    if build.archive == ".zip":
        with zipfile.ZipFile(archive) as files:
            files.extractall(unpacked / _TOP)  # noqa: S202 (checked by its hash)
    else:
        with tarfile.open(archive) as files:
            files.extractall(unpacked, filter="data")
    shutil.rmtree(folder, ignore_errors=True)
    (unpacked / _TOP).rename(folder)
    unpacked.rmdir()
