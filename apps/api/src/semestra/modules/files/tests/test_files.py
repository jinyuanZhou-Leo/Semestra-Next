"""End-to-end behaviour of the files module over HTTP (M07 §9)."""

import hashlib
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest
from sqlalchemy import event, select, text

from semestra.core.capability import registry
from semestra.core.config import Settings
from semestra.core.context import system_ctx
from semestra.modules.files import indexing, pipeline, search, transcribe
from semestra.modules.files.chunking import Chunk
from semestra.modules.files.models import FilesDocument
from semestra.modules.files.tests.conftest import (
    DIM,
    FILLER,
    SYLLABUS,
    FakeAi,
    Fx,
    LoginAs,
    make_docx,
    make_notes_pdf,
    make_pdf,
    make_png,
)
from semestra.parsing import ParsedPage
from semestra.parsing.render import OcrLine
from semestra.testing import Clock, MakeUser, collect_events, direct_session, network_wait


async def storage_keys(fx: Fx) -> list[str]:
    root = fx.app.state.storage.root
    return sorted(str(p.relative_to(root)) for p in root.rglob("*") if p.is_file())


# --- upload and processing --------------------------------------------------------------------


async def test_upload_is_processed_into_pages_and_chunks(fx: Fx):
    item = await fx.upload("syllabus.pdf", make_pdf(SYLLABUS))
    assert item["kind"] == "file"
    assert item["mime_type"] == "application/pdf"
    assert item["doc_status"] == "pending"
    assert item["job_id"]

    await fx.run_jobs()
    ready = await fx.call("GET", f"/files/{item['id']}")
    assert ready["doc_status"] == "ready"
    assert ready["page_count"] == 3
    assert ready["job_id"] is None

    read = await fx.call("GET", f"/files/{item['id']}/document", params={"page_from": 2})
    assert [p["page_no"] for p in read["pages"]] == [2, 3]
    assert "30 percent" in read["pages"][0]["markdown"]
    assert read["next_page"] is None

    outline = await fx.call("GET", f"/files/{item['id']}/outline")
    titles = [e["title"] for e in outline["entries"]]
    assert titles[:2] == ["APS105 Computer Fundamentals", "Grading"]
    assert outline["entries"][1]["page"] == 2

    thumb = await fx.client.get(f"/files/{item['id']}/pages/1.png")
    assert thumb.status_code == 200
    assert thumb.content.startswith(b"\x89PNG")
    again = await fx.client.get(
        f"/files/{item['id']}/pages/1.png", headers={"If-None-Match": thumb.headers["etag"]}
    )
    assert again.status_code == 304
    assert (await fx.client.get(f"/files/{item['id']}/pages/2.png")).status_code == 404


async def test_unsupported_files_are_stored_but_not_indexed(fx: Fx):
    item = await fx.upload("archive.bin", b"\x00\x01\x02\x03binary")
    assert item["doc_status"] == "unsupported"
    assert item["job_id"] is None
    await fx.call("GET", f"/files/{item['id']}/document", status=409)


async def test_with_auto_index_off_files_wait_until_asked(fx: Fx):
    await fx.call(
        "PATCH",
        "/me/settings/files",
        json={"scope_type": "program", "scope_id": fx.program_id, "values": {"auto_index": False}},
    )
    item = await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    assert item["doc_status"] == "none"
    assert item["job_id"] is None
    await fx.run_jobs()
    found = await fx.search("Recursion")
    assert not found["results"]
    assert [i["display_name"] for i in found["unindexed_items"]] == ["notes.docx"]
    error = await fx.call("GET", f"/files/{item['id']}/document", status=409)
    assert error["error"]["code"] == "files.not_indexed"

    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    assert (await fx.search("Recursion"))["results"]


async def test_broken_file_fails_with_a_code_and_can_be_retried(fx: Fx):
    item = await fx.upload("broken.pdf", b"%PDF-1.7 this is not really a pdf")
    await fx.run_jobs()
    failed = await fx.call("GET", f"/files/{item['id']}")
    assert failed["doc_status"] == "failed"
    assert failed["doc_error_code"] == "files.parse_failed"

    again = await fx.call("POST", f"/files/{item['id']}:reprocess")
    assert again["doc_status"] == "pending"
    assert again["doc_error_code"] is None


async def test_reading_a_file_announces_its_row_as_lists_show_it(fx: Fx):
    """Start and end of reading come as `files.document.status` with the file's row, so a list
    is updated in place; `files.item.updated` stays for changes to the file itself."""
    good = await fx.upload("syllabus.pdf", make_pdf(SYLLABUS))
    broken = await fx.upload("broken.pdf", b"%PDF-1.7 this is not really a pdf")
    with collect_events(fx.app, fx.user.id) as pushed:
        await fx.run_jobs()
    statuses = [e["data"] for e in pushed if e["type"] == "files.document.status"]
    seen = {(d["item_id"], d["item"]["doc_status"]) for d in statuses}
    assert seen == {
        (good["id"], "processing"),
        (good["id"], "ready"),
        (broken["id"], "processing"),
        (broken["id"], "failed"),
    }
    for item in (good, broken):
        last = [d for d in statuses if d["item_id"] == item["id"]][-1]
        assert last["course_id"] == fx.course_id
        assert last["item"] == await fx.call("GET", f"/files/{item['id']}")
    assert not [e for e in pushed if e["type"] == "files.item.updated"]


async def test_an_upload_is_its_tabs_and_the_users_own_files_are_no_sources(fx: Fx):
    """An upload's events carry its request id (`origin`, M00 §4.7), so the tab that uploaded
    puts the answer's rows in its list instead of fetching the list again; and every event about
    the user's own files says `sourced: false`, so what counts a source's files (M09's materials)
    is not fetched again for them."""
    with collect_events(fx.app, fx.user.id) as pushed:
        r = await fx.client.post(
            f"/courses/{fx.course_id}/files", files=[("files", ("a.txt", b"a", "text/plain"))]
        )
        assert r.status_code == 200, r.text
        item = r.json()["items"][0]
        link = await fx.call(
            "POST", f"/courses/{fx.course_id}/file-links", json={"url": "https://example.com"}
        )
        await fx.call("PATCH", f"/files/{item['id']}", json={"display_name": "b.txt"})
        await fx.call("DELETE", f"/files/{link['id']}")
    created = [e for e in pushed if e["type"] == "files.item.created"]
    assert created[0]["origin"] == r.headers["x-request-id"]
    about = [e for e in pushed if e["type"].startswith("files.item.")]
    assert sorted(e["type"] for e in about) == [
        "files.item.created",
        "files.item.created",
        "files.item.deleted",
        "files.item.updated",
    ]
    assert [e["data"]["sourced"] for e in about] == [False] * 4


async def test_an_update_names_the_fields_it_changed(fx: Fx):
    """`files.item.updated` lists what changed (`fields`, as `ItemOut` fields), so a rename or
    pin refetches no storage use, organizing or source counts (M00 §4.7); a field sent with the
    value it has is no change."""
    item = await fx.upload("a.txt", b"a")
    folder = await fx.call("POST", f"/courses/{fx.course_id}/folders", json={"name": "Week 1"})
    sent: list[dict[str, object]] = [
        {"display_name": "b.txt"},
        {"pinned": True},
        {"display_name": "b.txt", "pinned": False, "folder_id": folder["id"]},
    ]
    with collect_events(fx.app, fx.user.id) as pushed:
        for body in sent:
            await fx.call("PATCH", f"/files/{item['id']}", json=body)
        await fx.call("POST", f"/files/{item['id']}:reprocess")
    assert [e["data"]["fields"] for e in pushed if e["type"] == "files.item.updated"] == [
        ["display_name"],
        ["pinned"],
        ["folder_id", "pinned"],
        ["doc_error_code", "doc_status", "job_id", "mime_type"],
    ]


async def test_an_update_that_changes_nothing_writes_nothing(fx: Fx, clock: Clock):
    """Sending a file the values it has is no change: it keeps its time and sends no event."""
    item = await fx.upload("a.txt", b"a")
    clock.advance(hours=1)
    with collect_events(fx.app, fx.user.id) as pushed:
        out = await fx.call(
            "PATCH", f"/files/{item['id']}", json={"display_name": "a.txt", "pinned": False}
        )
    assert out["updated_at"] == item["updated_at"]
    assert [e for e in pushed if e["type"] == "files.item.updated"] == []


async def test_cancelling_a_queued_file_marks_it_failed(fx: Fx):
    item = await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    assert item["doc_status"] == "pending"
    await fx.call("POST", f"/jobs/{item['job_id']}/cancel")
    cancelled = await fx.call("GET", f"/files/{item['id']}")
    assert (cancelled["doc_status"], cancelled["doc_error_code"]) == ("failed", "files.cancelled")
    assert cancelled["job_id"] is None


async def test_a_file_that_fails_while_parsing_does_not_hold_up_the_next(
    fx: Fx, monkeypatch: pytest.MonkeyPatch
):
    """The parsing child's slot is given back when the reading fails partway (here: a page
    preview that cannot be stored), so the next file in the same worker is read."""
    storage = fx.app.state.storage
    put = storage.put

    async def failing_put(key: str, stream: Any, content_type: str, **options: Any) -> Any:
        if content_type == "image/png":
            raise OSError("disk full")
        return await put(key, stream, content_type, **options)

    monkeypatch.setattr(storage, "put", failing_put)
    failed = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    assert (failed["doc_status"], failed["doc_error_code"]) == ("failed", "files.parse_failed")

    monkeypatch.setattr(storage, "put", put)
    for n in range(4):  # more than `isolated.MAX_CHILDREN`
        item = await fx.upload_ready(f"notes{n}.pdf", make_pdf([f"Recursion basics {n}"]))
        assert (item["doc_status"], item["doc_error_code"]) == ("ready", None)


async def test_reprocess_switches_the_document_atomically(fx: Fx):
    item = await fx.upload_ready("notes.docx", make_docx([("Normal", "Recursion basics")]))
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    # The previous version stays searchable until the new one is ready.
    assert (await fx.search("Recursion"))["results"]
    await fx.run_jobs()
    hits = (await fx.search("Recursion"))["results"]
    assert len(hits) == 1
    assert (await fx.call("GET", f"/files/{item['id']}"))["doc_status"] == "ready"


async def test_scanned_pages_without_vision_are_counted_as_skipped(fx: Fx, fake_ai: FakeAi):
    scanned = make_pdf(["digital page with plenty of real words in it", "scan"], scanned={1})
    item = await fx.upload_ready("scan.pdf", scanned)
    assert item["doc_status"] == "ready"
    assert item["ocr_skipped_pages"] == 1
    assert fake_ai.ocr_calls == 0


async def test_scanned_pages_use_the_ocr_model_when_available(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("ocr")
    item = await fx.upload_ready("photo.png", make_png())
    assert item["ocr_skipped_pages"] == 0
    assert fake_ai.ocr_calls == 1
    hits = (await fx.search("photosynthesis"))["results"]
    assert hits[0]["item_id"] == item["id"]
    assert hits[0]["heading_path"] == ["Scanned heading"]
    # The model wrote the page to the OCR prompt: its math is LaTeX.
    read = await fx.call("GET", f"/files/{item['id']}/document")
    assert [page["latex"] for page in read["pages"]] == [True]


async def test_a_page_the_ocr_model_fails_on_is_skipped(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("ocr")
    fake_ai.ocr_fail_calls = {2}
    scanned = make_pdf(["scan one", "scan two", "scan three"], scanned={0, 1, 2})
    item = await fx.upload_ready("scan.pdf", scanned)
    assert item["doc_status"] == "ready"
    assert item["ocr_skipped_pages"] == 1
    assert fake_ai.ocr_calls == 3
    assert (await fx.search("photosynthesis"))["results"]


async def read_again_on_its_own(fx: Fx, item_id: str) -> None:
    """Reads the file again as when a newer reader came out (not asked for by the user)."""
    from semestra.core.context import system_ctx
    from semestra.modules.files import service

    async with system_ctx(fx.app.state, fx.user.id) as ctx:
        await ctx.run(lambda c: service.request_reads(c, [service.get_item(c, item_id)], "upgrade"))
        await ctx.commit()
    await fx.run_jobs()


async def test_reading_again_takes_over_what_ocr_read_on_unchanged_pages(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("ocr")
    fake_ai.ocr_fail_calls = {2}
    scanned = make_pdf(["scan one", "scan two", "scan three"], scanned={0, 1, 2})
    item = await fx.upload_ready("scan.pdf", scanned)
    assert fake_ai.ocr_calls == 3
    before = (await fx.call("GET", f"/files/{item['id']}/document"))["pages"]

    # Only the page OCR failed on is read again; the others keep what was read.
    await read_again_on_its_own(fx, item["id"])
    assert fake_ai.ocr_calls == 4
    item = await fx.call("GET", f"/files/{item['id']}")
    assert item["ocr_skipped_pages"] == 0
    after = (await fx.call("GET", f"/files/{item['id']}/document"))["pages"]
    assert [p["markdown"] for p in after] == [before[0]["markdown"]] * 3
    assert all(p["ocr_used"] and p["latex"] for p in after)

    # The user asking reads every page afresh.
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    assert fake_ai.ocr_calls == 7

    # Another OCR model reads every page again.
    fake_ai.model = "vision-2"
    await read_again_on_its_own(fx, item["id"])
    assert fake_ai.ocr_calls == 10


async def test_handwritten_and_annotated_pages_are_read_by_the_vision_model(
    fx: Fx, fake_ai: FakeAi
):
    from semestra.modules import ai

    fake_ai.enabled.add("ocr")
    fake_ai.ocr_text = "<think>a circuit</think>Handwritten: the carry costs $2t$ per bit"
    data = make_notes_pdf(["handwritten", "typed", "annotated"])
    item = await fx.upload_ready("L27.pdf", data)
    assert item["ocr_skipped_pages"] == 0
    # The typed page is not sent; the others are, without the model thinking first.
    assert fake_ai.ocr_calls == 2
    assert all(options["transcribe"] for _, options in fake_ai.ocr_requests)
    prompts = [messages[0].content[0].text for messages, _ in fake_ai.ocr_requests]
    mixed = next(p for p in prompts if "printed text" in p)
    assert "Typed lecture line 0" in mixed  # it is told what the page's text already has
    assert all(isinstance(m[0].content[1], ai.Image) for m, _ in fake_ai.ocr_requests)

    read = await fx.call("GET", f"/files/{item['id']}/document")
    pages = read["pages"]
    assert [p["visual"] for p in pages] == [True, False, True]
    assert [p["ocr_used"] for p in pages] == [True, False, True]
    assert pages[0]["markdown"] == "Handwritten: the carry costs $2t$ per bit"
    # The annotated page keeps its text and gets the handwriting after it.
    assert pages[2]["markdown"].startswith("Typed lecture line 0")
    assert pages[2]["markdown"].endswith("Handwritten: the carry costs $2t$ per bit")
    assert pages[2]["latex"]
    hits = (await fx.search("carry"))["results"]
    assert hits[0]["visual_pages"]


async def test_a_page_the_model_reads_nothing_on_stays_unread(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("ocr")
    fake_ai.ocr_text = "```markdown\n```"
    item = await fx.upload_ready("notes.pdf", make_notes_pdf(["handwritten", "annotated"]))
    # An empty answer is no reading of a handwritten page; on an annotated page it says the
    # page has nothing more than its text.
    assert item["ocr_skipped_pages"] == 1
    read = await fx.call("GET", f"/files/{item['id']}/document")
    assert [p["ocr_used"] for p in read["pages"]] == [False, True]
    assert read["pages"][1]["markdown"].startswith("Typed lecture line 0")


async def test_local_ocr_adds_only_what_it_is_sure_of_and_the_text_lacks(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.ai import local_ocr
    from semestra.modules.files import pipeline
    from semestra.modules.files.isolated import Recognized
    from semestra.parsing.render import OcrLine

    read: list[int] = []

    class Session:
        async def read(self, numbers: list[int], **limits: float):
            network_wait("local OCR")
            for index, number in enumerate(numbers):
                read.append(number)
                yield Recognized(
                    index,
                    [
                        # The typed line the text layer already has.
                        OcrLine("Typed lecture line 0 about logic gates", 0.99, (60, 70, 360, 84)),
                        OcrLine("carry = a AND b", 0.93, (420, 300, 540, 316)),
                        OcrLine("c@rr# 4ND", 0.31, (420, 400, 540, 416)),  # handwriting misread
                    ],
                    f"page-{number}",
                )

    @asynccontextmanager
    async def ocr_session(model: str, data: bytes, **options: Any):
        yield Session()

    monkeypatch.setattr(local_ocr, "available", lambda settings: True)
    monkeypatch.setattr(local_ocr, "downloaded", lambda model: True)
    monkeypatch.setattr(pipeline, "ocr_session", ocr_session)
    item = await fx.upload_ready("notes.pdf", make_notes_pdf(["typed", "handwritten", "annotated"]))
    assert read == [1, 2]
    assert item["ocr_skipped_pages"] == 0
    pages = (await fx.call("GET", f"/files/{item['id']}/document"))["pages"]
    # A handwritten page has no text layer to repeat: everything sure enough is its text.
    assert pages[1]["markdown"] == "Typed lecture line 0 about logic gates\ncarry = a AND b"
    assert pages[2]["markdown"].startswith("Typed lecture line 0")
    assert pages[2]["markdown"].endswith(
        "line 24 about logic gates and their timing\n\ncarry = a AND b"
    )
    assert not any(p["latex"] for p in pages)
    assert fake_ai.ocr_calls == 0


async def test_local_ocr_reads_again_only_pages_whose_images_changed(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.ai import local_ocr
    from semestra.modules.files import pipeline
    from semestra.modules.files.isolated import Recognized
    from semestra.parsing.render import OcrLine

    read: list[int] = []
    changed: set[int] = set()  # pages whose images differ from the first reading

    def digest(number: int) -> str:
        return f"page-{number}-{'new' if number in changed else 'old'}"

    class Session:
        async def digests(self, numbers: list[int], **limits: float) -> dict[int, str]:
            return {index: digest(number) for index, number in enumerate(numbers)}

        async def read(self, numbers: list[int], **limits: float):
            network_wait("local OCR")
            for index, number in enumerate(numbers):
                read.append(number)
                lines = [OcrLine(f"Scanned page {number}", 0.95, (0, 0, 10, 10))]
                yield Recognized(index, lines, digest(number))

    @asynccontextmanager
    async def ocr_session(model: str, data: bytes, **options: Any):
        yield Session()

    monkeypatch.setattr(local_ocr, "available", lambda settings: True)
    monkeypatch.setattr(local_ocr, "downloaded", lambda model: True)
    monkeypatch.setattr(pipeline, "ocr_session", ocr_session)
    scanned = make_pdf(["scan one", "scan two", "scan three"], scanned={0, 1, 2})
    item = await fx.upload_ready("scan.pdf", scanned)
    assert read == [0, 1, 2]

    read.clear()
    changed.add(1)
    await read_again_on_its_own(fx, item["id"])
    assert read == [1]
    pages = (await fx.call("GET", f"/files/{item['id']}/document"))["pages"]
    assert [p["markdown"] for p in pages] == [f"Scanned page {n}" for n in range(3)]
    assert fake_ai.ocr_calls == 0


async def test_local_ocr_that_fails_naming_page_images_reads_them_all_again(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.ai import local_ocr
    from semestra.modules.files import pipeline
    from semestra.modules.files.isolated import Recognized
    from semestra.parsing import ParseError
    from semestra.parsing.render import OcrLine

    read: list[int] = []
    sessions: list[str] = []
    naming_fails = False

    class Session:
        async def digests(self, numbers: list[int], **limits: float) -> dict[int, str]:
            if naming_fails:  # the child crashed or a page ran out of time
                raise ParseError("files.too_complex")
            return {index: f"page-{number}" for index, number in enumerate(numbers)}

        async def read(self, numbers: list[int], **limits: float):
            for index, number in enumerate(numbers):
                read.append(number)
                lines = [OcrLine(f"Scanned page {number}", 0.95, (0, 0, 10, 10))]
                yield Recognized(index, lines, f"page-{number}")

    @asynccontextmanager
    async def ocr_session(model: str, data: bytes, **options: Any):
        sessions.append(model)
        yield Session()

    monkeypatch.setattr(local_ocr, "available", lambda settings: True)
    monkeypatch.setattr(local_ocr, "downloaded", lambda model: True)
    monkeypatch.setattr(pipeline, "ocr_session", ocr_session)
    scanned = make_pdf(["scan one", "scan two"], scanned={0, 1})
    item = await fx.upload_ready("scan.pdf", scanned)
    read.clear()
    sessions.clear()

    naming_fails = True
    await read_again_on_its_own(fx, item["id"])
    # As if there were no earlier reading: a new child reads every page.
    assert read == [0, 1]
    assert len(sessions) == 2
    item = await fx.call("GET", f"/files/{item['id']}")
    assert item["doc_status"] == "ready"
    assert item["ocr_skipped_pages"] == 0
    pages = (await fx.call("GET", f"/files/{item['id']}/document"))["pages"]
    assert [p["markdown"] for p in pages] == ["Scanned page 0", "Scanned page 1"]


def _local(status: dict[str, Any], purpose: str = "ocr") -> dict[str, Any]:
    return next(entry for entry in status["local"] if entry["purpose"] == purpose)


async def test_local_ocr_reads_scanned_pages_without_a_model(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    from semestra.modules.ai import local_ocr
    from semestra.modules.files import pipeline
    from semestra.modules.files.isolated import Recognized
    from semestra.parsing.render import OcrLine

    pages: list[tuple[str, int]] = []
    fetched: list[str] = []

    class Session:
        def __init__(self, model: str) -> None:
            self.model = model

        async def read(self, numbers: list[int], **limits: float):
            network_wait("local OCR")
            for index, number in enumerate(numbers):
                pages.append((self.model, number))
                lines = ["Photosynthesis", "turns light into sugar"]
                yield Recognized(
                    index, [OcrLine(t, 0.95, (0, 0, 10, 10)) for t in lines], f"page-{number}"
                )

    @asynccontextmanager
    async def ocr_session(model: str, data: bytes, **options: Any):
        assert local_ocr.downloaded(model)
        yield Session(model)

    def fetch(parts: list[str], state: Any) -> None:
        state.total = 2_000_000 * len(parts)
        for part in parts:
            fetched.append(part)
            (state.staging / part).mkdir()
            (state.staging / part / "inference.onnx").write_bytes(b"0" * 2_000_000)

    monkeypatch.setenv("PADDLE_PDX_CACHE_HOME", str(tmp_path))
    monkeypatch.setattr(local_ocr, "DOWNLOAD_POLL_SECONDS", 0.01)
    monkeypatch.setattr("semestra.core.jobs.PROGRESS_THROTTLE_SECONDS", 0)
    monkeypatch.setattr(local_ocr, "_fetch_from_hugging_face", fetch)
    monkeypatch.setattr(local_ocr, "available", lambda settings: True)
    monkeypatch.setattr(pipeline, "ocr_session", ocr_session)

    # The first scanned file downloads the default model inside its own job.
    item = await fx.upload_ready("photo.png", make_png())
    assert item["ocr_skipped_pages"] == 0
    assert fetched == ["PP-OCRv6_medium_det_onnx", "PP-OCRv6_medium_rec_onnx"]
    assert [model for model, _ in pages] == ["PP-OCRv6_medium"]
    assert fake_ai.ocr_calls == 0
    assert (await fx.search("photosynthesis"))["results"][0]["item_id"] == item["id"]
    read = await fx.call("GET", f"/files/{item['id']}/document")
    assert [page["latex"] for page in read["pages"]] == [False]

    # Picking a smaller model does not download it; the settings row can, as a job of its own.
    body = {"purpose": "ocr", "provider_id": None, "model": "PP-OCRv6_small"}
    await fx.call("PUT", "/ai/assignments", json=body)
    status = await fx.call("GET", "/ai/status")
    assert _local(status)["downloaded"] == ["PP-OCRv6_medium"]
    assert _local(status)["download_job"] is None
    job_id = (await fx.call("POST", "/ai/local-models/download", json={"purpose": "ocr"}))["job_id"]
    assert _local(await fx.call("GET", "/ai/status"))["download_job"] == job_id
    await fx.run_jobs()
    job = await fx.call("GET", f"/jobs/{job_id}")
    assert (job["status"], job["step"], job["step_current"]) == ("succeeded", "downloading", 4)
    status = await fx.call("GET", "/ai/status")
    assert _local(status)["downloaded"] == ["PP-OCRv6_small", "PP-OCRv6_medium"]
    assert _local(status)["download_job"] is None
    assert (await fx.call("POST", "/ai/local-models/download", json={"purpose": "ocr"}))[
        "job_id"
    ] is None

    await fx.upload_ready("photo2.png", make_png("second"))
    assert pages[-1][0] == "PP-OCRv6_small"

    # Deleting a model frees its space; the next scan that needs it downloads it again.
    assert _local(await fx.call("GET", "/ai/status"))["sizes"] == {
        "PP-OCRv6_medium": 4_000_000,
        "PP-OCRv6_small": 4_000_000,
    }
    body = {"purpose": "ocr", "model": "PP-OCRv6_small"}
    await fx.call("POST", "/ai/local-models/delete", json=body)
    assert _local(await fx.call("GET", "/ai/status"))["downloaded"] == ["PP-OCRv6_medium"]
    await fx.call("POST", "/ai/local-models/delete", json=body, status=404)
    await fx.upload_ready("photo2b.png", make_png("second again"))
    assert fetched[-2:] == ["PP-OCRv6_small_det_onnx", "PP-OCRv6_small_rec_onnx"]
    assert len(fetched) == 6

    # With no model source reachable, the scanned pages are skipped and the job says why.
    def unreachable(*args: Any) -> None:
        raise OSError("offline")

    monkeypatch.setattr(local_ocr, "_fetch_from_hugging_face", unreachable)
    monkeypatch.setattr(local_ocr, "_fetch_from_mirrors", unreachable)
    body = {"purpose": "ocr", "model": "PP-OCRv6_small"}
    await fx.call("POST", "/ai/local-models/delete", json=body)
    job_id = (await fx.call("POST", "/ai/local-models/download", json={"purpose": "ocr"}))["job_id"]
    await fx.run_jobs()
    job = await fx.call("GET", f"/jobs/{job_id}")
    assert (job["status"], job["error_code"]) == ("failed", "ai.local_ocr_download_failed")
    # The OCR row keeps showing the failure (and a retry) after a reload.
    assert _local(await fx.call("GET", "/ai/status"))["download_job"] == job_id
    fake_ai.enabled.add("ocr")
    item = await fx.upload_ready("photo3.png", make_png("third"))
    assert item["ocr_skipped_pages"] == 1
    assert fake_ai.ocr_calls == 0

    # On Auto too: the local engine is the one Auto names here, and the other, which is here, is
    # not used in its place.
    monkeypatch.setattr(local_ocr, "default_model", lambda settings: "PP-OCRv6_small")
    await fx.call("PUT", "/ai/assignments", json={"purpose": "ocr", "provider_id": None})
    item = await fx.upload_ready("photo4.png", make_png("fourth"))
    assert item["ocr_skipped_pages"] == 1
    assert fake_ai.ocr_calls == 0


async def test_ocr_stops_when_the_key_is_rejected(fx: Fx, fake_ai: FakeAi, monkeypatch):
    from semestra.modules.files import pipeline

    monkeypatch.setattr(pipeline, "OCR_CONCURRENCY", 1)
    fake_ai.enabled.add("ocr")
    fake_ai.ocr_fail_calls = {1}
    fake_ai.ocr_fail_code = "ai.invalid_key"
    scanned = make_pdf([f"scan {n}" for n in range(10)], scanned=set(range(10)))
    item = await fx.upload_ready("scan.pdf", scanned)
    assert item["doc_status"] == "ready"
    assert item["ocr_skipped_pages"] == 10
    assert fake_ai.ocr_calls == 1  # not once per page


# --- listing, folders, links ------------------------------------------------------------------


async def test_folders_links_and_listing(fx: Fx):
    week1 = await fx.call(
        "POST", f"/courses/{fx.course_id}/folders", json={"name": "Week 1", "parent_id": None}
    )
    await fx.call(
        "POST",
        f"/courses/{fx.course_id}/folders",
        json={"name": "Week 1", "parent_id": None},
        status=409,
    )
    slides = await fx.upload("slides.pdf", make_pdf(["Intro"]), folder_id=week1["id"])
    link = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/file-links",
        json={"url": "piazza.com/class/aps105", "display_name": "Piazza"},
    )
    assert link["url"] == "https://piazza.com/class/aps105"
    assert link["doc_status"] == "none"
    await fx.call(
        "POST",
        f"/courses/{fx.course_id}/file-links",
        json={"url": "javascript:alert(1)", "display_name": "x"},
        status=422,
    )

    root = await fx.call("GET", f"/courses/{fx.course_id}/files")
    assert [i["display_name"] for i in root["items"]] == ["Piazza"]
    assert root["folders"][0]["item_count"] == 1
    inside = await fx.call(
        "GET", f"/courses/{fx.course_id}/files", params={"folder_id": week1["id"]}
    )
    assert [i["id"] for i in inside["items"]] == [slides["id"]]
    everything = await fx.call(
        "GET", f"/courses/{fx.course_id}/files", params={"recursive": True, "sort": "name"}
    )
    assert [i["display_name"] for i in everything["items"]] == ["Piazza", "slides.pdf"]

    # A file found by name says which folder it is in, to open it there.
    found = await fx.call(
        "GET", f"/programs/{fx.program_id}/file-names", params={"query": "slides"}
    )
    assert [i["folder_id"] for i in found["items"]] == [week1["id"]]

    renamed = await fx.call(
        "PATCH",
        f"/files/{slides['id']}",
        json={"display_name": "Lecture 1.pdf", "folder_id": None, "pinned": True},
    )
    assert renamed["display_name"] == "Lecture 1.pdf"
    assert renamed["folder_id"] is None
    pinned = await fx.call("GET", f"/programs/{fx.program_id}/pinned-files")
    assert [i["id"] for i in pinned["items"]] == [slides["id"]]
    # The `@` menu finds files (not links) by name.
    found = await fx.call(
        "GET", f"/programs/{fx.program_id}/file-names", params={"query": "LECT", "limit": 5}
    )
    assert [i["id"] for i in found["items"]] == [slides["id"]]
    found = await fx.call("GET", f"/programs/{fx.program_id}/file-names", params={"query": "%"})
    assert found["items"] == []

    await fx.call("DELETE", f"/folders/{week1['id']}")
    assert (await fx.call("GET", f"/courses/{fx.course_id}/files"))["folders"] == []


async def test_folder_depth_and_non_empty_delete(fx: Fx):
    parent = None
    for depth in range(3):
        folder = await fx.call(
            "POST",
            f"/courses/{fx.course_id}/folders",
            json={"name": f"L{depth}", "parent_id": parent},
        )
        parent = folder["id"]
    too_deep = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/folders",
        json={"name": "L3", "parent_id": parent},
        status=422,
    )
    assert too_deep["error"]["code"] == "files.folder_depth"

    await fx.upload("a.txt", b"hello", folder_id=parent)
    top = (await fx.call("GET", f"/courses/{fx.course_id}/files"))["folders"]
    root_id = next(f["id"] for f in top if f["parent_id"] is None)
    refused = await fx.call("DELETE", f"/folders/{root_id}", status=409)
    assert refused["error"]["code"] == "files.folder_not_empty"
    await fx.call("DELETE", f"/folders/{root_id}", params={"recursive": True})
    left = await fx.call("GET", f"/courses/{fx.course_id}/files", params={"recursive": True})
    assert left == {"folders": [], "items": [], "next_cursor": None}


async def test_moving_and_deleting_several_is_all_or_nothing(fx: Fx):
    async def folder(name: str, parent_id: str | None = None) -> str:
        made = await fx.call(
            "POST", f"/courses/{fx.course_id}/folders", json={"name": name, "parent_id": parent_id}
        )
        return made["id"]

    target = await folder("Target")
    await folder("Notes", target)
    notes, week1 = await folder("Notes"), await folder("Week 1")
    a = await fx.upload("a.txt", b"a")
    b = await fx.upload("b.txt", b"b", folder_id=week1)

    # "Notes" is already taken in Target: nothing moves, not even the files.
    taken = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/files:move",
        json={"item_ids": [a["id"]], "folder_ids": [week1, notes], "to_folder_id": target},
        status=409,
    )
    assert taken["error"]["code"] == "files.folder_name_taken"
    listing = await fx.call("GET", f"/courses/{fx.course_id}/files", params={"recursive": True})
    assert {i["id"]: i["folder_id"] for i in listing["items"]} == {a["id"]: None, b["id"]: week1}

    moved = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/files:move",
        json={"item_ids": [a["id"]], "folder_ids": [week1], "to_folder_id": target},
    )
    assert moved == {"moved": 2}

    # A chosen folder takes what is in it, even when that was chosen too; an unknown id stops it.
    await fx.call(
        "POST",
        f"/courses/{fx.course_id}/files:delete",
        json={"item_ids": [b["id"], "missing"], "folder_ids": [week1]},
        status=404,
    )
    await fx.call(
        "POST",
        f"/courses/{fx.course_id}/files:delete",
        json={"item_ids": [a["id"], b["id"]], "folder_ids": [week1]},
    )
    left = await fx.call("GET", f"/courses/{fx.course_id}/files", params={"recursive": True})
    assert left["items"] == []
    assert sorted(f["name"] for f in left["folders"]) == ["Notes", "Notes", "Target"]


# --- content download ---------------------------------------------------------------------------


async def test_content_headers_and_ranges(fx: Fx):
    pdf = make_pdf(["hello"])
    item = await fx.upload("Lecture 1 讲义.pdf", pdf)

    r = await fx.client.get(f"/files/{item['id']}/content", params={"disposition": "inline"})
    assert r.status_code == 200
    assert r.content == pdf
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["content-disposition"].startswith("inline;")
    assert (
        "filename*=UTF-8''Lecture%201%20%E8%AE%B2%E4%B9%89.pdf" in r.headers["content-disposition"]
    )
    assert r.headers["x-content-type-options"] == "nosniff"
    # The browser's PDF viewer does not run in a sandboxed document.
    assert "content-security-policy" not in r.headers
    assert r.headers["accept-ranges"] == "bytes"
    cached = await fx.client.get(
        f"/files/{item['id']}/content", headers={"If-None-Match": r.headers["etag"]}
    )
    assert cached.status_code == 304
    assert cached.content == b""

    part = await fx.client.get(f"/files/{item['id']}/content", headers={"Range": "bytes=0-9"})
    assert part.status_code == 206
    assert part.content == pdf[:10]
    assert part.headers["content-range"] == f"bytes 0-9/{len(pdf)}"
    bad = await fx.client.get(
        f"/files/{item['id']}/content", headers={"Range": f"bytes={len(pdf) + 5}-"}
    )
    assert bad.status_code == 416
    empty_suffix = await fx.client.get(
        f"/files/{item['id']}/content", headers={"Range": "bytes=-0"}
    )
    assert empty_suffix.status_code == 416

    html = await fx.upload("page.html", b"<html><script>alert(1)</script></html>")
    served = await fx.client.get(f"/files/{html['id']}/content", params={"disposition": "inline"})
    assert served.headers["content-disposition"].startswith("attachment;")
    assert "sandbox" in served.headers["content-security-policy"]


# --- search ----------------------------------------------------------------------------------


async def test_keyword_search_finds_codes_and_chinese(fx: Fx):
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))

    result = await fx.search("midterm percent")
    assert result["mode_used"] == "keyword"
    hit = result["results"][0]
    assert hit["item_id"] == item["id"]
    assert hit["page_from"] == 2
    assert "<mark>midterm</mark>" in hit["snippet"]
    assert hit["citation_id"] == f"{item['id']}:p2-2"
    # The assistant turns `[[cite:<id>]]` into a badge from this list (M12 §6.1).
    cite = result["citations"][0]
    assert cite["id"] == hit["citation_id"]
    assert cite["title"] == "syllabus.pdf"
    assert "<mark>" not in cite["snippet"]
    assert "midterm" in cite["snippet"]

    assert (await fx.search("APS105"))["results"][0]["page_from"] == 1
    chinese = (await fx.search("考试时间"))["results"]
    assert chinese[0]["page_from"] == 3
    assert "<mark>考试时间</mark>" in chinese[0]["snippet"]
    # Words of any length are in the index, Chinese ones too. A passage needs more than a third
    # of the query's words: one of four is not a match, or every question would list everything.
    assert (await fx.search("地点"))["results"][0]["page_from"] == 3
    assert (await fx.search("地点 无关"))["results"][0]["page_from"] == 3
    assert (await fx.search("midterm parking permit refund"))["results"] == []
    # Only the English words count when there are some: Chinese around an English term is a
    # question about English material, where the Chinese never matches.
    mixed = (await fx.search("midterm 占多少分 什么时候考 在哪里"))["results"]
    assert mixed[0]["page_from"] == 2
    assert (await fx.search("nothing-like-this"))["results"] == []
    # Whole words, compared by their stem: "exams" finds "exam", "fund" is not "Fundamentals".
    exams = (await fx.search("exams"))["results"]
    assert exams[0]["page_from"] == 2
    assert "<mark>exam</mark>" in exams[0]["snippet"]
    assert (await fx.search("fund"))["results"] == []


async def test_search_scope_and_pending(fx: Fx):
    await fx.upload_ready("a.docx", make_docx([("Normal", "shared keyword alpha")]))
    other = await fx.new_course("Calculus", code="MAT186")
    await fx.upload("b.docx", make_docx([("Normal", "shared keyword beta")]), course_id=other)

    pending = await fx.search("shared keyword")
    assert len(pending["results"]) == 1
    assert [p["display_name"] for p in pending["pending_items"]] == ["b.docx"]

    await fx.run_jobs()
    both = await fx.search("shared keyword")
    assert {h["course_id"] for h in both["results"]} == {fx.course_id, other}
    scoped = await fx.search("shared keyword", course_ids=[other])
    assert {h["course_id"] for h in scoped["results"]} == {other}
    assert (await fx.search("shared keyword", top_k=1))["results"].__len__() == 1


async def test_an_agent_gets_the_first_files_a_search_missed_and_how_many(fx: Fx):
    # While a term's files are processed, naming them all took 54,000 characters of one answer.
    for n in range(search.NAMED_FILES + 2):
        await fx.upload(f"{n}.docx", make_docx([("Normal", f"alpha {n}")]))
    whole = await fx.search("alpha")
    assert len(whole["pending_items"]) == whole["pending_count"] == search.NAMED_FILES + 2
    me = await fx.call("GET", "/account/me")
    async with system_ctx(fx.app.state, me["id"]) as ctx:
        args = {"program_id": fx.program_id, "query": "alpha"}
        found = cast(
            dict[str, Any], await registry.invoke(ctx, "files.document.search", args, "mcp")
        )
    assert len(found["pending_items"]) == search.NAMED_FILES
    assert found["pending_count"] == search.NAMED_FILES + 2


async def test_search_reports_wrong_courses_and_unreadable_files(fx: Fx):
    await fx.upload_ready("a.docx", make_docx([("Normal", "shared keyword alpha")]))
    await fx.upload_ready("broken.pdf", b"%PDF-1.7 this is not really a pdf")
    result = await fx.search("shared keyword")
    [unreadable] = result["unreadable_items"]
    assert unreadable["display_name"] == "broken.pdf"
    assert unreadable["doc_error_code"] == "files.parse_failed"

    # A mistyped id, or a course of another term, is an error, not an empty result.
    error = await fx.call(
        "POST",
        f"/programs/{fx.program_id}/files:search",
        json={"query": "shared", "course_ids": [fx.course_id, "nope"]},
        status=422,
    )
    assert error["error"]["params"]["errors"] == [
        {"loc": ["course_ids"], "code": "not_in_scope", "ids": ["nope"]}
    ]


async def test_search_within_a_folder_covers_its_subfolders(fx: Fx):
    folder = f"/courses/{fx.course_id}/folders"
    week = await fx.call("POST", folder, json={"name": "Week 1", "parent_id": None})
    inner = await fx.call("POST", folder, json={"name": "Slides", "parent_id": week["id"]})
    other = await fx.call("POST", folder, json={"name": "Week 2", "parent_id": None})
    await fx.upload_ready("top.docx", make_docx([("Normal", "shared keyword top")]))
    await fx.upload_ready(
        "in.docx", make_docx([("Normal", "shared keyword in")]), folder_id=week["id"]
    )
    await fx.upload_ready(
        "deep.docx", make_docx([("Normal", "shared keyword deep")]), folder_id=inner["id"]
    )

    found = await fx.search("shared keyword", folder_id=week["id"])
    assert {h["display_name"] for h in found["results"]} == {"in.docx", "deep.docx"}
    assert (await fx.search("shared keyword", folder_id=other["id"]))["results"] == []

    # Like a course, a folder outside the searched courses is an error.
    course = await fx.new_course("Calculus", code="MAT186")
    error = await fx.call(
        "POST",
        f"/programs/{fx.program_id}/files:search",
        json={"query": "shared", "course_ids": [course], "folder_id": week["id"]},
        status=422,
    )
    assert error["error"]["params"]["errors"] == [
        {"loc": ["folder_id"], "code": "not_in_scope", "ids": [week["id"]]}
    ]


async def test_agent_reads_stop_at_a_page_boundary_and_carry_citations(
    fx: Fx, monkeypatch: pytest.MonkeyPatch
):
    from semestra.core.capability import registry
    from semestra.core.context import system_ctx
    from semestra.modules.agent.tools import serialize
    from semestra.modules.files import documents

    budget = 1500
    monkeypatch.setattr(documents, "READ_RESULT_BUDGET", budget)
    # About 600 characters of markdown and 200 of snippet each: one page per read.
    long_page = "\n".join(["word " * 10] * 12)
    item = await fx.upload_ready("long.pdf", make_pdf([long_page] * 4))
    full = await fx.call("GET", f"/files/{item['id']}/document")
    assert len(full["pages"]) == 4  # the app reads its whole window
    assert full["citations"][3]["id"] == f"{item['id']}:p4-4"

    async with system_ctx(fx.app.state, fx.user.id) as ctx:
        out = await registry.invoke(ctx, "files.document.read", {"item_id": item["id"]}, "agent")
    assert isinstance(out, dict)  # agent output is trimmed JSON
    assert len(out["pages"]) == 1
    assert len(serialize(out)) <= budget
    assert out["next_page"] == 2
    assert [c["id"] for c in out["citations"]] == [p["citation_id"] for p in out["pages"]]

    await fx.call(
        "GET",
        f"/files/{item['id']}/document",
        params={"page_from": 3, "page_to": 2},
        status=422,
    )


async def test_agent_reads_of_many_short_pages_fit_one_result(fx: Fx):
    """Citations add a snippet per page: the budget counts them, not just the markdown."""
    from semestra.core.capability import registry
    from semestra.core.context import system_ctx
    from semestra.modules.agent.tools import RESULT_LIMIT, serialize

    page = "\n".join([f"line {n} of a short slide" for n in range(6)])
    item = await fx.upload_ready("slides.pdf", make_pdf([page] * 30))
    async with system_ctx(fx.app.state, fx.user.id) as ctx:
        out = await registry.invoke(ctx, "files.document.read", {"item_id": item["id"]}, "agent")
    assert isinstance(out, dict)
    assert len(serialize(out)) <= RESULT_LIMIT
    assert out["next_page"] is not None
    assert out["next_page"] == out["pages"][-1]["page_no"] + 1


async def test_other_users_files_are_invisible(fx: Fx, make_user: MakeUser, login_as: LoginAs):
    item = await fx.upload_ready("private.docx", make_docx([("Normal", "secret plan")]))
    intruder = await make_user(email="intruder@example.com")
    await login_as(fx.client, intruder)
    for method, url in [
        ("GET", f"/files/{item['id']}"),
        ("GET", f"/files/{item['id']}/content"),
        ("GET", f"/files/{item['id']}/document"),
        ("DELETE", f"/files/{item['id']}"),
        ("GET", f"/courses/{fx.course_id}/files"),
    ]:
        r = await fx.client.request(method, url)
        assert r.status_code == 404, (method, url, r.text)
    await fx.call(
        "POST", f"/programs/{fx.program_id}/files:search", json={"query": "secret"}, status=404
    )


async def test_semantic_and_hybrid_search_with_embeddings(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("embedding")
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    assert fake_ai.embed_calls
    assert (await fx.call("GET", "/files-usage"))["vector_files"] == 1

    semantic = await fx.search("grading midterm", mode="semantic")
    assert semantic["mode_used"] == "semantic"
    assert semantic["results"][0]["item_id"] == item["id"]
    hybrid = await fx.search("midterm exam", mode="hybrid")
    assert hybrid["mode_used"] == "hybrid"
    assert hybrid["results"][0]["page_from"] == 2

    fake_ai.enabled.clear()
    fallback = await fx.search("midterm exam", mode="hybrid")
    assert fallback["mode_used"] == "keyword"


async def test_keyword_matches_are_counted_before_the_best_are_kept(
    fx: Fx, monkeypatch: pytest.MonkeyPatch
):
    """Passages with one word of the query, however often, don't crowd out the one passage that
    has them all."""
    monkeypatch.setattr("semestra.modules.files.search.KEYWORD_LIMIT", 3)
    for n, word in enumerate(["Fourier", "Transform", "Series"] * 3):
        await fx.upload_ready(f"drill{n}.pdf", make_pdf([f"{word}, {word.lower()} and more."]))
    page = FILLER + "\nThe Fourier transform of a periodic series.\n" + FILLER
    await fx.upload_ready("signals.pdf", make_pdf([page]))
    found = (await fx.search("fourier transform series", mode="keyword"))["results"]
    assert [hit["display_name"] for hit in found] == ["signals.pdf"]


async def test_unrelated_texts_are_left_out_for_a_model_that_can_tell(fx: Fx, fake_ai: FakeAi):
    from semestra.core.events import Event, events

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("notes.pdf", make_pdf(["Photosynthesis chlorophyll"]))
    # No word in common with the notes (and none in the fake vectors' buckets either).
    assert (await fx.search("parking refund", mode="semantic"))["results"]  # nearest, however far

    fake_ai.model = "qwen3-embedding:0.6b"  # its distances say what is unrelated
    await events.dispatch(
        fx.app.state, Event("ai.assignment.updated", {"purpose": "embedding"}, fx.user.id)
    )
    await fx.run_jobs()
    assert (await fx.search("parking refund", mode="semantic"))["results"] == []
    assert (await fx.search("chlorophyll", mode="semantic"))["results"]


async def test_reading_a_file_again_reuses_vectors_of_unchanged_chunks(fx: Fx, fake_ai: FakeAi):
    from semestra.core.context import system_ctx
    from semestra.modules.files import service

    async def read_again_on_its_own() -> None:  # as when a newer reader came out
        async with system_ctx(fx.app.state, fx.user.id) as ctx:
            await ctx.run(
                lambda c: service.request_reads(c, [service.get_item(c, item["id"])], "upgrade")
            )
            await ctx.commit()
        await fx.run_jobs()

    def embedded() -> list[str]:
        return sorted(text for call in fake_ai.embed_calls for text in call)

    fake_ai.enabled.add("embedding")
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    first = embedded()

    fake_ai.embed_calls.clear()
    await read_again_on_its_own()
    assert fake_ai.embed_calls == []  # same text, same model: every vector is taken over
    semantic = await fx.search("grading midterm", mode="semantic")
    assert semantic["results"][0]["item_id"] == item["id"]

    # Asking for it is how to get every vector afresh (a model's weights can change under the
    # same name).
    fake_ai.embed_calls.clear()
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    assert embedded() == first

    # Another model writes other vectors: everything is embedded again.
    fake_ai.model = "embed-2"
    fake_ai.embed_calls.clear()
    await read_again_on_its_own()
    assert embedded() == first


async def test_a_fresh_reading_asked_for_while_one_runs_stays_fresh(fx: Fx):
    from sqlalchemy import select, update

    from semestra.core.context import system_ctx
    from semestra.core.jobs import CoreJob
    from semestra.modules.files import service

    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))

    async def request(by: service.Reader) -> None:
        async with system_ctx(fx.app.state, fx.user.id) as ctx:
            await ctx.run(lambda c: service.request_reads(c, [service.get_item(c, item["id"])], by))
            await ctx.commit()

    await request("user")
    with direct_session(fx.app) as db:  # its worker has taken it
        db.execute(update(CoreJob).where(CoreJob.subject_id == item["id"]).values(status="running"))
        db.commit()
    await request("user")  # asked again while it runs: it runs once more, afresh
    await request("upgrade")  # a read on its own meanwhile does not make that one lesser
    with direct_session(fx.app) as db:
        job = db.scalar(
            select(CoreJob).where(CoreJob.subject_id == item["id"], CoreJob.dedupe_key.is_not(None))
        )
    assert job is not None
    assert job.next_payload is not None
    assert job.next_payload["fresh"] is True


async def test_a_reread_of_a_file_not_read_yet_follows_its_course(fx: Fx):
    """A reader that changed asks for files read before (`upgrade`); one not read yet (still
    queued, or failed) is read as its course's `auto_index` says, as an upload would be."""
    from semestra.core.context import system_ctx
    from semestra.modules.files import service

    item = await fx.upload("notes.txt", b"week 1")
    assert item["doc_status"] == "pending"
    async with system_ctx(fx.app.state, fx.user.id) as ctx:
        await ctx.run(
            lambda c: service.request_reads(c, [service.get_item(c, item["id"])], "upgrade")
        )
        await ctx.commit()
    assert (await fx.call("GET", f"/files/{item['id']}"))["doc_status"] == "pending"


async def test_semantic_search_within_files_and_repeated_queries(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.files import search

    fake_ai.enabled.add("embedding")
    syllabus = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    notes = await fx.upload_ready("notes.docx", make_docx([("Normal", "Recursion basics")]))
    monkeypatch.setattr(search, "MAX_K", 1)  # the course-wide nearest chunk is the syllabus
    within = await fx.search("grading midterm", mode="semantic", item_ids=[notes["id"]])
    assert within["mode_used"] == "semantic"
    assert [h["item_id"] for h in within["results"]] == [notes["id"]]
    assert syllabus["id"] != notes["id"]

    fake_ai.embed_calls.clear()
    await fx.search("grading midterm", mode="semantic")
    await fx.search("grading midterm", mode="semantic")
    assert fake_ai.embed_calls == []  # the query was embedded by the first search


async def test_a_query_the_search_stopped_waiting_for_is_kept(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    import asyncio

    from semestra.modules import ai
    from semestra.modules.files import embeddings

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    embed, ready, queries = ai.embed, asyncio.Event(), []

    async def slow_query(ctx: Any, texts: list[str], **options: Any) -> Any:
        if options.get("query"):
            queries.append(texts)
            await ready.wait()  # a local model still loading, say
        return await embed(ctx, texts, **options)

    monkeypatch.setattr(ai, "embed", slow_query)
    monkeypatch.setattr(embeddings, "QUERY_SECONDS", 0.05)
    first = await fx.search("grading midterm", mode="semantic")
    again = await fx.search("grading midterm", mode="semantic")
    assert (first["mode_used"], again["mode_used"]) == ("keyword", "keyword")
    ready.set()
    for _ in range(100):
        await asyncio.sleep(0.01)
        if (await fx.search("grading midterm", mode="semantic"))["mode_used"] == "semantic":
            break
    else:
        raise AssertionError("the query's vector never arrived")
    assert len(queries) == 1  # embedded once, by the first search


async def test_search_rebuilds_vectors_left_in_an_old_space(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("embedding")
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    # The model is now called differently (e.g. with prefixes after an update): a new space.
    fake_ai.model = "fake-embed+prefixed"
    first = await fx.search("grading midterm", mode="semantic")
    assert first["mode_used"] == "keyword"
    await fx.run_jobs()
    again = await fx.search("grading midterm", mode="semantic")
    assert again["mode_used"] == "semantic"
    assert again["results"]


async def test_search_stops_rebuilding_a_document_that_keeps_failing(fx: Fx, fake_ai: FakeAi):
    from sqlalchemy import func, select

    from semestra.core.jobs import CoreJob
    from semestra.modules.files import pipeline

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    fake_ai.model = "fake-embed+prefixed"
    fake_ai.fail_embedding_on = "midterm"  # the document; the query still embeds
    for _ in range(pipeline.VECTOR_RETRIES + 2):
        await fx.search("photosynthesis", mode="semantic")
        await fx.run_jobs()
    with direct_session(fx.app) as db:
        rebuilds = db.scalar(select(func.count()).where(CoreJob.kind == "files.reindex_vectors"))
    assert rebuilds == pipeline.VECTOR_RETRIES


async def test_embedding_failure_keeps_keyword_search_and_is_retried(
    fx: Fx, fake_ai: FakeAi, monkeypatch: pytest.MonkeyPatch
):
    from semestra.core.jobs import run_periodic
    from semestra.modules.files import pipeline
    from semestra.modules.files.vectors import get_vector_store

    monkeypatch.setattr(pipeline, "BATCH_SIZE", 1)
    fake_ai.enabled.add("embedding")

    def fail_after_first(fake: FakeAi) -> None:
        fake.fail_embedding = True

    fake_ai.after_embed = fail_after_first
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    assert item["doc_status"] == "ready"
    assert (await fx.search("midterm"))["results"]
    store = get_vector_store()
    async with system_ctx(fx.app.state) as vctx:
        # The batch stored before the failure is not left behind.
        counts = await vctx.run(lambda c: [store.count(c.db, s) for s in store.spaces(c.db)])
        assert counts in ([], [0])

    fake_ai.fail_embedding, fake_ai.after_embed = False, None
    await run_periodic(fx.app.state, "files.retry_vectors")
    await fx.run_jobs()
    assert (await fx.search("grading midterm", mode="semantic"))["mode_used"] == "semantic"
    fake_ai.embed_calls.clear()
    await run_periodic(fx.app.state, "files.retry_vectors")
    await fx.run_jobs()
    assert fake_ai.embed_calls == []  # nothing is missing any more


async def test_rebuilding_vectors_waits_out_the_monthly_ai_limit(fx: Fx, fake_ai: FakeAi):
    """Rebuilding the index at the user's AI usage limit stops without
    counting it against the documents, and the periodic retry finishes it once the limit allows."""
    from semestra.core.jobs import run_periodic
    from semestra.modules.files import pipeline

    fake_ai.enabled.add("embedding")
    fake_ai.fail_embedding = True
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    fake_ai.fail_embedding, fake_ai.paused = False, True
    for _ in range(pipeline.VECTOR_RETRIES + 1):
        await run_periodic(fx.app.state, "files.retry_vectors")
        await fx.run_jobs()
    assert fake_ai.embed_calls == []

    fake_ai.paused = False  # a new month, or a higher limit
    await run_periodic(fx.app.state, "files.retry_vectors")
    await fx.run_jobs()
    assert (await fx.search("grading midterm", mode="semantic"))["mode_used"] == "semantic"


async def test_an_upload_at_the_monthly_ai_limit_gets_its_vectors_once_it_lifts(
    fx: Fx, fake_ai: FakeAi
):
    from semestra.core.jobs import run_periodic

    fake_ai.enabled.add("embedding")
    fake_ai.paused = True
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    # Searchable by keyword meanwhile, and both the file and the search say what waits.
    assert item["doc_status"] == "ready"
    assert item["vectors_paused"] is True
    assert fake_ai.embed_calls == []
    found = await fx.search("grading midterm")
    assert (found["mode_used"], found["usage_limited"]) == ("keyword", True)
    assert found["results"]
    fake_ai.paused = False
    await run_periodic(fx.app.state, "files.retry_vectors")
    await fx.run_jobs()
    found = await fx.search("grading midterm", mode="semantic")
    assert (found["mode_used"], found["usage_limited"]) == ("semantic", False)
    assert (await fx.call("GET", f"/files/{item['id']}"))["vectors_paused"] is False


async def test_a_document_that_keeps_failing_to_embed_stops_being_retried(fx: Fx, fake_ai: FakeAi):
    from semestra.core.jobs import run_periodic
    from semestra.modules.files import pipeline

    fake_ai.enabled.add("embedding")
    fake_ai.fail_embedding_on = "midterm"
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    for _ in range(pipeline.VECTOR_RETRIES + 2):
        fake_ai.embed_calls.clear()
        await run_periodic(fx.app.state, "files.retry_vectors")
        await fx.run_jobs()
    assert fake_ai.embed_calls == []  # given up after VECTOR_RETRIES failed retries
    # Reprocessing the file (or a new embedding model) tries again.
    fake_ai.fail_embedding_on = None
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    assert (await fx.search("grading midterm", mode="semantic"))["mode_used"] == "semantic"


async def test_one_document_failing_to_embed_does_not_hold_up_the_others(fx: Fx, fake_ai: FakeAi):
    from semestra.core.jobs import run_periodic
    from semestra.modules.files.models import FilesIndexState

    fake_ai.enabled.add("embedding")
    fake_ai.fail_embedding = True  # the provider was down while both were processed
    bad = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    good = await fx.upload_ready("notes.pdf", make_pdf(["Photosynthesis in plant cells"]))
    fake_ai.fail_embedding, fake_ai.fail_embedding_on = False, "midterm"
    await run_periodic(fx.app.state, "files.retry_vectors")
    await fx.run_jobs()
    with direct_session(fx.app) as db:
        good_state = db.get(FilesIndexState, good["id"])
        bad_state = db.get(FilesIndexState, bad["id"])
    assert good_state is not None
    assert bad_state is not None
    assert good_state.vector_document_id is not None  # embedded in the same run
    assert bad_state.vector_document_id is None
    assert bad_state.vector_failures == 1


async def test_changing_embedding_model_reindexes(fx: Fx, fake_ai: FakeAi):
    from semestra.modules.files.vectors import get_vector_store

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    store = get_vector_store()
    async with system_ctx(fx.app.state) as vctx:
        before = await vctx.run(lambda c: store.spaces(c.db))
    assert len(before) == 1

    fake_ai.model = "embed-2"
    from semestra.core.events import Event, events

    await events.dispatch(
        fx.app.state,
        Event("ai.assignment.updated", {"purpose": "embedding"}, fx.user.id),
    )
    await fx.run_jobs()
    async with system_ctx(fx.app.state) as vctx:
        after = await vctx.run(lambda c: store.spaces(c.db))
    assert len(after) == 1
    assert after != before
    assert (await fx.search("grading midterm", mode="semantic"))["mode_used"] == "semantic"


async def test_a_local_embedding_model_still_to_download_is_fetched_and_then_adds_vectors(
    fx: Fx, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    """Reading a file does not wait for the model: the file is read and searchable by keyword,
    the model downloads in its own job, and its vectors are added once it is here."""
    from semestra.modules.ai import local_download, local_embedding
    from semestra.modules.ai.engine import Engine, builds

    embedded: list[tuple[bool, list[str]]] = []
    program = tmp_path / "llama-server"

    async def embed(self: Engine, *args: Any, query: bool) -> list[list[float]]:
        network_wait("local embedding")
        embedded.append((query, args[-1]))
        return [[1.0, 0.0, 0.0] for _ in args[-1]]

    monkeypatch.setattr(local_embedding, "available", lambda settings: True)
    monkeypatch.setattr(local_embedding, "models_dir", lambda settings: tmp_path)
    monkeypatch.setattr(local_embedding, "DOWNLOAD_POLL_SECONDS", 0.01)
    monkeypatch.setattr(builds, "program", lambda settings: program)
    monkeypatch.setattr(builds, "fetch", lambda settings, state: program.touch())
    monkeypatch.setattr(local_download, "fetch_file", lambda file, into: into.touch())
    monkeypatch.setattr(Engine, "embed", embed)

    item = await fx.upload_ready("notes.docx", make_docx([("p", "Photosynthesis needs light")]))
    assert (item["doc_status"], item["doc_error_code"]) == ("ready", None)
    assert local_embedding.downloaded(fx.app.state.settings, "multilingual-e5-small")
    passages = [t for query, texts in embedded if not query for t in texts]
    assert any("Photosynthesis" in t for t in passages)
    found = await fx.search("photosynthesis", mode="semantic")
    assert found["mode_used"] == "semantic"
    assert found["results"][0]["item_id"] == item["id"]


# --- quota, delete, cascade ----------------------------------------------------------------------


async def test_deleting_many_chunks_leaves_the_text_index_in_one_statement(fx: Fx):
    """In batches, each one made FTS5 merge its index: a Program with 21,000 chunks held the write
    lock for 7 s and other saves failed."""
    item = await fx.upload_ready("notes.pdf", make_pdf([FILLER]))
    with direct_session(fx.app) as db:
        document = db.scalars(select(FilesDocument)).one()
        chunk = Chunk(100, 1, 1, [], "filler", 1, "hash")
        indexing.insert_chunks(
            db,
            user_id=document.user_id,
            document_id=document.id,
            item_id=item["id"],
            course_id=fx.course_id,
            chunks=[replace(chunk, chunk_no=100 + n) for n in range(1100)],
        )
        db.commit()
    deletes: list[str] = []

    def record(conn: Any, cursor: Any, statement: str, *_: Any) -> None:
        if statement.startswith("DELETE FROM files_chunks_fts"):
            deletes.append(statement)

    event.listen(fx.app.state.engine, "before_cursor_execute", record)
    try:
        await fx.call("DELETE", f"/courses/{fx.course_id}")
    finally:
        event.remove(fx.app.state.engine, "before_cursor_execute", record)
    assert len(deletes) == 1
    with direct_session(fx.app) as db:
        assert db.scalar(text("SELECT count(*) FROM files_chunks_fts")) == 0


async def test_quota_and_size_limits_leave_no_orphans(fx: Fx, settings: Settings):
    settings.files_max_upload_bytes = 1000
    too_big = await fx.upload("big.txt", b"x" * 1001, status=413)
    assert too_big["error"]["code"] == "files.too_large"
    assert too_big["error"]["params"]["max"] == 1000

    settings.files_max_upload_bytes = 10_000_000
    settings.user_storage_quota_bytes = 50
    over = await fx.upload("full.txt", b"x" * 60, status=413)
    assert over["error"]["code"] == "common.quota_exceeded"
    assert not [k for k in await storage_keys(fx) if "/files/" in k]
    listing = await fx.call("GET", f"/courses/{fx.course_id}/files")
    assert listing["items"] == []

    usage = await fx.call("GET", "/files-usage")
    assert usage["quota_bytes"] == 50
    assert usage["files_bytes"] == 0


async def test_quota_counts_the_files_before_in_one_upload(fx: Fx, settings: Settings):
    """The storage used is read once per upload (M07 §2.2): each file still has only what the
    files before it in the request left."""
    used = (await fx.call("GET", "/storage/usage"))["used_bytes"]  # other modules may use some
    settings.user_storage_quota_bytes = used + 50

    async def upload(*sizes: int) -> Any:
        files = [("files", (f"{k}.txt", b"x" * n, "text/plain")) for k, n in enumerate(sizes)]
        r = await fx.client.post(f"/courses/{fx.course_id}/files", files=files)
        return r.status_code, r.json()

    status, over = await upload(20, 20, 20)
    assert status == 413
    assert over["error"]["code"] == "common.quota_exceeded"
    assert (over["error"]["params"]["used"], over["error"]["params"]["quota"]) == (used, used + 50)
    assert not [k for k in await storage_keys(fx) if "/files/" in k]
    status, done = await upload(20, 20)
    assert status == 200
    assert len(done["items"]) == 2


async def test_usage_breakdown_by_course_and_type(fx: Fx):
    pdf = await fx.upload("syllabus.pdf", make_pdf(SYLLABUS))
    png = await fx.upload("scan.png", make_png())
    other = await fx.new_course("Calculus", code="MAT137", alias="Calc")
    notes = await fx.upload("notes.txt", b"x" * 10, course_id=other)
    await fx.call("POST", f"/courses/{other}/file-links", json={"url": "https://example.com"})

    breakdown = await fx.call("GET", "/files-usage/breakdown")
    assert [(c["name"], c["files"], c["bytes"]) for c in breakdown["by_course"]] == [
        ("APS105", 2, pdf["size_bytes"] + png["size_bytes"]),
        ("Calc", 1, 10),
    ]
    assert breakdown["by_course"][0]["color"].startswith("subject-")
    assert {t["type"]: (t["files"], t["bytes"]) for t in breakdown["by_type"]} == {
        "pdf": (1, pdf["size_bytes"]),
        "image": (1, png["size_bytes"]),
        "text": (1, notes["size_bytes"]),
    }


async def test_delete_removes_bytes_index_and_page_images(fx: Fx):
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    assert any(item["id"] in k for k in await storage_keys(fx))
    usage = await fx.call("GET", "/files-usage")
    assert usage["files_bytes"] == item["size_bytes"]
    assert usage["vector_files"] == 0  # no embedding model

    await fx.call("DELETE", f"/files/{item['id']}")
    assert not any(item["id"] in k for k in await storage_keys(fx))
    assert (await fx.search("midterm"))["results"] == []
    await fx.call("GET", f"/files/{item['id']}", status=404)


async def test_deleting_a_course_purges_its_files(fx: Fx, fake_ai: FakeAi):
    fake_ai.enabled.add("embedding")
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    await fx.call("DELETE", f"/courses/{fx.course_id}")
    assert not any(item["id"] in k for k in await storage_keys(fx))
    await fx.call("GET", f"/files/{item['id']}", status=404)
    from semestra.modules.files.vectors import get_vector_store

    async with system_ctx(fx.app.state) as vctx:
        store = get_vector_store()
        counts = await vctx.run(lambda c: [store.count(c.db, s) for s in store.spaces(c.db)])
        assert all(n == 0 for n in counts)


async def test_agent_capabilities_are_registered():
    from semestra.core.capability import registry

    names = {c.name for c in registry.list()}
    assert {
        "files.item.list",
        "files.document.search",
        "files.document.read",
        "files.document.outline",
        "files.link.create",
        "files.folder.create",
    } <= names


# --- hostile files, failures and races ---------------------------------------------------------


async def test_a_file_too_complex_to_parse_fails_without_leftovers(
    fx: Fx, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.files import isolated
    from semestra.parsing.tests.children import hang

    monkeypatch.setattr(isolated, "parse_child", hang)
    fx.app.state.settings.files_parse_timeout_seconds = 0.5
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    assert item["doc_status"] == "failed"
    assert item["doc_error_code"] == "files.too_complex"
    assert not [k for k in await storage_keys(fx) if "/pages/" in k]


async def test_a_failed_reprocess_keeps_the_previous_version_readable(fx: Fx):
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    root = fx.app.state.storage.root
    (root / f"users/{fx.user.id}/files/{item['id']}/original").write_bytes(b"%PDF-1.7 broken")
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    failed = await fx.call("GET", f"/files/{item['id']}")
    assert failed["doc_status"] == "failed"
    # Search still finds the previous version, so its pages stay readable.
    assert (await fx.search("midterm"))["results"]
    read = await fx.call("GET", f"/files/{item['id']}/document", params={"page_from": 2})
    assert "midterm" in read["pages"][0]["markdown"]
    await fx.call("GET", f"/files/{item['id']}/outline")


async def test_search_queries_with_control_characters(fx: Fx):
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    for query in ["a\x00bcd", 'mid"term', "NEAR(midterm", "midterm*", "-midterm", "\x7f"]:
        await fx.search(query)
    assert (await fx.search("midterm\x00exam"))["results"]


async def test_short_terms_count_next_to_long_ones(fx: Fx):
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    hits = (await fx.search("Dr Rivers"))["results"]
    assert hits[0]["page_from"] == 1


async def test_short_terms_rank_by_terms_then_occurrences_ignoring_case(fx: Fx):
    once = await fx.upload_ready("once.md", "上课地点在 Bahen。".encode())
    often = await fx.upload_ready(
        "often.md", "地点在 Bahen。备用地点在 Myhal。考试地点另行通知。".encode()
    )
    both = await fx.upload_ready("both.md", "TA 的答疑地点。".encode())

    ranked = [h["item_id"] for h in (await fx.search("地点", mode="keyword"))["results"]]
    assert ranked[0] == often["id"]
    assert set(ranked) == {once["id"], often["id"], both["id"]}
    # A chunk with more of the terms comes before one with more occurrences of one of them.
    ranked = [h["item_id"] for h in (await fx.search("地点 ta", mode="keyword"))["results"]]
    assert ranked[0] == both["id"]


async def test_two_uploads_cannot_both_take_the_last_free_bytes(fx: Fx, settings: Settings):
    from semestra.core.context import Ctx, session_thread
    from semestra.core.errors import AppError
    from semestra.core.storage import usage
    from semestra.modules.auth.models import AuthUser
    from semestra.modules.files import items

    async def chunks():
        yield b"x" * 60

    state = fx.app.state
    ctxs: list[Ctx] = []
    for _ in range(2):
        db = state.session_factory()
        user = await session_thread(state, db, db.get, AuthUser, fx.user.id)
        ctxs.append(Ctx(db, user, "en", state.now(), None, "user", "req", state=state))
    try:
        # Other modules' usage (and test stand-ins) count too; leave exactly 100 bytes free.
        settings.user_storage_quota_bytes = 10**9
        settings.user_storage_quota_bytes = (await ctxs[0].run(usage)).used_bytes + 100
        # Both check the quota before either has written: each sees 100 bytes free.
        staged = [
            await items.stage_file(ctx, filename=f"{n}.txt", stream=chunks())
            for n, ctx in enumerate(ctxs)
        ]
        await items.add_staged_files(ctxs[0], fx.course_id, None, [staged[0]])
        await ctxs[0].commit()
        with pytest.raises(AppError) as exc:
            await items.add_staged_files(ctxs[1], fx.course_id, None, [staged[1]])
        assert exc.value.code == "common.quota_exceeded"
        await ctxs[1].rollback()
    finally:
        for ctx in ctxs:
            await ctx.close()
    listing = await fx.call("GET", f"/courses/{fx.course_id}/files")
    assert [i["display_name"] for i in listing["items"]] == ["0.txt"]


async def test_other_users_cannot_touch_files_folders_or_search_scope(
    fx: Fx, make_user: MakeUser, login_as: LoginAs
):
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    folder = await fx.call("POST", f"/courses/{fx.course_id}/folders", json={"name": "Lectures"})
    intruder = await make_user(email="intruder2@example.com")
    await login_as(fx.client, intruder)
    for method, url, body in [
        ("GET", f"/files/{item['id']}/outline", None),
        ("GET", f"/files/{item['id']}/pages/1.png", None),
        ("POST", f"/files/{item['id']}:reprocess", None),
        ("PATCH", f"/files/{item['id']}", {"display_name": "mine"}),
        ("PATCH", f"/folders/{folder['id']}", {"name": "mine"}),
        ("DELETE", f"/folders/{folder['id']}", None),
    ]:
        r = await fx.client.request(method, url, json=body)
        assert r.status_code == 404, (method, url, r.text)
    await fx.upload("x.txt", b"hello", course_id=fx.course_id, status=404)

    # In their own Program, naming someone else's course is the same error as a mistyped id,
    # and naming someone else's file finds nothing.
    program = await fx.call("POST", "/programs", json={"name": "Mine", "timezone": "UTC"})
    for scope in ({"course_ids": [fx.course_id]}, {"item_ids": [item["id"]]}):
        r = await fx.client.post(
            f"/programs/{program['id']}/files:search", json={"query": "midterm", **scope}
        )
        assert r.status_code == 422 or r.json()["results"] == [], r.text


async def test_files_cannot_go_into_another_courses_folder(fx: Fx):
    other = await fx.new_course()
    folder = await fx.call("POST", f"/courses/{other}/folders", json={"name": "Elsewhere"})
    await fx.upload("x.txt", b"hello", folder_id=folder["id"], status=404)


async def test_reindex_skips_documents_already_in_the_current_space(fx: Fx, fake_ai: FakeAi):
    from semestra.core.events import Event, events

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    fake_ai.embed_calls.clear()
    await events.dispatch(
        fx.app.state, Event("ai.assignment.updated", {"purpose": "embedding"}, fx.user.id)
    )
    await fx.run_jobs()
    assert fake_ai.embed_calls == [["semestra"]]  # only the probe


async def test_a_document_embedded_while_the_model_changed_is_rebuilt(fx: Fx, fake_ai: FakeAi):
    from semestra.modules.files.vectors import fingerprint, get_vector_store

    fake_ai.enabled.add("embedding")

    def switch(fake: FakeAi) -> None:  # the user picks another model while the file is embedded
        fake.model, fake.after_embed = "embed-2", None

    fake_ai.after_embed = switch
    await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    store = get_vector_store()
    async with system_ctx(fx.app.state) as vctx:
        assert await vctx.run(lambda c: store.spaces(c.db)) == [fingerprint("fake", "embed-2", DIM)]


async def test_reindex_starts_over_when_the_model_changes_midway(fx: Fx, fake_ai: FakeAi):
    from semestra.core.events import Event, events
    from semestra.modules.files.vectors import get_vector_store

    fake_ai.enabled.add("embedding")
    await fx.upload_ready("a.pdf", make_pdf(SYLLABUS))
    await fx.upload_ready("b.docx", make_docx([("Normal", "Recursion and midterm review")]))
    fake_ai.model = "embed-2"

    def switch(fake: FakeAi) -> None:
        if len(fake.embed_calls) == 2:  # after the probe and the first document's batch
            fake.model = "embed-3"

    fake_ai.embed_calls.clear()
    fake_ai.after_embed = switch
    await events.dispatch(
        fx.app.state, Event("ai.assignment.updated", {"purpose": "embedding"}, fx.user.id)
    )
    await fx.run_jobs()
    store = get_vector_store()
    async with system_ctx(fx.app.state) as vctx:
        spaces = await vctx.run(lambda c: store.spaces(c.db))
        assert len(spaces) == 1
        counts = await vctx.run(lambda c: [store.count(c.db, s) for s in spaces])
    assert counts[0] > 0
    assert (await fx.search("midterm", mode="semantic"))["mode_used"] == "semantic"


async def test_downloading_several_as_one_zip(
    fx: Fx, monkeypatch: pytest.MonkeyPatch, make_user: MakeUser, login_as: LoginAs
):
    import io
    import zipfile

    from semestra.core.errors import not_found
    from semestra.modules.files import content

    folder = await fx.call("POST", f"/courses/{fx.course_id}/folders", json={"name": "Labs"})
    sub = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/folders",
        json={"name": "Lab 1", "parent_id": folder["id"]},
    )
    await fx.call(
        "POST",
        f"/courses/{fx.course_id}/folders",
        json={"name": "Lab 2", "parent_id": folder["id"]},
    )
    a = await fx.upload("notes.txt", b"top")
    await fx.upload("notes.txt", b"inside", folder_id=folder["id"])
    await fx.upload("data.csv", b"1,2", folder_id=sub["id"])
    gone = await fx.upload("gone.pdf", b"x", folder_id=sub["id"])
    later = await fx.upload("later.txt", b"later")
    link = await fx.call(
        "POST", f"/courses/{fx.course_id}/file-links", json={"url": "https://example.com"}
    )
    # A file that cannot be read when its turn comes (gone from its source) is left out, and a
    # list in the archive, in the user's language, names it. Each file is opened once: the one
    # opened when the archive is asked for is the one written into it.
    opened = content.open_content
    opens: list[str] = []

    async def open_content(ctx: Any, row: Any, **kw: Any) -> Any:
        opens.append(row.display_name)
        if row.id == gone["id"]:
            raise not_found()
        return await opened(ctx, row, **kw)

    monkeypatch.setattr(content, "open_content", open_content)

    async def ask(item_ids: list[str], folder_ids: list[str] | None = None) -> Any:
        return await fx.client.post(
            f"/courses/{fx.course_id}/files:download",
            json={"item_ids": item_ids, "folder_ids": folder_ids or []},
        )

    async def download(item_ids: list[str], folder_ids: list[str] | None = None) -> Any:
        r = await ask(item_ids, folder_ids)
        assert r.status_code == 200, r.text
        return await fx.client.get(f"/file-downloads/{r.json()['download_id']}")

    r = await download([a["id"], link["id"]], [folder["id"]])
    assert r.status_code == 200, r.text
    assert 'filename="APS105.zip"' in r.headers["content-disposition"]
    assert sorted(opens) == ["data.csv", "gone.pdf", "notes.txt", "notes.txt"]
    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
        # Folders are kept, empty ones too.
        assert {n: zf.read(n) for n in zf.namelist()} == {
            "notes.txt": b"top",
            "Labs/": b"",
            "Labs/Lab 1/": b"",
            "Labs/Lab 2/": b"",
            "Labs/notes.txt": b"inside",
            "Labs/Lab 1/data.csv": b"1,2",
            "Files not downloaded.txt": (
                b"These files could not be read from where they are kept, "
                b"so they are not in this download:\n\nLabs/Lab 1/gone.pdf\n"
            ),
        }
    # Unreadable files before the first readable one are tried once too, and listed.
    await fx.call("PATCH", "/me/preferences", json={"locale": "zh-CN"})
    opens.clear()
    r = await download([gone["id"], later["id"]])
    assert opens == ["gone.pdf", "later.txt"]
    with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
        assert zf.read("未下载的文件.txt").decode().endswith("\n\ngone.pdf\n")
    # The id fetches the archive once, and only for the user who asked for it.
    r = await ask([a["id"]])
    download_id = r.json()["download_id"]
    await login_as(fx.client, await make_user(email="other@example.com"))
    assert (await fx.client.get(f"/file-downloads/{download_id}")).status_code == 404
    await login_as(fx.client, fx.user)
    assert (await fx.client.get(f"/file-downloads/{download_id}")).status_code == 200
    assert (await fx.client.get(f"/file-downloads/{download_id}")).status_code == 404
    # None of them can be read: an error, not an empty archive.
    r = await ask([gone["id"]])
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "files.download_unavailable"
    # A file that breaks off halfway breaks the download off: no archive that looks whole.

    async def broken() -> Any:
        yield b"part"
        raise not_found()

    async def open_broken(ctx: Any, row: Any, **kw: Any) -> Any:
        return broken() if row.id == a["id"] else await opened(ctx, row, **kw)

    monkeypatch.setattr(content, "open_content", open_broken)
    with pytest.raises(RuntimeError, match="response already started"):
        await download([a["id"]])
    # Only links: nothing to download.
    assert (await ask([link["id"]])).status_code == 404


async def test_an_archive_not_fetched_in_time_is_dropped(fx: Fx, monkeypatch: pytest.MonkeyPatch):
    import asyncio

    from semestra.modules.files import downloads

    monkeypatch.setattr(downloads, "TTL_SECONDS", 0.01)
    a = await fx.upload("a.txt", b"a")
    b = await fx.upload("b.txt", b"b")
    r = await fx.client.post(
        f"/courses/{fx.course_id}/files:download", json={"item_ids": [a["id"], b["id"]]}
    )
    await asyncio.sleep(0.05)
    assert (await fx.client.get(f"/file-downloads/{r.json()['download_id']}")).status_code == 404


async def test_an_upload_asks_which_files_look_already_there(fx: Fx):
    """The same bytes, or the same name (any case) and size, anywhere in the course; or the same
    name in the folder it goes into. Files picked earlier and still on their way count too."""
    notes = await fx.upload("Notes.txt", b"my notes")
    folder = await fx.call("POST", f"/courses/{fx.course_id}/folders", json={"name": "Week 1"})

    def f(name: str, size: int, sha: str | None = None, folder_id: str | None = None) -> Any:
        return {"name": name, "size": size, "sha256": sha, "folder_id": folder_id}

    files = [
        f("copy.txt", 1, notes["sha256"], folder["id"]),  # the same bytes
        f("notes.TXT", 8, folder_id=folder["id"]),  # the same name and size
        f("notes.txt", 99),  # the same name in the folder it goes into
        f("notes.txt", 99, folder_id=folder["id"]),  # same name, elsewhere: not
        f("later.txt", 5, "ab"),  # picked earlier, still on its way
        f("other.txt", 3, "cd"),
    ]
    got = await fx.call(
        "POST",
        f"/courses/{fx.course_id}/files:check-duplicates",
        json={"files": files, "pending": [f("sent.txt", 5, "ab", folder["id"])]},
    )
    assert got["duplicates"] == [0, 1, 2, 4]


async def test_own_files_read_by_an_older_reader_are_read_again(fx: Fx):
    from semestra.core.jobs import run_periodic
    from semestra.modules.files.models import FilesDocument, FilesItem

    page = await fx.upload_ready("page.html", b"<html><body><p>Week 1</p></body></html>")
    notes = await fx.upload_ready("notes.md", b"# Week 1")
    with direct_session(fx.app) as db:
        # Read before reader versions were recorded: version 1, older than the HTML reader's.
        for item_id in (page["id"], notes["id"]):
            item = db.get(FilesItem, item_id)
            assert item is not None
            assert item.active_document_id is not None
            document = db.get(FilesDocument, item.active_document_id)
            assert document is not None
            document.parser_fingerprint = "0123456789abcdef"
        db.commit()

    await run_periodic(fx.app.state, "files.reread_outdated")
    assert (await fx.call("GET", f"/files/{page['id']}"))["doc_status"] == "pending"
    assert (await fx.call("GET", f"/files/{notes['id']}"))["doc_status"] == "ready"
    await fx.run_jobs()
    assert (await fx.call("GET", f"/files/{page['id']}"))["doc_status"] == "ready"
    await run_periodic(fx.app.state, "files.reread_outdated")
    assert (await fx.call("GET", f"/files/{page['id']}"))["doc_status"] == "ready"  # up to date


async def test_a_file_that_gave_up_on_vectors_is_not_said_to_wait_for_the_limit(
    fx: Fx, fake_ai: FakeAi
):
    """Only files `files.retry_vectors` will retry once the limit lifts wait for it."""
    from semestra.core.jobs import run_periodic
    from semestra.modules.files import pipeline

    fake_ai.enabled.add("embedding")
    fake_ai.fail_embedding_on = "midterm"
    item = await fx.upload_ready("syllabus.pdf", make_pdf(SYLLABUS))
    for _ in range(pipeline.VECTOR_RETRIES + 1):
        await run_periodic(fx.app.state, "files.retry_vectors")
        await fx.run_jobs()
    fake_ai.paused = True
    assert (await fx.call("GET", f"/files/{item['id']}"))["vectors_paused"] is False


async def test_nearest_among_chunks_is_exact_whatever_their_number(fx: Fx):
    # A folder's subtree can be one chunk or thousands (searched in batches); another user's
    # chunks never count.
    import math
    import random

    from semestra.modules.files.vectors import VectorRow, fingerprint, get_vector_store

    store = get_vector_store()
    space = fingerprint("test", "model", 4)
    rng = random.Random(7)  # noqa: S311 - test vectors

    def vec() -> list[float]:
        return [rng.uniform(-1, 1) for _ in range(4)]

    rows = [VectorRow(f"c{i}", "me" if i % 5 else "other", "k", vec()) for i in range(1500)]
    query = vec()

    def distance(v: list[float]) -> float:
        dot = sum(a * b for a, b in zip(v, query, strict=True))
        return 1 - dot / (math.hypot(*v) * math.hypot(*query))

    async with system_ctx(fx.app.state) as vctx:
        if not await vctx.run(lambda c: store.available(c.db)):
            pytest.skip("sqlite-vec is not available")
        await vctx.run(lambda c: store.upsert(c.db, space, 4, rows))
        for size in (1, 2, 40, 1500):
            among = [r.chunk_id for r in rows[:size]]
            got = await vctx.run(
                lambda c, among=among: store.nearest_of(
                    c.db, space, user_id="me", vector=query, chunk_ids=among, k=10
                )
            )
            mine = [r for r in rows[:size] if r.user_id == "me"]
            exact = sorted(mine, key=lambda r: distance(list(r.embedding)))[:10]
            assert [c for c, _ in got] == [r.chunk_id for r in exact]


# What `transcribe` makes of fixed OCR output, by `OCR_READING_VERSION`. A page's reading is kept
# under a key with that version, so when this output changes the version must be raised too (and
# the new digest written here), or earlier readings would keep being taken over as they were.
CLEANED_READINGS = {"1": "8a34ac9604f11dcecfdb8ace0b1b5cd5c551506654e62ada55a27193fd71cdc7"}


def test_changing_how_ocr_output_is_cleaned_up_needs_a_new_reading_version():
    answers = [
        "<think>which lines</think>\n```markdown\n# Notes\n\n$x^2$\n```",
        "```\nplain\n```",
        "<think>unfinished",
        "  text  ",
    ]
    lines = [
        OcrLine("sure, in the text layer", 0.99, (0, 0, 10, 10)),
        OcrLine("sure, half in the text layer", 0.99, (5, 0, 15, 10)),
        OcrLine("sure, outside it", 0.99, (20, 20, 30, 30)),
        OcrLine("at the threshold", 0.6, (20, 40, 30, 50)),
        OcrLine("below it", 0.59, (20, 60, 30, 70)),
        OcrLine("unsure", 0.2, (20, 80, 30, 90)),
        OcrLine("no area", 0.99, (0, 0, 0, 0)),
    ]
    pages = [
        ParsedPage(markdown="", kind="image"),
        ParsedPage(
            markdown="printed", kind="mixed", printed="printed", text_rects=((0, 0, 10, 10),)
        ),
    ]
    output = [transcribe.model_answer(a) for a in answers] + [
        transcribe.local_text(page, lines) for page in pages
    ]
    digest = hashlib.sha256(repr(output).encode()).hexdigest()
    assert CLEANED_READINGS.get(pipeline.OCR_READING_VERSION) == digest, (
        "transcribe now cleans OCR output up differently: raise pipeline.OCR_READING_VERSION and "
        f"record {digest} for it here"
    )


@pytest.mark.parametrize("cursor", ["²", "9" * 30, "9" * 5000, "-1", "next"])
async def test_a_cursor_that_is_no_position_is_refused(fx: Fx, cursor: str):
    err = await fx.call(
        "GET", f"/courses/{fx.course_id}/files", status=422, params={"cursor": cursor}
    )
    assert err["error"]["code"] == "common.validation"


@pytest.mark.parametrize(
    "url",
    ["https://[bad", "https://exa\uff03mple.com", "https://a\x00b.com", "https://a.com:99999"],
)
async def test_a_link_that_is_no_address_is_refused(fx: Fx, url: str):
    err = await fx.call(
        "POST", f"/courses/{fx.course_id}/file-links", status=422, json={"url": url}
    )
    assert err["error"]["code"] == "files.invalid_url"
