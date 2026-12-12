"""Folders that stand for places on a source (M07 §8): a source module (M09's sync of course
materials) puts each item in the folder of its place on the source, a module, a folder of the
files area or the page that links it, given from the top as (id on the source, name) pairs
(`folder_at`).

The folders are made on first need (or the course's own folder of that name is used), and
remembered by the ids of their place (`files_source_folders`), not its names: renamed on the
source, a place keeps its folder, which follows the new name unless the user renamed it; renamed
or moved by the user, it keeps being used. The user's choices win: once they deleted one, its
place's new items go to the folder above it, and nothing is made again under it.
"""

import json
from collections.abc import Sequence

from sqlalchemy import func, select

from semestra.core.context import SyncCtx
from semestra.core.errors import AppError
from semestra.modules.files import folders
from semestra.modules.files.models import FilesFolder, FilesSourceFolder
from semestra.modules.files.schemas import MAX_FOLDER_DEPTH
from semestra.modules.files.service import name_from_source

# Longest folder name made from a source's.
MAX_NAME = 120

# A level of a place: its id on the source and its name there.
Segment = tuple[str, str]


def clean_place(place: Sequence[Sequence[str]]) -> list[Segment]:
    """The levels a place makes folders for: named as items of a source are
    (`name_from_source`), levels without a name left out, at most `MAX_FOLDER_DEPTH` (the deeper
    ones are left out)."""
    levels = [
        (str(key), cleaned[:MAX_NAME].strip())
        for key, name in place
        if (cleaned := name_from_source(name))
    ]
    return levels[:MAX_FOLDER_DEPTH]


def place_names(place: Sequence[Sequence[str]]) -> list[str]:
    return [name for _, name in clean_place(place)]


def _key(levels: Sequence[Segment]) -> str:
    return json.dumps([key for key, _ in levels], ensure_ascii=False)


class SourceFolders:
    """A course's remembered folders of one source, for one run of its sync."""

    def __init__(self, course_id: str, source_kind: str, source_name: str) -> None:
        self.course_id = course_id
        self.source_kind, self.source_name = source_kind, source_name
        self._rows: dict[str, FilesSourceFolder] | None = None
        self._folders: dict[str, FilesFolder] = {}
        self._found: dict[str, str] = {}
        self._looked: dict[str, tuple[str | None, bool]] = {}
        self._named: set[str] = set()

    def _known(self, ctx: SyncCtx) -> dict[str, FilesSourceFolder]:
        if self._rows is None:
            rows = ctx.db.scalars(
                select(FilesSourceFolder).where(
                    FilesSourceFolder.user_id == ctx.user_id,
                    FilesSourceFolder.course_id == self.course_id,
                    FilesSourceFolder.source_kind == self.source_kind,
                )
            )
            self._rows = {r.path: r for r in rows}
            # Their folders, in one read: each place of a run's items would otherwise look
            # its folder up on its own.
            ids = [r.folder_id for r in self._rows.values() if r.folder_id is not None]
            if ids:
                self._folders = {
                    f.id: f
                    for f in ctx.db.scalars(
                        select(FilesFolder).where(
                            FilesFolder.user_id == ctx.user_id,
                            FilesFolder.course_id == self.course_id,
                            FilesFolder.id.in_(ids),
                        )
                    )
                }
        return self._rows

    def existing(self, ctx: SyncCtx, place: Sequence[Sequence[str]]) -> tuple[str | None, bool]:
        """The folder the place's items would go in now, without making any (None: the top
        level), and whether `folder_at` would make none (False: some are still to make)."""
        levels = clean_place(place)
        key = _key(levels)
        if key not in self._looked:
            self._looked[key] = self._walk(ctx, levels, make=False)
        return self._looked[key]

    def folder_at(self, ctx: SyncCtx, place: Sequence[Sequence[str]]) -> str | None:
        """The folder of the place, made where missing (None: the top level)."""
        self._looked.clear()
        return (self._walk(ctx, clean_place(place), make=True))[0]

    def names_followed(self, ctx: SyncCtx, place: Sequence[Sequence[str]]) -> bool:
        """Whether `follow_names` would do nothing now: every folder of the place has the name
        the source has for it, the user renamed it, or it was followed already this run."""
        return not self._renames(ctx, place)

    def follow_names(self, ctx: SyncCtx, place: Sequence[Sequence[str]]) -> None:
        """The place's folders made before take the names the source has for them now (see
        `_follow_name`); none is made."""
        for key, row, folder, name in self._renames(ctx, place):
            self._named.add(key)
            self._follow_name(ctx, row, folder, name)

    def _renames(
        self, ctx: SyncCtx, place: Sequence[Sequence[str]]
    ) -> list[tuple[str, FilesSourceFolder, FilesFolder, str]]:
        """The folders of the place still to take the source's name, top down: their key, row,
        folder and the new name. One list for `names_followed` and `follow_names`, so they
        cannot disagree. Followed once this run (`_named`) counts as done even when the folder
        kept its name because another there has it: `row.name` stays the name the folder was
        made with, so that the user's own rename is still told from the source's, and a later
        run tries again once the clash is gone."""
        known = self._known(ctx)
        levels = clean_place(place)
        pending = []
        for depth in range(1, len(levels) + 1):
            key = _key(levels[:depth])
            row = known.get(key)
            if row is None or row.folder_id is None:
                break
            folder = self._folders.get(row.folder_id)
            if folder is None:
                break
            name = levels[depth - 1][1]
            if key not in self._named and _renamed_on_source(row, folder, name):
                pending.append((key, row, folder, name))
        return pending

    def _walk(self, ctx: SyncCtx, levels: list[Segment], *, make: bool) -> tuple[str | None, bool]:
        known = self._known(ctx)
        parent: str | None = None
        for depth in range(1, len(levels) + 1):
            key, name = _key(levels[:depth]), levels[depth - 1][1]
            if (cached := self._found.get(key)) is not None:
                parent = cached
                continue
            row = known.get(key)
            if row is not None:
                there = row.folder_id is not None and self._folders.get(row.folder_id)
                if not there:
                    return parent, True  # the user deleted it: its items go to the folder above
                if make:
                    self._follow_name(ctx, row, there, name)
                parent = row.folder_id
                if make and parent is not None:
                    self._found[key] = parent
                continue
            folder = _child_named(ctx, self.course_id, parent, name)
            if folder is None:
                if not make:
                    return parent, False
                try:
                    made = folders.create_folder(ctx, self.course_id, name, parent)
                except AppError as exc:
                    if exc.code != "files.folder_depth":
                        raise
                    return parent, True  # the user moved the folder above too deep
                folder_id = made.id
                if (row_made := ctx.db.get(FilesFolder, folder_id)) is not None:
                    self._folders[folder_id] = row_made  # just added: no read
            else:
                folder_id = folder.id
                self._folders[folder_id] = folder
            if make:
                row = FilesSourceFolder(
                    user_id=ctx.user_id,
                    course_id=self.course_id,
                    source_kind=self.source_kind,
                    path=key,
                    name=name,
                    source_name=self.source_name,
                    folder_id=folder_id,
                )
                ctx.db.add(row)
                known[key] = row
                self._found[key] = folder_id
            parent = folder_id
        return parent, True

    def _follow_name(
        self, ctx: SyncCtx, row: FilesSourceFolder, folder: FilesFolder, name: str
    ) -> None:
        """The place was renamed on the source: its folder takes the new name, unless the user
        renamed it (or another folder there has that name)."""
        if not _renamed_on_source(row, folder, name):
            return
        try:
            folders.update_folder(ctx, folder.id, {"name"}, name, None)
        except AppError as exc:
            if exc.code != "files.folder_name_taken":
                raise
            return
        row.name = name


def _renamed_on_source(row: FilesSourceFolder, folder: FilesFolder, name: str) -> bool:
    """Whether the place's folder is to take the source's new name: the source renamed it and
    the user did not."""
    return name != row.name and folder.name == row.name


def _child_named(
    ctx: SyncCtx, course_id: str, parent_id: str | None, name: str
) -> FilesFolder | None:
    return ctx.db.scalar(
        select(FilesFolder).where(
            FilesFolder.user_id == ctx.user_id,
            FilesFolder.course_id == course_id,
            FilesFolder.parent_id == parent_id
            if parent_id is not None
            else FilesFolder.parent_id.is_(None),
            func.lower(FilesFolder.name) == name.lower(),
        )
    )
