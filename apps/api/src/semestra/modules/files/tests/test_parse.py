"""Type detection and the per-format readers (M07 §3.1, §9 snapshot-style checks)."""

import io
import itertools
import multiprocessing
import subprocess
import sys
from contextlib import aclosing
from typing import Any

import pytest

from semestra.modules.files.parse import ParseError, detect, parse
from semestra.modules.files.parse.readers import LOGICAL_PAGE_CHARS, guess_language
from semestra.modules.files.tests.conftest import (
    SYLLABUS,
    make_docx,
    make_notes_pdf,
    make_pdf,
    make_png,
)


def test_detection_uses_the_content_not_the_name():
    assert detect(make_pdf(["x"]), "notes.txt").kind == "pdf"
    assert detect(make_png(), "photo.pdf").mime == "image/png"
    assert detect(make_docx([("Normal", "hi")]), "a.bin").kind == "docx"
    assert detect(b"BEGIN:VCALENDAR\r\nEND:VCALENDAR", "x.ics").kind == "ics"
    assert detect(b"<!doctype html><p>hi</p>", "page").kind == "html"
    assert detect(b"a,b\n1,2", "data.csv").kind == "csv"
    assert detect(b"# Title", "readme.md").mime == "text/markdown"
    assert detect("纯文本".encode("gb18030"), "a.txt").kind == "text"
    assert detect(b"\x00\x01\x02binary", "a.txt").kind == "other"
    assert detect(b"<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>", "x.svg").mime == (
        "text/plain"
    )


def test_digital_pdf_gives_one_markdown_page_per_page():
    doc = parse(make_pdf(SYLLABUS), detect(make_pdf(SYLLABUS)))
    assert len(doc.pages) == 3
    assert "APS105 Computer Fundamentals" in doc.pages[0].markdown
    assert "30 percent" in doc.pages[1].markdown
    assert "期中考试时间" in doc.pages[2].markdown
    assert not any(p.needs_ocr for p in doc.pages)


def test_scanned_pdf_pages_are_marked_for_ocr():
    data = make_pdf(
        ["typed page with enough words to count as a digital text page", "scan"], scanned={1}
    )
    doc = parse(data, detect(data))
    assert [p.needs_ocr for p in doc.pages] == [False, True]


def test_pdf_pages_are_classified_by_what_is_drawn_on_them():
    # Handwriting exported as vector paths has no picture in it, and a typed page with notes
    # written on it has plenty of text: both are read by OCR, as is a slide that is mostly a
    # figure (a picture or a drawing). Ruled lines, boxes (rounded, dashed, or as large as the
    # page), a colored background, a logo, a small chart, a slanted rule and a small picture
    # are not. Text an app recognized in the strokes is invisible and hides none of them; text
    # whose characters are not the ones shown is no text.
    kinds = [
        "handwritten", "tall", "typed", "table", "background", "slide", "logo", "chart",
        "slanted", "icon", "figure", "diagram", "annotated", "inked", "noted", "unmapped", "blank",
    ]  # fmt: skip
    data = make_notes_pdf(kinds)
    doc = parse(data, detect(data))
    assert dict(zip(kinds, (p.kind for p in doc.pages), strict=True)) == {
        "handwritten": "image", "tall": "image", "typed": "text", "table": "text",
        "background": "text", "slide": "text", "logo": "text", "chart": "text",
        "slanted": "text", "icon": "text", "figure": "mixed", "diagram": "mixed",
        "annotated": "mixed", "inked": "mixed", "noted": "mixed", "unmapped": "image",
        "blank": "blank",
    }  # fmt: skip
    assert [p.needs_ocr for p in doc.pages[:3]] == [True, True, False]
    # A mixed page knows its visible text and where it is, for OCR to leave it out.
    annotated = doc.pages[kinds.index("annotated")]
    assert annotated.text_rects
    assert "Typed lecture line 0" in annotated.markdown
    noted = doc.pages[kinds.index("noted")]
    assert "Spherical coordinates" in noted.printed
    assert "recognized note" not in noted.printed


def test_a_tall_pdf_page_is_read_in_parts():
    from PIL import Image

    from semestra.modules.files.parse.render import MODEL_IMAGE_MAX_SIDE, PageRenderer

    renderer = PageRenderer(make_notes_pdf(["tall", "typed"]), pdf=True)
    parts = renderer.model_parts(0)
    assert len(parts) > 1
    sizes = [Image.open(io.BytesIO(p.data)).size for p in parts]
    # Each part is drawn like a page of its own; the whole page in one image would be 200 px
    # wide, too small to read.
    assert all(max(size) <= MODEL_IMAGE_MAX_SIDE for size in sizes)
    assert all(width > 1000 for width, _ in sizes)
    local = renderer.local_ocr_parts(0)
    assert len(local) == len(parts)
    # The parts overlap, but each owns its own band of the page, together all of it.
    assert local[0].owns[0] == 0
    assert local[-1].owns[1] == 4800
    assert all(a.owns[1] == b.owns[0] for a, b in itertools.pairwise(local))
    assert all(b.top < a.owns[1] for a, b in itertools.pairwise(local))
    assert len(renderer.model_parts(1)) == 1
    renderer.close()


def test_encrypted_and_oversized_pdfs_are_refused():
    import pymupdf

    source = pymupdf.open(stream=make_pdf(["secret"]), filetype="pdf")
    locked = source.tobytes(
        encryption=pymupdf.PDF_ENCRYPT_AES_256,  # pyright: ignore[reportAttributeAccessIssue]
        user_pw="pw",
        owner_pw="pw",
    )
    with pytest.raises(ParseError) as exc:
        parse(locked, detect(locked))
    assert exc.value.code == "files.encrypted_pdf"

    many = make_pdf(["p"] * 4)
    with pytest.raises(ParseError) as exc:
        parse(many, detect(many), max_pages=3)
    assert exc.value.code == "files.too_many_pages"


def test_docx_headings_and_paragraphs():
    data = make_docx(
        [
            ("Heading 1", "Course outline"),
            ("Normal", "Weekly quizzes."),
            ("Heading 2", "Late policy"),
            ("Normal", "10% per day."),
        ]
    )
    doc = parse(data, detect(data))
    text = doc.pages[0].markdown
    assert "# Course outline" in text
    assert "## Late policy" in text
    assert "10% per day." in text


def test_long_docx_is_split_into_logical_pages():
    data = make_docx([("Normal", "word " * 200) for _ in range(20)])
    assert len(parse(data, detect(data)).pages) >= 3


def test_text_without_blank_lines_is_still_split_into_pages():
    lines = "\n".join(f"DTSTART:2026091{n % 10}T100000 SUMMARY:Lecture {n}" for n in range(400))
    one_line = "word " * 2000
    for data in (lines.encode(), one_line.encode()):
        doc = parse(data, detect(data, "notes.txt"))
        assert len(doc.pages) > 1
        assert max(len(p.markdown) for p in doc.pages) <= LOGICAL_PAGE_CHARS
        assert " ".join(p.markdown for p in doc.pages).split() == data.decode().split()


def test_pptx_has_one_page_per_slide_with_notes():
    from pptx import Presentation

    deck = Presentation()
    for title, body in [("Week 1", "Intro"), ("Week 2", "Pointers")]:
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = title  # pyright: ignore[reportOptionalMemberAccess]
        slide.placeholders[1].text = body  # pyright: ignore[reportAttributeAccessIssue]
        slide.notes_slide.notes_text_frame.text = f"say {body}"  # pyright: ignore[reportOptionalMemberAccess]
    out = io.BytesIO()
    deck.save(out)
    doc = parse(out.getvalue(), detect(out.getvalue()))
    assert len(doc.pages) == 2
    assert doc.pages[1].markdown.startswith("# Week 2")
    assert "- Pointers" in doc.pages[1].markdown
    assert "Notes: say Pointers" in doc.pages[1].markdown


def test_spreadsheets_become_markdown_tables():
    import openpyxl

    book = openpyxl.Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.title = "Marks"
    sheet.append(["Item", "Weight"])
    sheet.append(["Midterm", 30])
    out = io.BytesIO()
    book.save(out)
    doc = parse(out.getvalue(), detect(out.getvalue()))
    assert doc.pages[0].markdown == "## Marks\n\n| Item | Weight |\n| --- | --- |\n| Midterm | 30 |"

    csv_doc = parse(b"a;b\n1;2\n", detect(b"a;b\n1;2\n", "x.csv"))
    assert "| 1 | 2 |" in csv_doc.pages[0].markdown


def test_spreadsheets_drop_empty_columns_and_long_tables_are_cut():
    import openpyxl

    book = openpyxl.Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.append(["Item", "Weight"])
    sheet.cell(row=1, column=60, value=" ")  # formatted far to the right, but empty
    for n in range(450):
        sheet.append([f"Quiz {n}", 1])
    out = io.BytesIO()
    book.save(out)
    doc = parse(out.getvalue(), detect(out.getvalue()), max_pages=3)
    assert len(doc.pages) == 3
    assert doc.pages[0].markdown.splitlines()[2] == "| Item | Weight |"


def test_html_keeps_headings_and_drops_scripts():
    data = (
        b"<html><head><title>t</title><script>alert(1)</script></head>"
        b"<body><h2>Rules</h2><p>Be kind</p><ul><li>One</li></ul></body></html>"
    )
    text = parse(data, detect(data)).pages[0].markdown
    assert "## Rules" in text
    assert "Be kind" in text
    assert "- One" in text
    assert "alert" not in text
    table = b"<p>See <a href='https://q.ca'>Quercus</a></p><table><tr><th>A</th></tr><tr><td>1</td></tr></table>"
    text = parse(table, detect(table, "x.html")).pages[0].markdown
    assert "[Quercus](https://q.ca)" in text
    assert "| A |" in text


def test_html_math_with_tex_source_is_latex_and_other_dollars_are_escaped():
    tex = '<annotation encoding="application/x-tex">{}</annotation>'
    data = (
        "<p>Area <math><semantics><mi>A</mi>" + tex.format("\\pi r_1^2") + "</semantics></math>"
        " costs $5.</p><math display='block'><semantics>"
        + tex.format("E = mc^2")
        + "</semantics></math>"
    ).encode()
    page = parse(data, detect(data, "x.html")).pages[0]
    assert page.latex
    assert r"Area $\pi r_1^2$ costs \$5." in page.markdown
    assert "$$\nE = mc^2\n$$" in page.markdown
    # KaTeX's output: the MathML and a drawing of the formula hidden from screen readers.
    katex = (
        '<p>Energy <span class="katex"><span class="katex-mathml"><math><semantics><mi>E</mi>'
        + tex.format("E=mc^2")
        + '</semantics></math></span><span class="katex-html" aria-hidden="true">'
        "<span>E</span><span>=</span><span>mc</span><span>2</span></span></span> holds.</p>"
    ).encode()
    page = parse(katex, detect(katex, "x.html")).pages[0]
    assert "Energy $E=mc^2$ holds." in page.markdown
    plain = b"<p>Late fee is $5 and the kit costs $10.</p>"
    page = parse(plain, detect(plain, "x.html")).pages[0]
    assert not page.latex
    assert "Late fee is $5 and the kit costs $10." in page.markdown


def test_text_encodings_are_guessed():
    from semestra.modules.files.parse.detect import decode_text

    notice = "期中考试时间和地点，请准时到场。"  # noqa: RUF001
    assert decode_text(notice.encode("gbk")) == notice
    assert decode_text("第一週課程".encode("big5")) == "第一週課程"
    # A Western CSV is not read as Chinese (what trying gb18030 first did).
    western = decode_text("Müller, Café, résumé".encode("cp1252")) or ""
    assert western.startswith("M")
    assert not any("\u4e00" <= ch <= "\u9fff" for ch in western)


def test_images_are_one_page_waiting_for_ocr():
    data = make_png()
    doc = parse(data, detect(data))
    assert len(doc.pages) == 1
    assert doc.pages[0].needs_ocr


def test_unreadable_files_raise():
    with pytest.raises(ParseError) as exc:
        parse(b"\x00binary", detect(b"\x00binary"))
    assert exc.value.code == "files.unsupported_type"
    broken = b"%PDF-1.7 broken"
    with pytest.raises(ParseError) as exc:
        parse(broken, detect(broken))
    assert exc.value.code == "files.parse_failed"


def test_language_guess():
    assert guess_language("这门课程的期中考试在十月") == "zh"
    assert guess_language("The midterm exam is in October this year") == "en"
    assert guess_language("123") is None


def test_office_files_that_unpack_too_large_are_refused(monkeypatch: pytest.MonkeyPatch):
    from semestra.modules.files.parse import readers

    data = make_docx([("Normal", "fine")])
    monkeypatch.setattr(readers, "MAX_OFFICE_UNPACKED_BYTES", 1000)
    with pytest.raises(ParseError) as exc:
        parse(data, detect(data))
    assert exc.value.code == "files.too_complex"


def test_page_images_are_bounded_whatever_the_page_shape():
    import pymupdf
    from PIL import Image

    from semestra.modules.files.parse.render import (
        MODEL_IMAGE_MAX_SIDE,
        OCR_MAX_PIXELS,
        THUMB_MAX_HEIGHT,
        THUMB_WIDTH,
        PageRenderer,
    )

    doc = pymupdf.open()
    doc.new_page(width=40, height=14400)
    doc.new_page(width=14400, height=14400)
    renderer = PageRenderer(doc.tobytes(), pdf=True)
    for index in (0, 1):
        thumb = Image.open(io.BytesIO(renderer.thumbnail(index)))
        assert thumb.width <= THUMB_WIDTH
        assert thumb.height <= THUMB_MAX_HEIGHT
        ocr = Image.open(io.BytesIO(renderer.model_image(index).data))
        assert ocr.width * ocr.height <= OCR_MAX_PIXELS * 1.01
        assert max(ocr.size) <= MODEL_IMAGE_MAX_SIDE
    renderer.close()

    tall = Image.new("RGB", (100, 50_000), "white")
    out = io.BytesIO()
    tall.save(out, "PNG")
    image = PageRenderer(out.getvalue(), pdf=False)
    thumb = Image.open(io.BytesIO(image.thumbnail(0)))
    assert thumb.height <= THUMB_MAX_HEIGHT


# Stand-ins for the parsing child process; module-level so the child process can import them.


def hang(*_args: object) -> None:
    import time

    time.sleep(60)


def die(*_args: object) -> None:
    """What a crash in C code does; the memory limit is no less sudden."""
    import faulthandler

    faulthandler._read_null()  # pyright: ignore[reportAttributeAccessIssue]


def run_out_of_memory(conn: object, *_args: object) -> None:
    from semestra.modules.files.parse import isolated

    def explode(*_a: object, **_k: object) -> None:
        raise MemoryError

    isolated.parse = explode  # pyright: ignore[reportAttributeAccessIssue]
    isolated._child(conn, *_args)  # pyright: ignore[reportPrivateUsage, reportArgumentType]


@pytest.mark.parametrize("target", [hang, die, run_out_of_memory])
async def test_parsing_that_hangs_crashes_or_exhausts_memory_is_too_complex(
    target: object, monkeypatch: pytest.MonkeyPatch
):
    from semestra.modules.files.parse import isolated

    monkeypatch.setattr(isolated, "_child", target)
    data = make_pdf(["hello"])
    with pytest.raises(ParseError) as exc:
        async for _ in isolated.parse_isolated(
            data,
            detect(data),
            max_pages=10,
            thumbnail_pages=10,
            time_limit=1,
            memory_limit=2**31,
        ):
            pass
    assert exc.value.code == "files.too_complex"


async def test_parsing_in_a_child_process_yields_the_document_and_previews():
    from semestra.modules.files.parse.isolated import Parsed, Thumbnail, parse_isolated

    data = make_pdf(SYLLABUS)
    messages = [
        m
        async for m in parse_isolated(
            data,
            detect(data),
            max_pages=10,
            thumbnail_pages=2,
            time_limit=60,
            memory_limit=2**31,
        )
    ]
    assert isinstance(messages[0], Parsed)
    assert len(messages[0].document.pages) == 3
    assert [m.index for m in messages[1:] if isinstance(m, Thumbnail)] == [0, 1]


def test_a_page_full_of_photos_goes_to_models_as_a_small_jpeg():
    # A 16:9 slide (as PowerPoint exports it) covered by a photo: as PNG it was 3 MB.
    import random

    import pymupdf
    from PIL import Image

    from semestra.modules.files.parse.render import (
        MODEL_IMAGE_MAX_SIDE,
        PNG_MAX_BYTES,
        PageRenderer,
    )

    rng = random.Random(1)  # noqa: S311 - test noise, not secrets
    photo = Image.frombytes("RGB", (1920, 1080), rng.randbytes(1920 * 1080 * 3))
    raw = io.BytesIO()
    photo.save(raw, "JPEG", quality=90)
    doc = pymupdf.open()
    doc.new_page(width=960, height=540).insert_image(
        pymupdf.Rect(0, 0, 960, 540), stream=raw.getvalue()
    )
    text = pymupdf.open()
    text.new_page().insert_text((72, 72), "Lecture notes")

    slide = PageRenderer(doc.tobytes(), pdf=True).model_image(0)
    assert slide.media_type == "image/jpeg"
    assert len(slide.data) < 2 * PNG_MAX_BYTES
    assert max(Image.open(io.BytesIO(slide.data)).size) <= MODEL_IMAGE_MAX_SIDE
    page = PageRenderer(text.tobytes(), pdf=True).model_image(0)
    assert page.media_type == "image/png"  # text stays sharp


async def test_page_images_render_in_a_child_process():
    from semestra.modules.files.parse.isolated import render_isolated

    data = make_pdf(["one", "two", "three"], scanned={1})
    limits: dict[str, Any] = {"time_limit": 60, "memory_limit": 2**31}
    chosen = await render_isolated(data, pdf=True, pages=[1], **limits)
    first = await render_isolated(data, pdf=True, pages=5, **limits)
    assert list(chosen.images) == [1]
    assert chosen.images[1][0].data.startswith(b"\x89PNG")
    assert chosen.page_count == 3
    assert list(first.images) == [0, 1, 2]  # at most the pages there are
    beyond = await render_isolated(data, pdf=True, pages=[2, 3, 4], **limits)
    assert list(beyond.images) == [2]  # pages past the end are left out


async def test_local_ocr_child_renders_its_own_pages():
    # Runs the real session (the file tests replace it): it renders pages in its child and
    # counts once against the child limit. Without the OCR engine (as here) the read fails
    # with a parse error, which the pipeline turns into skipped pages.
    from semestra.modules.files.parse.isolated import ocr_session

    async def read_all(session: Any) -> None:
        async with aclosing(session.read([0, 1], page_limit=60)) as pages:
            async for _ in pages:
                pass

    data = make_pdf(["one", "two"], scanned={0, 1})
    async with ocr_session("PP-OCRv6_tiny", data, pdf=True, load_limit=60) as session:
        with pytest.raises(ParseError) as failed:
            await read_all(session)
    assert failed.value.code == "files.parse_failed"


async def test_local_ocr_child_names_page_images_without_reading_them():
    # The real child: it renders the pages to name them (`parts_digest`), which needs no engine.
    from semestra.modules.files.parse.isolated import ocr_session

    data = make_pdf(["one", "two"], scanned={0, 1})
    async with ocr_session("PP-OCRv6_tiny", data, pdf=True, load_limit=60) as session:
        first = await session.digests([0, 1], page_limit=60)
        again = await session.digests([1], page_limit=60)
    assert set(first) == {0, 1}
    assert first[0] != first[1]
    assert again == {0: first[1]}


def _slow_to_load(conn: Any, model: str, data: bytes, pdf: bool) -> None:
    """An OCR child whose engine takes 2 s to load on the first page it reads."""
    import time

    from semestra.modules.files.parse.isolated import Digest, Recognized

    loaded = False
    while (request := conn.recv()) is not None:
        digest_only, pages = request
        for index, _page in enumerate(pages):
            if digest_only:
                conn.send(Digest(index, f"page-{index}"))
                continue
            if not loaded:
                time.sleep(2)
                loaded = True
            conn.send(Recognized(index, [], f"page-{index}"))
        conn.send(None)


async def test_the_first_page_read_gets_the_time_to_load_the_engine(
    monkeypatch: pytest.MonkeyPatch,
):
    # Naming the pages first loads no engine, so it must not use up the time given for that.
    from semestra.modules.files.parse import isolated

    monkeypatch.setattr(isolated, "_ocr_child", _slow_to_load)
    data = make_pdf(["one"], scanned={0})
    async with isolated.ocr_session("PP-OCRv6_tiny", data, pdf=True, load_limit=10) as session:
        assert await session.digests([0], page_limit=1) == {0: "page-0"}
        async with aclosing(session.read([0], page_limit=1)) as pages:
            assert [page.index async for page in pages] == [0]


def _exits(conn: object) -> None:
    del conn
    sys.exit(1)


async def test_a_child_that_dies_or_runs_out_of_time_is_reported():
    from semestra.modules.files.parse import isolated

    async def run(target: Any, time_limit: float = 60) -> None:
        async with aclosing(isolated._run(target, (), time_limit)) as messages:  # pyright: ignore[reportPrivateUsage]
            async for _ in messages:
                pass

    with pytest.raises(ParseError) as killed:
        await run(die)
    assert killed.value.code == "files.too_complex"
    with pytest.raises(ParseError) as exited:
        await run(_exits)
    assert exited.value.code == "files.parse_failed"
    data = make_pdf(["one", "two"], scanned={1})
    with pytest.raises(ParseError) as late:  # the deadline holds even while pages arrive
        await isolated.render_isolated(data, pdf=True, pages=2, time_limit=0, memory_limit=2**31)
    assert late.value.code == "files.too_complex"


def _exits_when_asked(conn: Any, *_args: object) -> None:
    conn.recv()
    sys.exit(1)


async def test_a_child_already_gone_when_its_pipe_is_checked_is_reported(
    monkeypatch: pytest.MonkeyPatch,
):
    # On Windows, checking the pipe of a child that has ended raises, where elsewhere it says
    # there is something to read. Neither child here sends anything, so ready means ended.
    from semestra.modules.files.parse import isolated

    ours, theirs = multiprocessing.Pipe()
    connection = type(ours)
    ours.close()
    theirs.close()
    check = connection.poll

    def poll(self: Any, timeout: float = 0.0) -> bool:
        if check(self, timeout):
            raise BrokenPipeError
        return False

    monkeypatch.setattr(connection, "poll", poll)
    async with aclosing(isolated._run(_exits, (), 60)) as messages:  # pyright: ignore[reportPrivateUsage]
        with pytest.raises(ParseError) as parsing:
            await anext(messages)
    assert parsing.value.code == "files.parse_failed"
    monkeypatch.setattr(isolated, "_ocr_child", _exits_when_asked)
    async with isolated.ocr_session("PP-OCRv6_tiny", b"", pdf=True, load_limit=60) as session:
        with pytest.raises(ParseError) as reading:
            await session.digests([0], page_limit=60)
        assert reading.value.code == "files.parse_failed"
        with pytest.raises(ParseError) as asking:  # nobody is left to ask
            await session.digests([0], page_limit=60)
        assert asking.value.code == "files.parse_failed"


@pytest.mark.skipif(sys.platform == "darwin", reason="macOS enforces no memory limit")
def test_a_limited_process_cannot_take_more_memory():
    code = """
from semestra.modules.files.parse.memory_limit import limit_memory
assert limit_memory(400_000_000)
fits = bytearray(50_000_000)
try:
    bytearray(1_000_000_000)
except MemoryError:
    print("refused")
"""
    done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)  # noqa: S603
    assert done.stdout.strip() == "refused", done.stderr
