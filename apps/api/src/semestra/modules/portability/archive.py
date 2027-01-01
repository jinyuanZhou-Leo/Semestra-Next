"""The backup file (M13 §2): a zip with `manifest.json`, `data/<module>.json`, `files/<key>`,
`texts/<key>.json` and, when the user asked for them, `credentials.json` (`credentials.py`).

Archives are built in and read from a temporary file on disk: `zipfile` needs to seek, and the
stored objects are only reachable as streams.
"""

import json
import re
import zipfile
import zlib
from collections.abc import AsyncGenerator, AsyncIterable
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

import anyio
from pydantic import BaseModel, ValidationError

from semestra.core.errors import AppError

FORMAT = "semestra-backup"
VERSION = 1
MANIFEST = "manifest.json"
CREDENTIALS = "credentials.json"
CREDENTIALS_MAX_BYTES = 1024 * 1024
CHUNK = 64 * 1024
LEGACY_MAX_BYTES = 64 * 1024 * 1024  # old JSON backups are only parsed to recognise them
# `manifest.json` and each `data/<module>.json` are read whole, at most this much of each, so a
# small, highly compressed upload cannot fill memory.
DATA_MAX_BYTES = 64 * 1024 * 1024
# A stored file's text (`texts/`): one entry is read whole, and they take no quota, so both one and
# all of them are bounded. 256 MB is about 100,000 pages.
TEXT_MAX_BYTES = 16 * 1024 * 1024
TEXTS_MAX_BYTES = 256 * 1024 * 1024
_FILE_KEY = re.compile(r"[A-Za-z0-9_.-]{1,200}")


class Manifest(BaseModel):
    format: Literal["semestra-backup"]
    version: int
    exported_at: datetime
    app_version: str
    # The last migration of the database the backup was made from: which reshape steps an
    # import runs (`upgrade.revision_of`). None in backups made before it was written.
    db_revision: str | None = None
    modules: dict[str, int]
    include_files: bool
    counts: dict[str, int]


# How backups are packed. zipfile unpacks other methods (bzip2, LZMA) without a bound on how much
# comes out at once, so a file using them is not taken for a backup.
_COMPRESSION = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
# What reading an entry raises when its bytes are damaged or encrypted.
_UNREADABLE = (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError)


def _method_for(start: bytes) -> int:
    """How to pack a stored file, from its first chunk. Most course files (PDF, Office, pictures)
    are compressed already: doing it again costs CPU and saves next to nothing."""
    packed = len(zlib.compress(start, 1))
    return zipfile.ZIP_STORED if packed > 0.9 * len(start) else zipfile.ZIP_DEFLATED


def invalid() -> AppError:
    return AppError("portability.invalid_archive", 400)


class ArchiveWriter:
    """Implements the adapters' `Writer`; `module` is set before each adapter's export."""

    def __init__(self, path: Path, *, include_files: bool) -> None:
        self.zip = zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED)
        self.include_files = include_files
        self.module = ""
        self.payloads: dict[str, Any] = {}
        self.file_bytes = 0

    def write_json(self, obj: Any) -> None:
        if self.module in self.payloads:
            raise ValueError(f"{self.module}: write_json may be called once")
        self.payloads[self.module] = obj
        self.zip.writestr(f"data/{self.module}.json", json.dumps(obj, ensure_ascii=False))

    async def add_file(self, key: str, stream: AsyncIterable[bytes]) -> None:
        """Adds a stored file; a no-op when the export leaves files out."""
        if not self.include_files:
            return
        if not _FILE_KEY.fullmatch(key):
            raise ValueError(f"invalid archive file key {key!r}")
        chunks = aiter(stream)
        first = await anext(chunks, b"")
        entry = zipfile.ZipInfo(f"files/{key}")
        entry.compress_type = await anyio.to_thread.run_sync(_method_for, first)
        with self.zip.open(entry, "w", force_zip64=True) as out:
            await anyio.to_thread.run_sync(out.write, first)
            async for chunk in chunks:
                await anyio.to_thread.run_sync(out.write, chunk)
        self.file_bytes += entry.file_size

    async def add_text(self, key: str, data: bytes) -> None:
        """Adds what was read in a stored file (JSON); a no-op when the export leaves files out,
        and for one too large to be restored."""
        if not self.include_files or len(data) > TEXT_MAX_BYTES:
            return
        if not _FILE_KEY.fullmatch(key):
            raise ValueError(f"invalid archive file key {key!r}")
        await anyio.to_thread.run_sync(self.zip.writestr, f"texts/{key}.json", data)

    def add_credentials(self, sealed: str) -> None:
        self.zip.writestr(CREDENTIALS, sealed)

    def finish(self, manifest: Manifest) -> None:
        self.zip.writestr(MANIFEST, manifest.model_dump_json(indent=2))
        self.zip.close()


class ArchiveReader:
    """An uploaded archive; raises the `portability.*` errors of M13 §8 when it is not one."""

    def __init__(self, path: Path) -> None:
        self.path = path
        if not zipfile.is_zipfile(path):
            raise legacy_or_invalid(path)
        try:
            self.zip = zipfile.ZipFile(path)
        except ValueError, zipfile.BadZipFile:
            raise invalid() from None
        try:
            if any(e.compress_type not in _COMPRESSION for e in self.zip.infolist()):
                raise invalid()
            self.manifest = self._manifest()
        except BaseException:
            self.zip.close()  # Windows deletes no file still open
            raise

    def _manifest(self) -> Manifest:
        try:
            raw = json.loads(self._read(MANIFEST))
        except KeyError, ValueError:
            raise invalid() from None
        if not isinstance(raw, dict) or raw.get("format") != FORMAT:  # pyright: ignore[reportUnknownMemberType]
            raise invalid()
        if raw.get("version") != VERSION:  # pyright: ignore[reportUnknownMemberType]
            raise AppError(
                "portability.unsupported_version",
                400,
                version=str(raw.get("version")),  # pyright: ignore[reportUnknownMemberType]
            )
        try:
            return Manifest.model_validate(raw)
        except ValidationError:
            raise invalid() from None

    def _read(self, name: str, limit: int | None = None) -> bytes:
        """An entry whole, refused when it is damaged or over `limit` (`DATA_MAX_BYTES`). The size
        it declares is not to be trusted, and `ZipFile.read` unpacks everything before it looks:
        here nothing past the limit is unpacked. Raises `KeyError` when the entry is missing."""
        limit = DATA_MAX_BYTES if limit is None else limit
        try:
            with self.zip.open(name) as src:
                data = src.read(limit + 1)
        except _UNREADABLE:
            raise invalid() from None
        if len(data) > limit:
            raise invalid()
        return data

    def payload(self, module: str) -> dict[str, Any] | None:
        try:
            data = json.loads(self._read(f"data/{module}.json"))
        except KeyError:
            return None
        except ValueError:
            raise invalid() from None
        if not isinstance(data, dict):
            raise invalid()
        return data  # pyright: ignore[reportUnknownVariableType]

    def credentials(self) -> str | None:
        """The sealed credentials, if the backup has them; empty when they are damaged, which only
        matters once the user asks for them (`open_sealed`): the rest can still be restored."""
        try:
            return self._read(CREDENTIALS, CREDENTIALS_MAX_BYTES).decode()
        except KeyError:
            return None
        except AppError, ValueError:
            return ""

    def files_size(self) -> int:
        return sum(i.file_size for i in self.zip.infolist() if i.filename.startswith("files/"))

    def has_file(self, key: str) -> bool:
        try:
            self.zip.getinfo(f"files/{key}")
        except KeyError:
            return False
        return True

    async def open_file(self, key: str) -> AsyncGenerator[bytes]:
        try:
            with self.zip.open(f"files/{key}") as src:
                while chunk := await anyio.to_thread.run_sync(src.read, CHUNK):
                    yield chunk
        except _UNREADABLE:
            raise invalid() from None

    async def read_text(self, key: str, limit: int) -> bytes | None:
        """A stored file's text; None without one, or when it is damaged or over `limit`: the file
        is read again instead."""
        try:
            return await anyio.to_thread.run_sync(self._read, f"texts/{key}.json", limit)
        except KeyError, AppError:
            return None

    def close(self) -> None:
        self.zip.close()


def legacy_or_invalid(path: Path) -> AppError:
    """A non-zip upload: the old Semestra exported one JSON document with `version`,
    `exported_at` and `programs` at the top."""
    try:
        if path.stat().st_size > LEGACY_MAX_BYTES:
            return invalid()
        with path.open("rb") as fh:
            if fh.read(1) not in (b"{", b" ", b"\n", b"\r", b"\t", b"\xef"):
                return invalid()
            fh.seek(0)
            doc = json.loads(fh.read())
    except ValueError, OSError:
        return invalid()
    if isinstance(doc, dict) and "programs" in doc and "version" in doc:
        return AppError("portability.legacy_backup", 400)
    return invalid()
