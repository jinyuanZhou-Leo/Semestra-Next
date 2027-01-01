"""Reading a backup file that is damaged or made up."""

import io
import json
import os
import struct
import zipfile
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from semestra.core.errors import AppError
from semestra.modules.portability import archive
from semestra.modules.portability.archive import ArchiveReader, ArchiveWriter, Manifest

MANIFEST = {
    "format": "semestra-backup",
    "version": 1,
    "exported_at": "2026-12-27T00:00:00Z",
    "app_version": "2.20.0",
    "modules": {},
    "include_files": True,
    "counts": {},
}


def _understated(tmp_path: Path, name: str, size: int, declared: int) -> Path:
    """A backup whose entry `name` unpacks to `size` bytes and declares `declared`."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(MANIFEST))
        z.writestr(name, b"0" * size)
    raw = out.getvalue()
    # The size is in the local header and in the central directory, right before the name's.
    path = tmp_path / "backup.zip"
    path.write_bytes(raw.replace(struct.pack("<I", size), struct.pack("<I", declared)))
    return path


async def test_an_entry_declaring_too_little_is_unpacked_no_further_than_the_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    path = _understated(tmp_path, "texts/f1.json", 5_000_000, 100)
    asked: list[int | None] = []
    read = zipfile.ZipExtFile.read

    def counted(self: zipfile.ZipExtFile, n: int | None = -1) -> bytes:
        asked.append(n)
        return read(self, n)

    monkeypatch.setattr(zipfile.ZipExtFile, "read", counted)
    reader = ArchiveReader(path)
    try:
        assert await reader.read_text("f1", 1000) is None
    finally:
        reader.close()
    assert asked == [archive.DATA_MAX_BYTES + 1, 1001]


@pytest.mark.parametrize(
    ("method", "accepted"),
    [
        (zipfile.ZIP_STORED, True),
        (zipfile.ZIP_DEFLATED, True),
        (zipfile.ZIP_BZIP2, False),
        (zipfile.ZIP_LZMA, False),
    ],
)
def test_only_methods_with_a_bound_on_what_they_unpack_are_read(
    tmp_path: Path, method: int, accepted: bool
):
    path = tmp_path / "backup.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("manifest.json", json.dumps(MANIFEST))
        z.writestr("texts/f1.json", "{}", compress_type=method)
    if accepted:
        ArchiveReader(path).close()
        return
    with pytest.raises(AppError, match=r"portability\.invalid_archive"):
        ArchiveReader(path)


async def test_only_files_that_shrink_are_compressed(tmp_path: Path) -> None:
    notes, photo = b"lecture notes " * 20_000, os.urandom(200_000)

    async def chunks(data: bytes) -> AsyncIterator[bytes]:
        for start in range(0, len(data), archive.CHUNK):
            yield data[start : start + archive.CHUNK]

    path = tmp_path / "backup.zip"
    writer = ArchiveWriter(path, include_files=True)
    for key, data in {"notes": notes, "photo": photo, "empty": b""}.items():
        await writer.add_file(key, chunks(data))
    writer.finish(Manifest.model_validate(MANIFEST))
    assert writer.file_bytes == len(notes) + len(photo)

    with zipfile.ZipFile(path) as z:
        assert z.getinfo("files/notes").compress_type == zipfile.ZIP_DEFLATED
        assert z.getinfo("files/photo").compress_type == zipfile.ZIP_STORED
    reader = ArchiveReader(path)
    for key, data in {"notes": notes, "photo": photo, "empty": b""}.items():
        assert b"".join([chunk async for chunk in reader.open_file(key)]) == data
    reader.close()
