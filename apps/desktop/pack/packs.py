"""Builds the parts of Semestra the desktop app downloads (M19 §5), for every platform from one
machine: nothing here runs what it packs, and everything compiled comes as ready-made wheels.

    uv run --project apps/api python apps/desktop/pack/packs.py [--quick] <out> [app] [<target> ...]

`uv sync` for `apps/api` and the web build (`VITE_API_ORIGIN= pnpm build`) come first. Writes
`app-<version>.tar.zst`, `runtime-<target>.tar.zst` and `local-ai-<target>.tar.zst`. The same
input gives the same bytes: the app downloads only the parts whose hash changed. `--quick`
compresses less, for tests."""

import importlib.metadata
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from collections.abc import Iterable
from compression import zstd
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from semestra.modules.ai.engine import builds

ROOT = Path(__file__).resolve().parents[3]
API = ROOT / "apps/api"
WEB = ROOT / "apps/web/dist"
DESKTOP = ROOT / "apps/desktop"

# What the app calls a platform (Node's `process.platform`-`process.arch`): what uv calls it, for
# Python itself and for the wheels. No Intel Macs: ONNX Runtime has no wheels for them.
TARGETS = {
    "darwin-arm64": ("macos-aarch64-none", "aarch64-apple-darwin"),
    "win32-x64": ("windows-x86_64-none", "x86_64-pc-windows-msvc"),
    "linux-x64": ("linux-x86_64-gnu", "x86_64-manylinux_2_28"),
}

# Parts of Python a server never uses.
UNUSED = {
    *("idlelib", "test", "tkinter", "turtledemo", "ensurepip", "pydoc_data", "site-packages"),
    *("include", "share", "tcl", "Scripts", "libs"),
}
UNUSED_FILES = re.compile(
    r"^(_?tcl|tk|_tkinter|_test|_ctypes_test|itcl|tdbc|thread\d|libtcl|libtk|turtle|pkgconfig)"
    # On Linux the program carries all of Python itself; elsewhere it needs its library.
    r"|^libpython.*\.so|\.pdb$|\.a$"
)


# The oldest macOS the wheels have to run on (ONNX Runtime's; `minimumSystemVersion` in
# `electron-builder.yml` says the same).
MACOS = "14.0"


def uv(*arguments: str | Path) -> str:
    done = subprocess.run(  # noqa: S603
        ["uv", *map(str, arguments)],  # noqa: S607
        cwd=API,
        env={**os.environ, "MACOSX_DEPLOYMENT_TARGET": MACOS},
        check=True,
        stdout=subprocess.PIPE,
        text=True,
    )
    return done.stdout


def python(target: str, into: Path, scratch: Path) -> None:
    """Python for `target`, the version `apps/api` runs on, without what a server never uses."""
    version = platform.python_version()
    name = f"cpython-{version}-{TARGETS[target][0]}"
    uv("python", "install", "--no-bin", "--no-registry", "--install-dir", scratch, name)

    def unused(folder: str, names: list[str]) -> list[str]:
        return [n for n in names if n in UNUSED or n == "__pycache__" or UNUSED_FILES.match(n)]

    shutil.copytree(scratch / name, into, symlinks=True, ignore=unused)
    if target.startswith("win32"):
        # Beside the program, where every library it loads finds them.
        builds.add_windows_runtime(scratch, into)
        (into / "python").unlink(missing_ok=True)  # uv's link for the machine this runs on
        return
    for program in (into / "bin").iterdir():
        if not re.fullmatch(r"python3(\.\d+)?", program.name):
            program.unlink()
    # uv notes where it put Python, here a temporary folder: back to what the build itself says.
    for note in into.glob("lib/python3.*/_sysconfigdata_*.py"):
        note.write_text(note.read_text().replace(str(scratch / name), "/install"))


def requirements(*extras: str) -> dict[str, str]:
    """The locked packages by name, each with its hashes. ONNX Runtime and what only it needs are
    left out without extras: PyMuPDF asks for it and never uses it here."""
    more = [flag for extra in extras for flag in ("--extra", extra)] or ["--prune", "onnxruntime"]
    text = uv(
        "export", "--locked", "--no-dev", "--no-emit-project", "--no-annotate", "--no-header", *more
    )
    found: dict[str, str] = {}
    for entry in re.split(r"\n(?=\S)", text.strip()):
        found[re.split(r"[=<>\[ ;]", entry, maxsplit=1)[0]] = entry
    return found


def install(packages: Iterable[str], target: str, into: Path, scratch: Path) -> None:
    listed = scratch / f"{into.name}.txt"
    listed.write_text("\n".join(packages))
    version = ".".join(platform.python_version_tuple()[:2])
    uv(
        *("pip", "install", "--quiet", "--no-deps", "--require-hashes", "--only-binary", ":all:"),
        *("--no-binary", "http-ece"),  # Python only, published without a wheel
        *("--python-platform", TARGETS[target][1], "--python-version", version),
        *("--link-mode", "copy", "--target", into, "--requirement", listed),
    )
    for name in ("bin", "Scripts", ".lock"):  # programs that point at this machine's Python
        path = into / name
        shutil.rmtree(path) if path.is_dir() else path.unlink(missing_ok=True)
    for tests in [*into.glob("*/tests"), *into.glob("*/test")]:
        shutil.rmtree(tests)


def compile_all(folder: Path, *, beside: bool = False) -> None:
    """Bytecode that is never checked against its source, nor written again when it is used;
    `beside` puts it where Python finds it without the source.

    Each package in a process of its own: a few files come out differently after others were
    compiled in the same one, and a pack that changes is one that every app downloads again."""
    options = ["-qq", "--invalidation-mode", "unchecked-hash", "-s", folder]
    if beside:
        options.append("-b")

    def compile_one(package: Path) -> None:
        # Some libraries carry templates that only look like Python: what fails keeps its source.
        subprocess.run(
            [sys.executable, "-P", "-m", "compileall", *options, package],
            env=os.environ | {"PYTHONHASHSEED": "0"},
            check=False,
        )

    with ThreadPoolExecutor(os.cpu_count()) as pool:
        for _ in pool.map(compile_one, sorted(folder.iterdir())):
            pass


def without_source(folder: Path) -> None:
    """Only the bytecode of the libraries: half as many files, and unpacking them is most of the
    wait when the app is opened for the first time."""
    compile_all(folder, beside=True)
    for source in folder.rglob("*.py"):
        if source.with_suffix(".pyc").exists():
            source.unlink()


def pack(folder: Path, archive: Path) -> None:
    quick = "--quick" in sys.argv

    def plain(entry: tarfile.TarInfo) -> tarfile.TarInfo:
        entry.uid = entry.gid = entry.mtime = 0
        entry.uname = entry.gname = ""
        if entry.issym() and entry.linkname.startswith("/"):
            sys.exit(f"{entry.name} links to this machine's {entry.linkname}")
        entry.mode = 0o755 if entry.isdir() or entry.mode & 0o100 else 0o644
        return entry

    options = {
        zstd.CompressionParameter.compression_level: 3 if quick else 19,
        zstd.CompressionParameter.enable_long_distance_matching: 1,
        # A fixed number: the bytes depend on it.
        zstd.CompressionParameter.nb_workers: 4,
    }
    with (
        zstd.open(archive, "wb", options=options) as out,
        tarfile.open(fileobj=out, mode="w|", format=tarfile.PAX_FORMAT) as tar,
    ):
        for path in sorted(folder.rglob("*")):
            if path.suffix == ".py" and str(folder.parent).encode() in path.read_bytes():
                sys.exit(f"{path} names the folder it was made in: it would differ every time")
            tar.add(path, path.relative_to(folder).as_posix(), recursive=False, filter=plain)
    print(f"{archive.name}: {archive.stat().st_size / 1e6:.1f} MB", flush=True)


def app(out: Path) -> None:
    """The server's code and the web app: small, new in every release, the same everywhere."""
    if not (WEB / "index.html").is_file():
        sys.exit("Build the web app first: VITE_API_ORIGIN= pnpm build")
    version = importlib.metadata.version("semestra-api")
    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch) / "app"
        ignore = shutil.ignore_patterns("tests", "__pycache__", "_template", "testing.py")
        shutil.copytree(API / "src", folder / "api/src", ignore=ignore)
        shutil.copytree(API / "migrations", folder / "api/migrations", ignore=ignore)
        shutil.copytree(WEB, folder / "web", ignore=shutil.ignore_patterns("*.map"))
        # What `importlib.metadata` reads the version from.
        info = folder / f"api/src/semestra_api-{version}.dist-info"
        info.mkdir()
        metadata = f"Metadata-Version: 2.1\nName: semestra-api\nVersion: {version}\n"
        (info / "METADATA").write_text(metadata)
        compile_all(folder / "api")
        # Named as the release's tag is: Python writes a pre-release differently (2.0.0b0).
        release = json.loads((DESKTOP / "package.json").read_text())["version"]
        pack(folder, out / f"app-{release}.tar.zst")


def platform_packs(target: str, out: Path) -> None:
    base = requirements()
    everything = requirements("ocr")
    local_ai = [entry for name, entry in everything.items() if name not in base]
    changed = [n for n in base if everything.get(n) != base[n]]
    if changed:
        sys.exit(f"the local AI packages need others of: {changed}")
    with tempfile.TemporaryDirectory() as temporary:
        scratch = Path(temporary).resolve()
        runtime = scratch / "runtime"
        python(target, runtime, scratch / "python")
        library = runtime / ("Lib" if target.startswith("win32") else "lib/python3.14")
        install(base.values(), target, library / "site-packages", scratch)
        install(local_ai, target, scratch / "local-ai", scratch)
        without_source(library / "site-packages")
        for folder in (runtime, scratch / "local-ai"):
            compile_all(folder)
            pack(folder, out / f"{folder.name}-{target}.tar.zst")
        if target.startswith("win32"):
            uv("run", "python", "-m", "devtools", "windows-dlls", runtime, scratch / "local-ai")


def main() -> None:
    out, *parts = [a for a in sys.argv[1:] if not a.startswith("--")]
    out = Path(out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor() as pool:
        jobs = [
            pool.submit(app, out) if part == "app" else pool.submit(platform_packs, part, out)
            for part in parts or ["app", *TARGETS]
        ]
        for job in jobs:
            job.result()


if __name__ == "__main__":
    main()
