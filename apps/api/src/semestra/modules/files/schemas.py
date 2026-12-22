from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

from semestra.core.jobs import JobOut

Id = Annotated[str, Field(min_length=1, max_length=64)]
ItemKind = Literal["file", "link"]
DocStatus = Literal["none", "pending", "processing", "ready", "failed", "unsupported"]
SourceKind = Literal["lms"]
SortKey = Literal["name", "size", "updated", "created", "type"]
SearchMode = Literal["hybrid", "keyword", "semantic"]

MAX_FOLDER_DEPTH = 3
MAX_READ_PAGES = 30
# Agent/MCP reads stop before their JSON (pages and citations) grows past this many characters,
# below the assistant's 12 000-character result pages (`agent/tools.py` RESULT_LIMIT).
READ_RESULT_BUDGET = 9_000
MAX_PAGES = 500


class FolderOut(BaseModel):
    id: str
    course_id: str
    parent_id: str | None
    name: str
    item_count: int = Field(description="Files and links directly inside the folder")
    source_name: str | None = Field(
        default=None,
        description="The source whose folder it stands for (e.g. Canvas): new items of that "
        "place keep coming in here",
    )
    created_at: datetime
    updated_at: datetime


CopyState = Literal["online", "saving", "saved", "outdated", "failed"]


class CopyOut(BaseModel):
    """Where a file that follows its source is kept (`sources.py`): read from the source, a
    copy being stored, saved here, saved but older than the source's (its new version being
    stored, or `error_code` says why not), or wanted here but not stored (`error_code`)."""

    state: CopyState
    error_code: str | None = None
    # When the source changed the version the copy holds; null while unknown.
    saved_version_at: datetime | None = None


class ItemOut(BaseModel):
    id: str
    course_id: str
    folder_id: str | None
    kind: ItemKind
    display_name: str
    original_name: str | None
    mime_type: str | None
    size_bytes: int
    sha256: str | None
    url: str | None
    # Its bytes are kept here; False: read from its source when opened (`content.py`).
    stored: bool
    # Kept in step with its source (`content.py`): read from it or with a local copy (`stored`),
    # updated and removed with it. False for the user's own files.
    follows_source: bool
    local_copy: CopyOut | None = Field(
        description="For a file that follows its source: where it is kept; null otherwise",
    )
    pinned: bool
    source_kind: SourceKind | None = Field(
        description="The module that keeps it in step with its source; null for the user's own"
    )
    source_name: str | None = Field(
        description="The name of the source it came from and follows (an LMS platform), for files"
        " and links alike; null for the user's own"
    )
    unseen: bool = Field(description="Brought in by its source and not opened yet")
    doc_status: DocStatus
    doc_error_code: str | None
    # From the active document.
    page_count: int | None
    ocr_skipped_pages: int
    ocr_paused: bool = Field(
        description="The skipped pages wait for the monthly AI limit to lift, then are read"
    )
    vectors_paused: bool = Field(
        default=False,
        description="Searchable by keyword only until the monthly AI limit lifts: search by "
        "meaning is added then",
    )
    # The unfinished processing job, so the UI can show its progress.
    job_id: str | None
    created_at: datetime
    updated_at: datetime
    modified_at: datetime = Field(
        description="When its contents last changed: on its source for a file that follows one "
        "(not when the sync saw it), else updated_at"
    )


# --- list -----------------------------------------------------------------------------------


ItemField = Literal[
    "course_id",
    "folder_id",
    "kind",
    "display_name",
    "original_name",
    "mime_type",
    "size_bytes",
    "sha256",
    "url",
    "stored",
    "follows_source",
    "pinned",
    "source_kind",
    "source_name",
    "unseen",
    "doc_status",
    "doc_error_code",
    "page_count",
    "ocr_skipped_pages",
    "ocr_paused",
    "vectors_paused",
    "job_id",
    "created_at",
    "updated_at",
    "modified_at",
]


class DuplicateFile(BaseModel):
    name: Annotated[str, Field(max_length=255)] = Field(description="File name")
    size: int = Field(ge=0, description="Size in bytes")
    sha256: Annotated[str, Field(max_length=64)] | None = Field(
        default=None, description="SHA-256 of the bytes, hex; null while not known yet"
    )
    folder_id: Id | None = Field(default=None, description="The folder it goes into")


class DuplicateCheckInput(BaseModel):
    course_id: Id = Field(description="Course id")
    files: Annotated[list[DuplicateFile], Field(max_length=500)] = Field(
        description="The files about to be uploaded"
    )
    pending: Annotated[list[DuplicateFile], Field(max_length=500)] = Field(
        default_factory=list,
        description="Files picked earlier and still on their way: compared with like the "
        "course's files",
    )


class DuplicateCheck(BaseModel):
    duplicates: list[int] = Field(description="Positions in `files` that look already there")


class FilesItemListInput(BaseModel):
    course_id: Id = Field(description="Course id")
    folder_id: Id | None = Field(
        default=None, description="Only items directly in this folder; omit for the course root"
    )
    recursive: bool = Field(
        default=False, description="List the items of every folder of the course, not just one"
    )
    search: Annotated[str, Field(max_length=200)] | None = Field(
        default=None,
        description="Keep items whose name contains this text (case-insensitive). To search "
        "what the files say, use files.document.search instead.",
    )
    sort: SortKey = Field(default="name", description="Sort key")
    descending: bool = Field(default=False, description="Reverse the sort order")
    fields: list[ItemField] | None = Field(
        default=None,
        description="Agent/MCP only: return just these fields of each item (and its id)",
    )
    cursor: str | None = Field(default=None, description="`next_cursor` of the previous page")
    limit: Annotated[int, Field(ge=1, le=500)] = Field(default=200, description="Page size")


class FilesItemList(BaseModel):
    folders: list[FolderOut] = Field(description="Every folder of the course")
    items: list[ItemOut]
    next_cursor: str | None


class ItemRef(BaseModel):
    item_id: Id = Field(description="File or link id, from files.item.list")


class ItemUpdateInput(BaseModel):
    item_id: Id = Field(description="File or link id, from files.item.list")
    display_name: Annotated[str, Field(min_length=1, max_length=255)] | None = Field(
        default=None, description="New name"
    )
    folder_id: Id | None = Field(
        default=None, description="Move into this folder; null moves it to the course root"
    )
    pinned: bool | None = Field(default=None, description="Pin it to the quick-open cards")


class Deleted(BaseModel):
    deleted: bool = True


class LinkCreateInput(BaseModel):
    course_id: Id = Field(description="Course id")
    url: Annotated[str, Field(min_length=1, max_length=2000)] = Field(description="http(s) address")
    display_name: Annotated[str, Field(min_length=1, max_length=255)] | None = Field(
        default=None, description="Name to show; defaults to the address' host"
    )
    folder_id: Id | None = Field(default=None, description="Folder to put it in")


class FolderCreateInput(BaseModel):
    course_id: Id = Field(description="Course id")
    name: Annotated[str, Field(min_length=1, max_length=100)] = Field(description="Folder name")
    parent_id: Id | None = Field(
        default=None, description="Parent folder (from files.item.list); null = course root"
    )


class FolderUpdateInput(BaseModel):
    folder_id: Id = Field(description="Folder id")
    name: Annotated[str, Field(min_length=1, max_length=100)] | None = Field(
        default=None, description="New name"
    )
    parent_id: Id | None = Field(
        default=None, description="Move under this folder; null moves it to the course root"
    )


class FolderDeleteInput(BaseModel):
    folder_id: Id = Field(description="Folder id")
    recursive: bool = Field(
        default=False, description="Also delete everything inside; required for a non-empty folder"
    )


class EntriesMoveInput(BaseModel):
    course_id: Id = Field(description="Course id")
    item_ids: list[Id] = Field(
        default_factory=list, max_length=1000, description="Files and links to move"
    )
    folder_ids: list[Id] = Field(
        default_factory=list, max_length=1000, description="Folders to move, with their contents"
    )
    to_folder_id: Id | None = Field(
        description="Folder to move them into; null moves them to the course root"
    )


class EntriesDeleteInput(BaseModel):
    course_id: Id = Field(description="Course id")
    item_ids: list[Id] = Field(
        default_factory=list, max_length=1000, description="Files and links to delete"
    )
    folder_ids: list[Id] = Field(
        default_factory=list,
        max_length=1000,
        description="Folders to delete with everything inside them",
    )


class EntriesMoved(BaseModel):
    moved: int = Field(description="Files, links and folders moved")


class UploadResult(BaseModel):
    items: list[ItemOut]


# A sanity bound only: the ids travel in the body, not in an address.
MAX_DOWNLOAD_ENTRIES = 10_000


class DownloadInput(BaseModel):
    item_ids: list[Id] = Field(
        default_factory=list, max_length=MAX_DOWNLOAD_ENTRIES, description="Files to put in it"
    )
    folder_ids: list[Id] = Field(
        default_factory=list,
        max_length=MAX_DOWNLOAD_ENTRIES,
        description="Folders to put in it, whole",
    )


class DownloadPrepared(BaseModel):
    download_id: str = Field(
        description="Fetch the archive once, within a minute, at GET /file-downloads/{download_id}"
    )


# --- documents ------------------------------------------------------------------------------


class DocumentReadInput(BaseModel):
    item_id: Id = Field(description="File id, from files.item.list or files.document.search")
    page_from: Annotated[int, Field(ge=1)] = Field(default=1, description="First page (1-based)")
    page_to: Annotated[int, Field(ge=1)] | None = Field(
        default=None,
        description=f"Last page; at most {MAX_READ_PAGES} pages, and for the assistant about "
        f"{READ_RESULT_BUDGET} characters, are returned per call",
    )


class Citation(BaseModel):
    """What the assistant's `[[cite:<id>]]` markers point at (M12 §6.1)."""

    id: str = Field(description="`<item_id>:p<page_from>-<page_to>`")
    title: str = Field(description="File name")
    item_id: str
    page_from: int
    page_to: int
    snippet: str = Field(description="The quoted words, plain text")


class DocumentPage(BaseModel):
    page_no: int
    markdown: str
    ocr_used: bool
    latex: bool = Field(
        description="Math in `markdown` is LaTeX between `$` or `$$`, and `\\$` is a dollar sign; "
        "in other pages a `$` is just a dollar sign"
    )
    citation_id: str = Field(description="`<item_id>:p<page_no>-<page_no>`")
    visual: bool = Field(
        default=False,
        description="The page has handwriting, a large figure or a scan: its text may not have "
        "all of it",
    )


class DocumentRead(BaseModel):
    item_id: str
    display_name: str
    page_count: int
    pages: list[DocumentPage]
    next_page: int | None = Field(description="Call again from this page for the rest")
    citations: list[Citation] = Field(description="One per page; cite a page by its citation_id")


class OutlineEntry(BaseModel):
    level: int
    title: str
    page: int


class DocumentOutline(BaseModel):
    item_id: str
    display_name: str
    page_count: int
    entries: list[OutlineEntry]


# --- search ---------------------------------------------------------------------------------


class SearchInput(BaseModel):
    program_id: Id = Field(description="Program id; the search never leaves this Program")
    query: Annotated[str, Field(min_length=1, max_length=500)] = Field(
        description="What to look for: words from the document or a question"
    )
    term_id: Id | None = Field(default=None, description="Only the courses of this term")
    course_ids: list[Id] | None = Field(default=None, description="Only these courses")
    folder_id: Id | None = Field(
        default=None, description="Only the files in this folder and its subfolders"
    )
    item_ids: list[Id] | None = Field(
        default=None, description="Only these files (from files.item.list)"
    )
    top_k: Annotated[int, Field(ge=1, le=20)] = Field(default=8, description="Results to return")
    mode: SearchMode = Field(
        default="hybrid",
        description="hybrid = keywords and meaning together; keyword; semantic (needs an "
        "embedding model, else falls back to keyword)",
    )


class SearchHit(BaseModel):
    item_id: str
    display_name: str
    course_id: str
    page_from: int
    page_to: int
    heading_path: list[str]
    snippet: str = Field(description="Matching text; matches are wrapped in <mark></mark>")
    score: float
    citation_id: str = Field(description="`<item_id>:p<page_from>-<page_to>`")
    visual_pages: list[int] = Field(
        default_factory=lambda: [],
        description="Pages of the hit with handwriting, a large figure or a scan: their text may "
        "not have all of it",
    )


class PendingItem(BaseModel):
    item_id: str
    display_name: str
    course_id: str


class UnreadableItem(BaseModel):
    item_id: str
    display_name: str
    course_id: str
    doc_status: Literal["failed", "unsupported"]
    doc_error_code: str | None = Field(description="Why the text could not be read")


# Agents and MCP clients get the first few of each list of files the search did not cover
# (`search.NAMED_FILES`), with how many there are; the app gets them all.
class SearchResult(BaseModel):
    results: list[SearchHit]
    pending_items: list[PendingItem] = Field(
        description="Files in scope that are still being processed and are not searchable yet"
    )
    pending_count: int = Field(default=0, description="How many are still being processed")
    unindexed_items: list[PendingItem] = Field(
        default_factory=list,
        description="Files in scope that are stored but not indexed (automatic indexing is off); "
        "the user can index them from the file list",
    )
    unindexed_count: int = Field(default=0, description="How many are not indexed")
    unreadable_items: list[UnreadableItem] = Field(
        description="Files in scope whose text could not be read; search never covers them"
    )
    unreadable_count: int = Field(default=0, description="How many could not be read")
    mode_used: SearchMode
    usage_limited: bool = Field(
        default=False,
        description="Search by meaning was skipped: this month's AI usage limit is reached, so "
        "the results matched by keyword only. Tell the user when it matters",
    )
    citations: list[Citation] = Field(description="One per result, by its citation_id")


# --- misc -----------------------------------------------------------------------------------


class PinnedInput(BaseModel):
    program_id: Id = Field(description="Program id")


class PinnedFiles(BaseModel):
    items: list[ItemOut]


class FileSearchInput(BaseModel):
    program_id: Id = Field(description="Program id")
    query: Annotated[str, Field(max_length=200)] = Field(
        default="", description="Keep files whose name contains this text (case-insensitive)"
    )
    limit: Annotated[int, Field(ge=1, le=50)] = Field(default=20, description="At most this many")


class FileMatch(BaseModel):
    """A file as a picker lists it: its name and where it is."""

    id: str
    course_id: str
    folder_id: str | None = Field(description="Folder it is in; none at the course's top level")
    display_name: str
    mime_type: str | None
    updated_at: datetime


class FileMatches(BaseModel):
    items: list[FileMatch] = Field(description="Most recently changed first")


class FilesUsageGet(BaseModel):
    used_bytes: int = Field(description="All the user's stored files, every module")
    files_bytes: int = Field(description="Of which course files")
    quota_bytes: int = Field(description="0 means unlimited")
    max_upload_bytes: int
    vector_files: int = Field(
        description="Course files with search vectors; a new embedding model rebuilds them"
    )


FileType = Literal["pdf", "image", "office", "text", "other"]


class CourseUsage(BaseModel):
    course_id: Id
    program_id: Id
    program_name: str
    name: str = Field(description="The course's alias, else its code, else its title")
    color: str = Field(description="The course's resolved color (see Course.resolved_color)")
    files: int
    bytes: int


class TypeUsage(BaseModel):
    type: FileType
    files: int
    bytes: int


class FilesUsageBreakdown(BaseModel):
    """Course files by course and by type, largest first; links take no space and are left out."""

    by_course: list[CourseUsage]
    by_type: list[TypeUsage]


# --- organizing (`organize.py`) ----------------------------------------------------------

MAX_ORGANIZE_WAIT_SECONDS = 25


class OrganizeInput(BaseModel):
    course_id: str = Field(description="The course whose files to organize.")


class OrganizeGetInput(OrganizeInput):
    wait_seconds: Annotated[int, Field(ge=0, le=MAX_ORGANIZE_WAIT_SECONDS)] = Field(
        default=0,
        description="While the plan is still being worked out, wait up to this long for it "
        "before answering",
    )


class OrganizeDone(BaseModel):
    """The job's result: where the plan is."""

    course_id: str
    program_id: str


class PlannedMove(BaseModel):
    item_id: str
    name: str
    # The folder it goes in (None: the top level, or one still to make).
    folder_id: str | None
    # Its path, folder names joined by " / " (empty: the top level).
    folder_name: str
    # The folder is made when the move is applied.
    new_folder: bool = False
    # Where it is now (None: the top level).
    from_folder_id: str | None
    # Back to its place on this source (e.g. Canvas), where it was put elsewhere before.
    back: str | None = None


class OrganizePlan(BaseModel):
    moves: list[PlannedMove]
    # Files looked at and left where they are.
    left: int


class OrganizeState(BaseModel):
    """The course's organizing: its job (while reading, or when it failed; None once the job
    record is gone), and its plan once read. Both None: nothing waits."""

    job: JobOut | None
    plan: OrganizePlan | None


class OrganizeApplyInput(BaseModel):
    course_id: str = Field(description="The course whose plan to apply.")
    item_ids: list[str] = Field(
        max_length=5000, description="The files of the plan the user kept; the rest stay."
    )


class OrganizeApplied(BaseModel):
    moved: int


class PendingOrganize(BaseModel):
    course_id: str
    # While reading, or when it failed (None once read).
    job: JobOut | None
    # Files the plan would still move (None until read).
    count: int | None


class PendingOrganizeList(BaseModel):
    items: list[PendingOrganize]


class ProgramInput(BaseModel):
    program_id: str = Field(description="The Program whose courses to look at.")
