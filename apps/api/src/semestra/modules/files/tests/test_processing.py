"""The files being read, as one list for the status bar (M07 §3.1)."""

from fastapi import FastAPI

from semestra.core.jobs import LANES
from semestra.modules.files.tests.conftest import FakeAi, Fx, make_docx
from semestra.testing import Clock, direct_session


async def test_lists_each_file_being_read_with_its_course(fx: Fx):
    other = await fx.new_course("Digital Systems", code="ECE241")
    first = await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    second = await fx.upload("lab.docx", make_docx([("Normal", "Flip-flops")]), course_id=other)

    listed = await fx.call("GET", "/me/files/processing")
    assert (listed["active"], listed["done"]) == (2, 0)
    assert listed["since"] is not None
    rows = {row["item_id"]: row for row in listed["files"]}
    assert (rows[first["id"]]["name"], rows[first["id"]]["course_code"]) == ("notes.docx", "APS105")
    assert rows[second["id"]]["course_code"] == "ECE241"
    assert rows[first["id"]]["job"]["status"] == "pending"
    assert not rows[first["id"]]["synced"]
    # Shown by the files line only, not again in the general list of jobs.
    jobs = await fx.call("GET", "/jobs", params={"with_active": True})
    assert all(job["kind"] != "files.process" for job in jobs["items"])

    await fx.run_jobs()
    done = await fx.call("GET", "/me/files/processing")
    assert (done["active"], done["done"]) == (0, 2)
    assert {row["job"]["status"] for row in done["files"]} == {"succeeded"}


async def test_stopping_all_leaves_each_file_unread(fx: Fx):
    first = await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    second = await fx.upload("lab.docx", make_docx([("Normal", "Flip-flops")]))

    stopped = await fx.call("POST", "/me/files/processing:cancel")
    assert stopped == {"cancelled": 2}
    for item in (first, second):
        row = await fx.call("GET", f"/files/{item['id']}")
        assert (row["doc_status"], row["doc_error_code"]) == ("failed", "files.cancelled")
    listed = await fx.call("GET", "/me/files/processing")
    assert {row["job"]["status"] for row in listed["files"]} == {"cancelled"}


async def test_counts_the_round_as_files_end(fx: Fx, app: FastAPI, clock: Clock):
    for name in ("a.docx", "b.docx", "c.docx"):
        await fx.upload(name, make_docx([("Normal", name)]))
        clock.advance(seconds=1)
    await app.state.jobs.run_one(LANES)
    listed = await fx.call("GET", "/me/files/processing")
    assert (listed["active"], listed["done"]) == (2, 1)


async def test_lists_each_file_once_and_keeps_failures_until_read_again(fx: Fx, clock: Clock):
    broken = await fx.upload("broken.pdf", b"%PDF-1.4 not really")
    await fx.run_jobs()
    clock.advance(hours=1)
    # A later round that ends well does not push the earlier failure out.
    await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    await fx.run_jobs()
    listed = await fx.call("GET", "/me/files/processing")
    rows = {row["item_id"]: row["job"]["status"] for row in listed["files"]}
    assert rows[broken["id"]] == "failed"

    await fx.call("POST", "/me/files/processing:retry", json={"item_ids": [broken["id"]]})
    listed = await fx.call("GET", "/me/files/processing")
    mine = [row for row in listed["files"] if row["item_id"] == broken["id"]]
    assert [row["job"]["status"] for row in mine] == ["pending"]


async def test_the_summary_counts_what_the_list_lists(fx: Fx, clock: Clock):
    # The status line reads the summary; the panel reads the list: they must agree.
    async def both() -> tuple[dict, dict]:
        listed = await fx.call("GET", "/me/files/processing")
        return listed, await fx.call("GET", "/me/files/processing/summary")

    broken = await fx.upload("broken.pdf", b"%PDF-1.4 not really")
    await fx.run_jobs()
    clock.advance(hours=1)
    await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    listed, summary = await both()
    assert (summary["active"], summary["done"], summary["succeeded"]) == (1, 0, 0)
    assert summary["own_active"]
    assert summary["waiting"]
    failed = [r["job"] for r in listed["files"] if r["job"]["status"] == "failed"]
    assert [(f["job_id"], f["in_round"]) for f in summary["failures"]] == [
        (job["id"], False) for job in failed
    ]
    assert [r["item_id"] for r in listed["files"] if r["job"]["status"] == "failed"] == [
        broken["id"]
    ]

    await fx.run_jobs()
    listed, summary = await both()
    assert (summary["active"], summary["done"], summary["succeeded"]) == (0, 1, 1)
    assert not summary["own_active"]
    assert not summary["waiting"]
    ended = [r["job"]["finished_at"] for r in listed["files"] if r["job"]["finished_at"]]
    assert summary["last_end"] == max(ended)


async def test_a_deleted_file_leaves_the_list_and_the_summary(fx: Fx):
    broken = await fx.upload("broken.pdf", b"%PDF-1.4 not really")
    await fx.run_jobs()
    await fx.call("DELETE", f"/files/{broken['id']}")

    listed = await fx.call("GET", "/me/files/processing")
    summary = await fx.call("GET", "/me/files/processing/summary")
    assert listed["files"] == []
    assert summary["failures"] == []
    assert (summary["done"], listed["done"]) == (0, 0)


async def test_files_stopped_together_can_be_read_again_together(fx: Fx):
    first = await fx.upload("notes.docx", make_docx([("Normal", "Recursion basics")]))
    second = await fx.upload("lab.docx", make_docx([("Normal", "Flip-flops")]))
    await fx.call("POST", "/me/files/processing:cancel")
    # The stopped round stays listed, so it can be resumed from the panel.
    listed = await fx.call("GET", "/me/files/processing")
    assert (listed["active"], listed["done"]) == (0, 2)
    ids = [row["item_id"] for row in listed["files"]]
    assert set(ids) == {first["id"], second["id"]}

    retried = await fx.call("POST", "/me/files/processing:retry", json={"item_ids": ids})
    assert retried == {"retried": 2}
    await fx.run_jobs()
    for item in (first, second):
        assert (await fx.call("GET", f"/files/{item['id']}"))["doc_status"] == "ready"


async def test_pdfs_read_by_an_older_reader_are_read_again_when_the_user_asks(
    fx: Fx, fake_ai: FakeAi
):
    from semestra.core.jobs import run_periodic
    from semestra.modules.files.models import FilesDocument, FilesItem
    from semestra.modules.files.tests.conftest import make_pdf

    slides = await fx.upload_ready("slides.pdf", make_pdf(["Week 1 " * 20]))
    page = await fx.upload_ready("page.html", b"<html><body><p>Week 1</p></body></html>")
    await fx.upload_ready("current.pdf", make_pdf(["Week 2 " * 20]))
    with direct_session(fx.app) as db:
        # Read before reader versions were recorded: version 1, older than both readers.
        for item_id in (slides["id"], page["id"]):
            item = db.get(FilesItem, item_id)
            assert item is not None
            assert item.active_document_id is not None
            document = db.get(FilesDocument, item.active_document_id)
            assert document is not None
            document.parser_fingerprint = "0123456789abcdef"
        db.commit()

    # Reading a PDF may use the OCR model: only the HTML page is read again on its own.
    assert await fx.call("GET", "/me/files/outdated") == {"count": 1}
    await run_periodic(fx.app.state, "files.reread_outdated")
    await fx.run_jobs()
    assert await fx.call("GET", "/me/files/outdated") == {"count": 1}

    fake_ai.enabled.add("ocr")
    assert await fx.call("POST", "/me/files/outdated:reread") == {"retried": 1}
    assert (await fx.call("GET", f"/files/{slides['id']}"))["doc_status"] == "pending"
    await fx.run_jobs()
    assert (await fx.call("GET", f"/files/{slides['id']}"))["doc_status"] == "ready"
    assert await fx.call("GET", "/me/files/outdated") == {"count": 0}


async def test_reading_again_without_an_ocr_engine_keeps_what_ocr_read(fx: Fx, fake_ai: FakeAi):
    from semestra.modules.files.tests.conftest import make_pdf

    fake_ai.enabled.add("ocr")
    scanned = make_pdf(["digital page with plenty of real words in it", "scan"], scanned={1})
    item = await fx.upload_ready("scan.pdf", scanned)
    before = await fx.call("GET", f"/files/{item['id']}/document")
    assert before["pages"][1]["ocr_used"]

    # The OCR model is gone: reading the PDFs again would recognize nothing.
    fake_ai.enabled.discard("ocr")
    refused = await fx.call("POST", "/me/files/outdated:reread", status=409)
    assert refused["error"]["code"] == "files.ocr_unavailable"
    # Read again one by one, the file fails and keeps the text OCR gave it.
    await fx.call("POST", f"/files/{item['id']}:reprocess")
    await fx.run_jobs()
    row = await fx.call("GET", f"/files/{item['id']}")
    assert (row["doc_status"], row["doc_error_code"]) == ("failed", "files.ocr_unavailable")
    assert await fx.call("GET", f"/files/{item['id']}/document") == before
