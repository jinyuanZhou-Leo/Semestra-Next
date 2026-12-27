"""A backup with files carries the text read in them (`readings.py`)."""

import io
import json
import zipfile
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from semestra.modules.files import pipeline
from semestra.modules.files.models import FilesDocumentPage, FilesItem
from semestra.modules.files.tests.conftest import FakeAi, Fx, make_pdf
from semestra.modules.portability import service as portability
from semestra.testing import direct_session

SCANNED = make_pdf(["The midterm covers gates", "scan"], scanned={1})


async def _backup(fx: Fx, *, include_files: bool = True) -> bytes:
    started = await fx.call("POST", "/me/exports", json={"include_files": include_files})
    await fx.run_jobs()
    return (await fx.call("GET", f"/me/exports/{started['id']}/download")).content


async def _start_restore(fx: Fx, archive: bytes) -> str:
    """Replaces the user's data with the backup; its jobs are still to run."""
    uploaded = await fx.client.post(
        "/me/imports", files={"file": ("backup.zip", archive, "application/zip")}
    )
    assert uploaded.status_code == 200, uploaded.text
    body = {"mode": "replace", "confirmation": "Replace my data"}
    await fx.call("POST", f"/me/imports/{uploaded.json()['id']}:start", json=body)
    return uploaded.json()["id"]


async def _restore(fx: Fx, archive: bytes) -> dict[str, Any]:
    """The backup's one file, once restored and processed."""
    upload_id = await _start_restore(fx, archive)
    await fx.run_jobs()
    done = await fx.call("GET", f"/me/imports/{upload_id}")
    assert done["status"] == "imported", done
    [program] = (await fx.call("GET", "/programs"))["items"]
    fx.program_id = program["id"]
    with direct_session(fx.app) as db:
        [item_id] = db.scalars(select(FilesItem.id).where(FilesItem.user_id == fx.user.id))
    return await fx.call("GET", f"/files/{item_id}")


def _edited(archive: bytes, name: str, data: bytes) -> bytes:
    """The archive with the entries whose name starts with `name` holding `data` instead."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(archive)) as old, zipfile.ZipFile(out, "w") as new:
        for entry in old.namelist():
            new.writestr(entry, data if entry.startswith(name) else old.read(entry))
    return out.getvalue()


def _left(fx: Fx) -> list[Path]:
    root: Path = fx.app.state.storage.root
    return list(root.rglob("reading.json"))


async def test_what_ocr_read_is_restored_without_a_model(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled = {"ocr"}
    before = await fx.upload_ready("scan.pdf", SCANNED)
    archive = await _backup(fx)
    fake_ai.enabled = {"embedding"}  # no model reads pages any more
    calls = fake_ai.ocr_calls

    item = await _restore(fx, archive)
    assert (item["doc_status"], item["mime_type"]) == ("ready", before["mime_type"])
    assert item["page_count"] == before["page_count"]
    assert fake_ai.ocr_calls == calls
    [hit, *_] = (await fx.search("photosynthesis"))["results"]
    assert (hit["item_id"], hit["page_to"]) == (item["id"], 2)
    assert fake_ai.embed_calls  # the vectors are made again
    assert (await fx.client.get(f"/files/{item['id']}/pages/1.png")).status_code == 200
    with direct_session(fx.app) as db:
        page = db.scalar(select(FilesDocumentPage).where(FilesDocumentPage.page_no == 2))
        assert page is not None
        assert (page.ocr_used, page.visual, page.ocr_text) == (True, True, fake_ai.ocr_text)
        assert page.ocr_key
    assert _left(fx) == []


async def test_a_backup_without_files_has_no_text_of_them(fx: Fx):
    await fx.upload_ready("notes.txt", b"week 1 notes")
    assert b"week 1 notes" not in await _backup(fx, include_files=False)
    with zipfile.ZipFile(io.BytesIO(await _backup(fx, include_files=False))) as z:
        assert [n for n in z.namelist() if n.startswith("texts/")] == []


@pytest.mark.parametrize("broken", [b"not json", b'{"pages": 1}', b'"\xff"'])
async def test_a_damaged_text_has_the_file_read_again(fx: Fx, broken: bytes):
    await fx.upload_ready("notes.txt", b"week 1 notes")
    item = await _restore(fx, _edited(await _backup(fx), "texts/", broken))
    assert item["doc_status"] == "ready"
    assert (await fx.search("week notes"))["results"]
    assert _left(fx) == []


def _altered(archive: bytes, name: str) -> bytes:
    """The archive with one byte of the packed entry whose name starts with `name` flipped."""
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        [entry] = [e for e in z.infolist() if e.filename.startswith(name)]
    out = bytearray(archive)
    # Past the local header (30 bytes and the name), in the middle of the packed data.
    out[entry.header_offset + 30 + len(entry.filename) + entry.compress_size // 2] ^= 0xFF
    return bytes(out)


async def test_a_text_damaged_in_the_archive_has_the_file_read_again(fx: Fx):
    await fx.upload_ready("notes.txt", b"week 1 notes")
    item = await _restore(fx, _altered(await _backup(fx), "texts/"))
    assert item["doc_status"] == "ready"
    assert (await fx.search("week notes"))["results"]


async def test_processing_again_reads_the_file_not_the_backup(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    """Restored from a backup made before any model read pages, and first processed in vain."""
    await fx.upload_ready("scan.pdf", SCANNED)
    archive = await _backup(fx)
    write = pipeline._write_document  # pyright: ignore[reportPrivateUsage]

    def broken(*_: Any) -> None:
        raise ValueError("broken")

    monkeypatch.setattr(pipeline, "_write_document", broken)
    item = await _restore(fx, archive)
    assert item["doc_status"] == "failed"
    monkeypatch.setattr(pipeline, "_write_document", write)
    fake_ai.enabled = {"ocr"}
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    assert fake_ai.ocr_calls == 1
    assert (await fx.search("photosynthesis"))["results"]
    assert _left(fx) == []


async def test_texts_past_the_limit_are_left_and_read_again(
    fx: Fx, monkeypatch: pytest.MonkeyPatch
):
    """Texts take no quota, so what one small, highly compressed backup unpacks is bounded."""
    await fx.upload_ready("notes.txt", b"week 1 notes")
    archive = await _backup(fx)
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        [name] = [n for n in z.namelist() if n.startswith("texts/")]
        reading = json.loads(z.read(name))
    reading["pages"][0]["markdown"] = "from the backup"
    archive = _edited(archive, "texts/", json.dumps(reading).encode())
    monkeypatch.setattr(portability, "TEXTS_MAX_BYTES", 10)
    await _restore(fx, archive)
    assert (await fx.search("week notes"))["results"]
    assert (await fx.search("backup"))["results"] == []


async def test_a_text_of_another_version_of_the_file_is_not_used(fx: Fx):
    await fx.upload_ready("notes.txt", b"week 1 notes")
    archive = await _backup(fx)
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        [name] = [n for n in z.namelist() if n.startswith("texts/")]
        reading = json.loads(z.read(name))
    reading["version"] = "another"
    reading["pages"][0]["markdown"] = "an older text"
    await _restore(fx, _edited(archive, "texts/", json.dumps(reading).encode()))
    assert (await fx.search("week notes"))["results"]
    assert (await fx.search("older"))["results"] == []
    assert _left(fx) == []


async def test_a_failed_restore_leaves_no_text_behind(fx: Fx, monkeypatch: pytest.MonkeyPatch):
    await fx.upload_ready("notes.txt", b"week 1 notes")
    archive = await _backup(fx)

    def broken(*_: Any) -> None:
        raise ValueError("broken")

    monkeypatch.setattr(portability.calendar, "changed_everywhere", broken)
    upload_id = await _start_restore(fx, archive)
    await fx.run_jobs()
    assert (await fx.call("GET", f"/me/imports/{upload_id}"))["status"] == "failed"
    assert _left(fx) == []
