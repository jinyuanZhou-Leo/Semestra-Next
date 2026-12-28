"""Export, import and account deletion (M13). Capabilities, jobs and routes call into here."""

import contextlib
import os
import tempfile
from collections.abc import AsyncIterator, Iterable, Sequence
from datetime import timedelta
from pathlib import Path
from typing import Any

import anyio
import structlog
from fastapi import UploadFile
from sqlalchemy import delete, func, literal, select, text, union_all
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.datastructures import State

from semestra import __version__
from semestra.core.config import Settings
from semestra.core.context import Ctx, SyncCtx, own_session
from semestra.core.db import Base, new_id
from semestra.core.errors import AppError, not_found
from semestra.core.jobs import CoreJob, JobCtx, JobOut, enqueue
from semestra.core.realtime import resync_after_commit
from semestra.core.storage import (
    delete_after_commit,
    discard_on_error,
    get_storage,
    remaining_quota,
    stage,
)
from semestra.core.uploads import limit_upload
from semestra.modules.auth import ratelimit
from semestra.modules.auth import service as auth
from semestra.modules.auth.crypto import validate_password
from semestra.modules.auth.mailer import OutgoingEmail
from semestra.modules.auth.models import AuthUser
from semestra.modules.portability import credentials
from semestra.modules.portability.archive import (
    CHUNK,
    TEXT_MAX_BYTES,
    TEXTS_MAX_BYTES,
    VERSION,
    ArchiveReader,
    ArchiveWriter,
    Manifest,
    invalid,
)
from semestra.modules.portability.models import PortabilityArchive
from semestra.modules.portability.registry import IdMap, ImportOptions, adapters, get_adapter
from semestra.modules.portability.schemas import (
    DELETE_ACCOUNT_PHRASES,
    REPLACE_DATA_PHRASES,
    AccountDeleteInput,
    AccountDeleteJobInput,
    DataCounts,
    ExportJobInput,
    ExportOut,
    ExportStartInput,
    ImportJobInput,
    ImportOut,
    ImportPreview,
    ImportReportOut,
    ImportStartInput,
    ProgramPreview,
)
from semestra.modules.portability.upgrade import Payloads
from semestra.modules.schedule import calendar

log = structlog.get_logger()

EXPORT_TTL = timedelta(hours=24)
UPLOAD_TTL = timedelta(hours=24)
RECENT_EXPORTS = 5
# Finished exports kept per user (older ones are deleted when a new one is ready), and how many
# exports or uploads one user may start an hour: backups are not counted in the storage quota.
KEPT_EXPORTS = 3
ARCHIVES_PER_HOUR = 10
# The upload limit is the storage quota plus this, or this plus 1 GiB without a quota (M13 §4).
UPLOAD_HEADROOM = 50 * 1024 * 1024
UNLIMITED_QUOTA_UPLOAD = 1024 * 1024 * 1024
# A deletion whose job did not finish is completed by the cleanup task after this long.
DELETION_GRACE = timedelta(hours=1)


def _matches(text: str | None, phrases: tuple[str, ...]) -> bool:
    return (text or "").strip().casefold() in phrases


async def _tempfile(state: State) -> Path:
    """A path in the data directory (not /tmp: backups can be large and /tmp may be RAM)."""
    root = Path(state.settings.data_dir) / "tmp"
    await anyio.Path(root).mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=root, suffix=".zip")
    os.close(fd)
    return Path(name)


async def _file_chunks(path: Path) -> AsyncIterator[bytes]:
    async with await anyio.open_file(path, "rb") as fh:
        while chunk := await fh.read(CHUNK):
            yield chunk


async def _once(data: bytes) -> AsyncIterator[bytes]:
    yield data


async def _download(ctx: Ctx, key: str, path: Path) -> None:
    async with await anyio.open_file(path, "wb") as out:
        async for chunk in get_storage(ctx).open(key):
            await out.write(chunk)


def _storage_key(user_id: str, archive_id: str) -> str:
    return f"users/{user_id}/portability/{archive_id}"


def _own(ctx: SyncCtx, archive_id: str, kind: str) -> PortabilityArchive:
    row = ctx.db.scalar(
        select(PortabilityArchive).where(
            PortabilityArchive.id == archive_id,
            PortabilityArchive.user_id == ctx.user_id,
            PortabilityArchive.kind == kind,
        )
    )
    if row is None:
        raise not_found("archive", archive_id)
    return row


# --- export ---------------------------------------------------------------------------------


def _export_out(row: PortabilityArchive) -> ExportOut:
    return ExportOut(
        id=row.id,
        status=row.status,  # pyright: ignore[reportArgumentType]
        include_files=row.include_files,
        include_credentials=row.sealed_credentials is not None,
        size_bytes=row.size_bytes,
        job_id=row.job_id,
        created_at=row.created_at,
        expires_at=row.expires_at,
    )


async def start_export(ctx: Ctx, inp: ExportStartInput) -> ExportOut:
    """Starts a backup. With a password, the credentials are sealed here and now, so that the
    password goes no further than this request."""
    if inp.credentials_password is None:
        return await ctx.run(_start_export, inp.include_files, None)
    auth.require_recent_auth(ctx)
    password = inp.credentials_password.get_secret_value()
    validate_password(password, ctx.user.email if ctx.user else None)
    found = await ctx.run(_credentials)
    if not found:
        raise AppError("portability.no_credentials", 409)
    return await ctx.run(_start_export, inp.include_files, await credentials.seal(found, password))


def _credentials(ctx: SyncCtx) -> credentials.Credentials:
    found = {a.module: a.credentials(ctx) for a in adapters() if a.credentials is not None}
    return {module: rows for module, rows in found.items() if rows}


def _running_export(ctx: SyncCtx, include_files: bool) -> PortabilityArchive | None:
    return ctx.db.scalar(
        select(PortabilityArchive)
        .where(
            PortabilityArchive.user_id == ctx.user_id,
            PortabilityArchive.kind == "export",
            PortabilityArchive.status == "pending",
            PortabilityArchive.include_files == include_files,
            PortabilityArchive.sealed_credentials.is_(None),
            PortabilityArchive.expires_at > ctx.now,
        )
        .limit(1)
    )


def _start_export(ctx: SyncCtx, include_files: bool, sealed: str | None) -> ExportOut:
    """Starts a backup, or returns the one of the same kind still being built. One with
    credentials is always its own: the password may be another."""
    if sealed is None and (running := _running_export(ctx, include_files)) is not None:
        return _export_out(running)
    ratelimit.hit(
        ctx.db,
        ctx.settings,
        ctx.now,
        "portability_export_user",
        ctx.user_id,
        limit=ARCHIVES_PER_HOUR,
        window=timedelta(hours=1),
    )
    row = PortabilityArchive(
        user_id=ctx.user_id,
        kind="export",
        status="pending",
        include_files=include_files,
        sealed_credentials=sealed,
        created_at=ctx.now,
        expires_at=ctx.now + EXPORT_TTL,
    )
    ctx.db.add(row)
    ctx.db.flush()
    job = enqueue(ctx, "portability.export", ExportJobInput(archive_id=row.id))
    row.job_id = job.id
    ctx.db.flush()
    return _export_out(row)


def list_exports(ctx: SyncCtx) -> list[ExportOut]:
    rows = ctx.db.scalars(
        select(PortabilityArchive)
        .where(
            PortabilityArchive.user_id == ctx.user_id,
            PortabilityArchive.kind == "export",
            PortabilityArchive.expires_at > ctx.now,
        )
        .order_by(PortabilityArchive.created_at.desc(), PortabilityArchive.id.desc())
        .limit(RECENT_EXPORTS)
    )
    return [_export_out(r) for r in rows]


def _db_revision(ctx: SyncCtx) -> str | None:
    """The database's migration (Alembic's `alembic_version`), which says the shape of what the
    adapters export (`upgrade.revision_of`)."""
    return ctx.db.scalar(text("SELECT version_num FROM alembic_version"))


async def build_export(ctx: JobCtx, archive_id: str) -> int:
    """Runs every adapter's export into a zip and stores it; returns its size."""
    row = await ctx.run(_own, archive_id, "export")
    path = await _tempfile(ctx.state)
    try:
        writer = ArchiveWriter(path, include_files=row.include_files)
        counts: dict[str, int] = {}
        modules: dict[str, int] = {}
        ordered = adapters()
        for index, adapter in enumerate(ordered):
            await ctx.check_cancelled()
            await ctx.stage("collecting", current=index, total=len(ordered))
            writer.module = adapter.module
            await ctx.call(adapter.export, writer)
            modules[adapter.module] = adapter.schema_version
            if adapter.module in writer.payloads:
                for entity, n in (await adapter.preview(writer.payloads[adapter.module])).items():
                    counts[f"{adapter.module}.{entity}"] = n
        if row.sealed_credentials is not None:
            writer.add_credentials(row.sealed_credentials)
        db_revision = await ctx.run(_db_revision)
        writer.finish(
            Manifest(
                format="semestra-backup",
                version=VERSION,
                exported_at=ctx.now,
                app_version=__version__,
                db_revision=db_revision,
                modules=modules,
                include_files=row.include_files,
                counts=counts,
            )
        )
        await ctx.stage("saving")
        key = _storage_key(ctx.user_id, row.id)
        stored = await get_storage(ctx).put(key, _file_chunks(path), "application/zip")
    finally:
        await anyio.Path(path).unlink(missing_ok=True)
    row.status = "ready"
    row.storage_key = stored.key
    row.size_bytes = stored.size
    row.expires_at = ctx.now + EXPORT_TTL
    delete_after_commit(ctx, await ctx.run(_drop_old_exports))
    return stored.size


def _drop_old_exports(ctx: SyncCtx) -> list[str | None]:
    """Writes the new export, then deletes the finished exports beyond `KEPT_EXPORTS`; returns
    their stored objects, to be deleted after the commit."""
    ctx.db.flush()
    ready = (
        ctx.db.scalars(
            select(PortabilityArchive)
            .where(
                PortabilityArchive.user_id == ctx.user_id,
                PortabilityArchive.kind == "export",
                PortabilityArchive.status == "ready",
            )
            .order_by(PortabilityArchive.created_at.desc(), PortabilityArchive.id.desc())
        )
    ).all()
    return _delete_archives(ctx, ready[KEPT_EXPORTS:])


def _delete_archives(ctx: SyncCtx, rows: Iterable[PortabilityArchive]) -> list[str | None]:
    """Deletes the rows; returns the objects they stored, for `delete_after_commit`."""
    rows = list(rows)
    for old in rows:
        ctx.db.delete(old)
    ctx.db.flush()
    return [old.storage_key for old in rows]


async def export_download(ctx: Ctx, archive_id: str) -> tuple[AsyncIterator[bytes], str, int]:
    row = await ctx.run(_own, archive_id, "export")
    if row.status != "ready" or row.storage_key is None or row.expires_at <= ctx.now:
        raise not_found("archive", archive_id)
    filename = f"semestra-backup-{row.created_at.date().isoformat()}.zip"
    return get_storage(ctx).open(row.storage_key), filename, row.size_bytes or 0


# --- import ---------------------------------------------------------------------------------


def upload_limit(settings: Settings) -> int:
    return (settings.user_storage_quota_bytes or UNLIMITED_QUOTA_UPLOAD) + UPLOAD_HEADROOM


def _upload_limit_error(settings: Settings) -> tuple[int, AppError]:
    limit = upload_limit(settings)
    return limit, AppError("portability.too_large", 413, limit_bytes=limit)


# Checked while the body arrives, before multipart parsing spools it to disk.
limit_upload("/me/imports", _upload_limit_error)


async def upload(ctx: Ctx, file: UploadFile) -> ImportOut:
    """Validates an uploaded backup, keeps it for the import and returns its preview. It
    replaces earlier uploads that were not imported: only the latest one can be started."""
    await ctx.run(_hit_upload_limit)
    limit = upload_limit(ctx.settings)
    path = await _tempfile(ctx.state)
    try:
        size = 0
        async with await anyio.open_file(path, "wb") as out:
            while chunk := await file.read(CHUNK):
                size += len(chunk)
                if size > limit:
                    raise AppError("portability.too_large", 413, limit_bytes=limit)
                await out.write(chunk)
        reader = await anyio.to_thread.run_sync(ArchiveReader, path)
        try:
            preview = await _preview(ctx, reader)
            sealed = reader.credentials()
        finally:
            reader.close()
        # The copy into storage happens before the first write, so no write lock is held while
        # it runs; backups are not counted against the quota (the import checks the files).
        archive_id = new_id()
        staged = await stage(
            ctx,
            _storage_key(ctx.user_id, archive_id),
            _file_chunks(path),
            cap=limit,
            too_large=AppError("portability.too_large", 413, limit_bytes=limit),
            quota=False,
            content_type="application/zip",
        )
    finally:
        await anyio.Path(path).unlink(missing_ok=True)
    async with discard_on_error(ctx, [staged.key]):
        replaced, row = await ctx.run(_save_upload, archive_id, preview, size, staged.key, sealed)
        delete_after_commit(ctx, replaced)
    return _import_out(row)


def _hit_upload_limit(ctx: SyncCtx) -> None:
    ratelimit.hit(
        ctx.db,
        ctx.settings,
        ctx.now,
        "portability_upload_user",
        ctx.user_id,
        limit=ARCHIVES_PER_HOUR,
        window=timedelta(hours=1),
    )


def _save_upload(
    ctx: SyncCtx,
    archive_id: str,
    preview: ImportPreview,
    size: int,
    storage_key: str,
    sealed: str | None,
) -> tuple[list[str | None], PortabilityArchive]:
    """Replaces the earlier uploads with this one; returns the objects of the replaced."""
    earlier = ctx.db.scalars(
        select(PortabilityArchive).where(
            PortabilityArchive.user_id == ctx.user_id,
            PortabilityArchive.kind == "import",
            PortabilityArchive.status.in_(("uploaded", "failed")),
        )
    )
    replaced = _delete_archives(ctx, earlier.all())
    row = PortabilityArchive(
        id=archive_id,
        user_id=ctx.user_id,
        kind="import",
        status="uploaded",
        preview=preview.model_dump(mode="json"),
        size_bytes=size,
        storage_key=storage_key,
        sealed_credentials=sealed,
        created_at=ctx.now,
        expires_at=ctx.now + UPLOAD_TTL,
    )
    ctx.db.add(row)
    ctx.db.flush()
    return replaced, row


def _account_locale(ctx: SyncCtx) -> str | None:
    """The language of the account a backup is restored into (`OlderArchive.account_locale`)."""
    user = ctx.db.get(AuthUser, ctx.user_id)
    return user.locale if user is not None else None


async def _preview(ctx: Ctx, reader: ArchiveReader) -> ImportPreview:
    manifest = reader.manifest
    payloads = Payloads(
        reader.payload, manifest, ctx.now, account_locale=await ctx.run(_account_locale)
    )
    counts: dict[str, dict[str, int]] = {}
    unknown: list[str] = []
    for module in sorted(manifest.modules):
        adapter = get_adapter(module)
        if adapter is None:
            unknown.append(module)
            continue
        adapter.check_version(manifest.modules[module])
        try:
            payload = payloads.payload(module)
            if payload is not None:
                counts[module] = await adapter.preview(payload)
        except (ValueError, TypeError, AttributeError, KeyError) as exc:
            raise invalid() from exc
    files_bytes = reader.files_size()
    remaining = await ctx.run(remaining_quota)
    return ImportPreview(
        exported_at=manifest.exported_at,
        app_version=manifest.app_version,
        include_files=manifest.include_files,
        include_credentials=reader.credentials() is not None,
        files_bytes=files_bytes,
        counts=counts,
        programs=_programs(payloads.payload("academics")),
        quota_exceeded=remaining is not None and files_bytes > remaining,
        unknown_modules=unknown,
    )


def _programs(payload: dict[str, Any] | None) -> list[ProgramPreview]:
    """The Program list of the preview, read from the academics payload."""
    if not payload:
        return []

    def rows(key: str) -> list[dict[str, Any]]:
        items = payload.get(key)
        return [r for r in items if isinstance(r, dict)] if isinstance(items, list) else []  # pyright: ignore[reportUnknownVariableType]

    terms, courses = rows("terms"), rows("courses")
    return [
        ProgramPreview(
            id=str(p.get("id")),
            name=str(p.get("name") or ""),
            term_count=sum(1 for t in terms if t.get("program_id") == p.get("id")),
            course_count=sum(1 for c in courses if c.get("program_id") == p.get("id")),
        )
        for p in sorted(
            rows("programs"), key=lambda p: (p.get("sort_order") or 0, str(p.get("name")))
        )
    ]


def _import_out(row: PortabilityArchive) -> ImportOut:
    return ImportOut(
        id=row.id,
        status=row.status,  # pyright: ignore[reportArgumentType]
        size_bytes=row.size_bytes,
        preview=ImportPreview.model_validate(row.preview),
        report=ImportReportOut.model_validate(row.report) if row.report else None,
        error_code=row.error_code,
        job_id=row.job_id,
        created_at=row.created_at,
        expires_at=row.expires_at,
    )


def _own_import(ctx: SyncCtx, archive_id: str) -> PortabilityArchive:
    return _own(ctx, archive_id, "import")


def get_import(ctx: SyncCtx, archive_id: str) -> ImportOut:
    return _import_out(_own_import(ctx, archive_id))


async def start_import(ctx: Ctx, inp: ImportStartInput) -> ImportOut:
    """Starts the import. The backup's credentials are opened here, so that a wrong password is
    told at once, before anything is replaced."""
    if inp.credentials_password is None:
        return await ctx.run(_start_import, inp, None)
    # Checked before the password too: opening the credentials is slow on purpose.
    row = await ctx.run(_startable, inp)
    if row.sealed_credentials is None:
        raise AppError("portability.no_credentials", 409)
    opened = await credentials.open_sealed(
        row.sealed_credentials, inp.credentials_password.get_secret_value()
    )
    return await ctx.run(_start_import, inp, credentials.keep(ctx.settings, opened))


def _startable(ctx: SyncCtx, inp: ImportStartInput) -> PortabilityArchive:
    row = _own_import(ctx, inp.id)
    if row.status not in ("uploaded", "failed") or row.storage_key is None:
        raise AppError("portability.import_not_ready", 409)
    if inp.mode == "replace" and not _matches(inp.confirmation, REPLACE_DATA_PHRASES):
        raise AppError("portability.confirmation_mismatch", 400)
    if ImportPreview.model_validate(row.preview).quota_exceeded and inp.mode == "merge":
        raise AppError("common.quota_exceeded", 413)
    return row


def _start_import(ctx: SyncCtx, inp: ImportStartInput, opened: str | None) -> ImportOut:
    row = _startable(ctx, inp)
    preview = ImportPreview.model_validate(row.preview)
    known = {p.id for p in preview.programs}
    program_ids = None if inp.program_ids is None else [p for p in inp.program_ids if p in known]
    job = enqueue(
        ctx,
        "portability.import",
        ImportJobInput(
            archive_id=row.id,
            mode=inp.mode,
            program_ids=program_ids,
            include_preferences=inp.include_preferences,
        ),
    )
    row.status = "importing"
    row.job_id = job.id
    row.error_code = None
    row.report = None
    row.opened_credentials = opened
    ctx.db.flush()
    return _import_out(row)


class _StagedFiles:
    """`FileSource` over the archive: copies files in (at most `copy_limit` bytes in all) before
    the rows are written, then hands them to the rows that keep them (at most `limit` bytes, set
    once the old data is gone) and removes the rest."""

    def __init__(self, ctx: Ctx, reader: ArchiveReader, copy_limit: int) -> None:
        self.ctx = ctx
        self.reader = reader
        self.copy_limit = copy_limit
        self.limit = copy_limit
        self.sizes: dict[str, int] = {}
        self.claimed: set[str] = set()
        self.texts: set[str] = set()
        self.texts_left = TEXTS_MAX_BYTES

    def has(self, key: str) -> bool:
        return self.reader.has_file(key)

    async def store(self, key: str, final_key: str, content_type: str) -> int:
        if not self.reader.has_file(key):
            raise invalid()
        self._check_key(final_key)
        stored = sum(self.sizes.values())
        self.sizes[final_key] = 0  # removed on failure even if the copy stops half-way
        try:
            # Closed also when the copy stops half-way: Windows deletes no archive still open.
            async with contextlib.aclosing(self.reader.open_file(key)) as body:
                obj = await get_storage(self.ctx).put(
                    final_key, body, content_type, max_bytes=self.copy_limit - stored
                )
        except AppError as exc:
            if exc.code != "common.quota_exceeded":
                raise
            raise AppError("common.quota_exceeded", 413, limit_bytes=self.copy_limit) from exc
        self.sizes[final_key] = obj.size
        return obj.size

    def claim(self, final_key: str) -> int | None:
        size = self.sizes.get(final_key)
        if size is None or final_key in self.claimed:
            return None
        if size > self.limit:
            raise AppError("common.quota_exceeded", 413, limit_bytes=self.limit)
        self.limit -= size
        self.claimed.add(final_key)
        return size

    async def read_text(self, key: str) -> bytes | None:
        data = await self.reader.read_text(key, min(TEXT_MAX_BYTES, self.texts_left))
        if data is not None:
            self.texts_left -= len(data)
        return data

    async def store_text(self, final_key: str, data: bytes) -> None:
        self._check_key(final_key)
        self.texts.add(final_key)
        await get_storage(self.ctx).put(final_key, _once(data), "application/json")

    def claim_text(self, final_key: str) -> bool:
        if final_key not in self.texts:
            return False
        self.claimed.add(final_key)
        return True

    def _check_key(self, final_key: str) -> None:
        if not final_key.startswith(f"users/{self.ctx.user_id}/"):
            raise ValueError("imported files must go under the user's storage prefix")

    async def _delete(self, keys: Iterable[str]) -> None:
        storage = get_storage(self.ctx)
        for key in keys:
            with contextlib.suppress(Exception):
                await storage.delete(key)

    async def discard(self) -> None:
        await self._delete([*self.sizes, *self.texts])

    async def discard_unclaimed(self) -> None:
        await self._delete(k for k in [*self.sizes, *self.texts] if k not in self.claimed)


async def run_import(ctx: JobCtx, archive_id: str, options: ImportOptions) -> None:
    """Two phases, so the write lock is held only while rows are written: first every file is
    copied in (adapters' `prepare`, no transaction open), then the rows go in one transaction."""
    row = await ctx.run(_own, archive_id, "import")
    if row.storage_key is None:
        raise invalid()
    if row.opened_credentials is not None:
        options.credentials = credentials.kept(ctx.settings, row.opened_credentials)
    path = await _tempfile(ctx.state)
    staged: _StagedFiles | None = None
    try:
        await ctx.stage("reading")
        await _download(ctx, row.storage_key, path)
        reader = await anyio.to_thread.run_sync(ArchiveReader, path)
        try:
            ordered = [a for a in adapters() if reader.manifest.modules.get(a.module) is not None]
            payloads = Payloads(
                reader.payload,
                reader.manifest,
                ctx.now,
                account_locale=await ctx.run(_account_locale),
                preferences=options.include_preferences,
            )
            for adapter in ordered:
                adapter.check_version(reader.manifest.modules[adapter.module])
            staged = _StagedFiles(
                ctx, reader, await ctx.run(_import_room, replacing=options.mode == "replace")
            )
            options.files = staged
            id_map = IdMap()
            await ctx.commit()  # nothing of this job's own reads stays open while copying
            await ctx.stage("copying")
            for adapter in ordered:
                payload = payloads.payload(adapter.module)
                if adapter.prepare is not None and payload is not None:
                    await ctx.check_cancelled()
                    await ctx.call(adapter.prepare, payload, id_map, options)
            # The last progress report: it is written in a separate transaction, which SQLite
            # would block once this job's transaction has started writing.
            await ctx.stage("importing")
            if options.mode == "replace":
                for adapter in reversed(adapters()):
                    await ctx.call(adapter.purge_content, options.include_preferences)
                await ctx.run(_flush)
            # What the rows may keep, now that a replace has removed the old files.
            staged.limit = await ctx.run(_import_room, replacing=False)
            imported: dict[str, dict[str, int]] = {}
            skipped: dict[str, dict[str, int]] = {}
            for adapter in ordered:
                await ctx.check_cancelled()
                payload = payloads.payload(adapter.module)
                if payload is None:
                    continue
                report = await ctx.call(adapter.import_, payload, id_map, options)
                imported[adapter.module] = dict(report.imported)
                if report.skipped:
                    skipped[adapter.module] = dict(report.skipped)
            # Every calendar may have changed: reminders are planned again, open ones refetch.
            await ctx.run(calendar.changed_everywhere, _tables())
            await ctx.run(_flush)
        finally:
            reader.close()
    except AppError:
        await _fail(ctx, staged)
        raise
    except (SQLAlchemyError, ValueError, TypeError, KeyError, AttributeError) as exc:
        log.warning("portability_import_invalid", archive_id=archive_id, error=repr(exc))
        await _fail(ctx, staged)
        raise invalid() from exc
    except BaseException:
        await _fail(ctx, staged)
        raise
    finally:
        await anyio.Path(path).unlink(missing_ok=True)

    row.status = "imported"
    row.report = ImportReportOut(imported=imported, skipped=skipped).model_dump(mode="json")
    delete_after_commit(ctx, [row.storage_key])
    row.storage_key = None
    row.sealed_credentials = row.opened_credentials = None
    assert staged is not None
    ctx.after_commit.append(staged.discard_unclaimed)
    # The importing page knows when its job ends; other tabs, devices and the desktop app's main
    # window only hear it from here (their UI state stays as read until they are reopened).
    resync_after_commit(ctx)
    await ctx.run(_flush)


def _flush(ctx: SyncCtx) -> None:
    ctx.db.flush()


def _import_room(ctx: SyncCtx, *, replacing: bool) -> int:
    """Bytes of files an import may store: what is left of the quota, or all of it when the
    import is about to replace the account's files. Without a quota, the upload's own cap."""
    quota = ctx.settings.user_storage_quota_bytes
    if quota == 0:
        return UNLIMITED_QUOTA_UPLOAD
    if replacing:
        return quota
    remaining = remaining_quota(ctx)
    return UNLIMITED_QUOTA_UPLOAD if remaining is None else remaining


async def _fail(ctx: JobCtx, staged: _StagedFiles | None) -> None:
    """Undoes a failed import's writes and copied files; `job_stopped` records why."""
    await ctx.rollback()
    if staged is not None:
        await staged.discard()


def job_stopped(ctx: SyncCtx, archive_id: str, job: CoreJob) -> None:
    """An export or import job ended failed or cancelled (in its handler, cancelled before it
    ran, or its worker died), so the archive does not stay pending or importing. Failed: it says
    why. Cancelled: an export made nothing and goes; an import was rolled back and can start
    again."""
    row = ctx.db.get(PortabilityArchive, archive_id)
    if row is None or row.job_id != job.id or row.status not in ("pending", "importing"):
        return
    row.opened_credentials = None
    if job.status != "cancelled":
        row.status = "failed"
        row.error_code = job.error_code or "common.internal"
    elif row.kind == "export":
        ctx.db.delete(row)
    else:
        row.status = "uploaded"
        row.error_code = None


async def discard_import(ctx: Ctx, archive_id: str) -> None:
    row = await ctx.run(_discard_import, archive_id)
    delete_after_commit(ctx, [row.storage_key])


def _discard_import(ctx: SyncCtx, archive_id: str) -> PortabilityArchive:
    row = _own_import(ctx, archive_id)
    if row.status == "importing":
        raise AppError("portability.import_running", 409)
    ctx.db.delete(row)
    ctx.db.flush()
    return row


# --- counts ---------------------------------------------------------------------------------


def data_counts(ctx: SyncCtx) -> DataCounts:
    """How many rows the user has in every table the adapters cover, exported or not (the user
    data purged with the account), in one query; for the data overview (M13 §7)."""
    every = adapters()
    parts = [
        select(literal(name).label("name"), func.count().label("n"))
        .select_from(table)
        .where(table.c.user_id == ctx.user_id)
        for name, table in ((n, Base.metadata.tables[n]) for a in every for n in a.tables)
    ]
    rows = ctx.db.execute(union_all(*parts)).all() if parts else []
    return DataCounts(
        tables={name: n for name, n in rows},
        limits={name: cap for a in every for name, cap in a.limits.items()},
    )


# --- account deletion -----------------------------------------------------------------------


def delete_account(ctx: SyncCtx, inp: AccountDeleteInput) -> JobOut:
    """Locks the account at once (signed out everywhere, tokens revoked, sign-in refused) and
    leaves deleting the data to a job."""
    user = ctx.user
    if user is None:
        raise AppError("common.unauthenticated", 401)
    if not inp.acknowledged or not _matches(inp.confirmation, DELETE_ACCOUNT_PHRASES):
        raise AppError("portability.confirmation_mismatch", 400)
    auth.require_recent_auth(ctx)
    email = user.email
    user.deleted_at = ctx.now
    # Free the address at once: signing up again must not wait for (or collide with) the job.
    user.email = None
    auth.revoke_all_for_user(ctx.db, user.id, ctx.now)
    job = enqueue(
        ctx,
        "portability.account_delete",
        AccountDeleteJobInput(email=email, locale=user.locale or ctx.locale),
        dedupe_key="portability.account_delete",
    )
    log.info("account_deletion_started", user_id=user.id)
    return JobOut.of(job)


async def purge_account(ctx: Ctx) -> None:
    """Every module's purge, dependants first, plus this module's own rows."""
    for adapter in reversed(adapters()):
        await ctx.call(adapter.purge)
    await ctx.run(_purge_own_rows)
    await ctx.run(calendar.unchanged, *_tables())  # the account goes, with its calendars


def _tables() -> list[str]:
    """Every table the adapters write."""
    return [table for adapter in adapters() for table in adapter.tables]


def _purge_own_rows(ctx: SyncCtx) -> None:
    ctx.db.execute(delete(PortabilityArchive).where(PortabilityArchive.user_id == ctx.user_id))
    ctx.db.flush()


async def finish_account_deletion(state: State, user_id: str) -> None:
    """The last step, after the data is gone: the stored files, then the auth rows (which
    cascade to anything left, the deletion job included)."""
    await state.storage.delete_prefix(f"users/{user_id}")
    await own_session(state, _delete_user, user_id)
    log.info("account_deleted", user_id=user_id)


def _delete_user(db: Session, user_id: str) -> None:
    db.execute(delete(AuthUser).where(AuthUser.id == user_id))
    db.commit()


async def send_deleted_email(state: State, email: str | None, locale: str) -> None:
    if email is None:
        return
    from semestra.core.i18n import render_email

    message = OutgoingEmail(
        email,
        render_email("account_deleted", locale, {}, web_origin=state.settings.public_web_origin),
        tags=(("category", "auth_notice"), ("purpose", "account_deleted")),
    )
    try:
        await state.auth_runtime.mailer.send(message)
    except Exception:
        log.exception("email_send_failed", template="account_deleted")


# --- cleanup --------------------------------------------------------------------------------


async def cleanup(ctx: Ctx) -> None:
    """Expired exports and uploads, and deletions whose job never finished."""
    storage = get_storage(ctx)
    expired = await ctx.run(_expired_archives)
    for row in expired:
        if row.status == "importing":
            continue
        if row.storage_key:
            with contextlib.suppress(Exception):
                await storage.delete(row.storage_key)
        await ctx.run(_delete_row, row)
    await ctx.commit()
    stuck = await ctx.run(_stuck_deletions)
    for user_id in stuck:
        await finish_account_deletion(ctx.state, user_id)


def _expired_archives(ctx: SyncCtx) -> Sequence[PortabilityArchive]:
    return ctx.db.scalars(
        select(PortabilityArchive).where(PortabilityArchive.expires_at <= ctx.now)
    ).all()


def _delete_row(ctx: SyncCtx, row: PortabilityArchive) -> None:
    ctx.db.delete(row)


def _stuck_deletions(ctx: SyncCtx) -> Sequence[str]:
    return ctx.db.scalars(
        select(AuthUser.id).where(
            AuthUser.deleted_at.is_not(None), AuthUser.deleted_at <= ctx.now - DELETION_GRACE
        )
    ).all()
