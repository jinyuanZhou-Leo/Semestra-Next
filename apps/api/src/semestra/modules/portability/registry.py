"""Module export/import adapters (M13 §3).

Every module that stores user data registers one adapter with `register_portability`, usually
from `modules/<module>/portability.py` imported by its package. Most modules describe their
tables with `tables.table_adapter(...)`; a module with special rules writes the callbacks itself
(see `plugins_builtin/portability.py`).

* `export(ctx, writer)` calls `writer.write_json(obj)` once (it becomes `data/<module>.json`) and
  `await writer.add_file(key, stream)` for each stored file it wants in the archive, and
  `await writer.add_text(key, data)` for what was read in it.
* `import_(ctx, payload, id_map, options)` writes the module's rows and returns a report with
  `imported` and `skipped` counts per entity. `id_map` maps every archive id to the id it got
  here; ids of rows that were left out on purpose are in `id_map.excluded`.
* `preview(payload)` counts what the payload holds per entity.
* `credentials(ctx)` gives the secrets of the module's rows, by row id, for a backup the user
  asked to hold them (`credentials.py`), each with where it is sent. They never go through
  `write_json`; `import_` finds them again with `options.credential(module, archive_id, goes_to)`.
* `purge(ctx)` deletes all of the user's rows in the module (account deletion).
* `purge_content(ctx, preferences)` deletes what a "replace" import replaces: the data that goes
  into backups, preferences only when they are imported too. Defaults to `purge`.
* `upgrades[n](payload, archive)` turns the module's payload of schema version `n` into version
  `n + 1`, so backups of older versions can be restored (`upgrade.py`). A step is a pure function
  of the archive, like a migration of the module's tables: it may read other modules' payloads
  (already brought to their current version) through `archive.payload(module)`. Versions the
  steps do not lead up from are refused with `portability.unsupported_version`.

A migration that changes what a module exports without a new schema version (the versions stay
where they are since 2.0, owner 2026-11-18) adds a step of the same number with
`register_reshape(revision, module, step)`: it turns the payload of a backup made before that
migration into the shape after it, as the migration turned the tables. A backup's manifest names
the migration its database was at (`db_revision`; for backups made before it did, the release's,
`upgrade.revision_of`), and only the steps after it run, in order (`upgrade.py`).

`tables` names the database tables the adapter is responsible for; a test checks that every
table with a `user_id` column belongs to one adapter and is empty for the user after `purge`.
"""

import inspect
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Protocol
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError


class Writer(Protocol):
    # Whether the archive takes files and their texts; `add_file` and `add_text` do nothing if not.
    include_files: bool

    def write_json(self, obj: Any) -> None: ...

    async def add_file(self, key: str, stream: Any) -> None: ...

    async def add_text(self, key: str, data: bytes) -> None: ...


class FileSource(Protocol):
    """The archive's `files/` during an import.

    Copying files must not happen while the import holds SQLite's write lock (every user's
    saves would wait), so it happens first: an adapter's `prepare` calls `store` for each file,
    under a key it chooses (pre-assigning the new row id in the `IdMap` if the key needs it).
    Its `import_` then calls `claim` for each file it keeps; claimed files count against the
    user's quota, and files nobody claimed (their rows were skipped) are deleted afterwards, as
    is everything stored when the import fails.

    A file's text goes the same way (`read_text` and `store_text` in `prepare`, `claim_text` in
    `import_`), but takes no quota, and one that is missing, too large or past what a restore
    takes in all is None: the file is read again instead."""

    def has(self, key: str) -> bool: ...

    async def store(self, key: str, final_key: str, content_type: str) -> int: ...

    def claim(self, final_key: str) -> int | None: ...

    async def read_text(self, key: str) -> bytes | None: ...

    async def store_text(self, final_key: str, data: bytes) -> None: ...

    def claim_text(self, final_key: str) -> bool: ...


class Secret(BaseModel):
    """A credential of a backup and where it is sent (a provider's kind and address). Both are
    sealed: the rows beside them in the archive are not, so whoever has the file could otherwise
    point a row elsewhere and have the restored secret sent there."""

    value: str
    goes_to: dict[str, Any]


@dataclass
class ImportOptions:
    mode: Literal["merge", "replace"]
    # Archive ids of the Programs to import; None imports all of them.
    program_ids: frozenset[str] | None
    include_preferences: bool
    files: FileSource | None = None
    # The backup's credentials, when it has them and the user gave its password.
    credentials: Mapping[str, Mapping[str, Secret]] = field(default_factory=lambda: {})

    def credential(self, module: str, archive_id: Any, goes_to: Mapping[str, Any]) -> str | None:
        """The secret of the row with this id in the archive, if it is to be restored. `goes_to` is
        where the row being written would send it: None when it was made for somewhere else."""
        found = self.credentials.get(module, {}).get(archive_id)
        return found.value if found is not None and found.goes_to == dict(goes_to) else None


class IdMap(dict[str, str]):
    """Archive id → new id, shared by all modules of one import. `excluded` holds archive ids
    of rows left out on purpose (a Program that was not selected, preferences not imported), so
    their dependants are left out silently instead of being reported as skipped."""

    def __init__(self) -> None:
        super().__init__()
        self.excluded: set[str] = set()


class Report(Protocol):
    imported: dict[str, int]
    skipped: dict[str, int]


@dataclass
class ImportReport:
    imported: dict[str, int] = field(default_factory=lambda: {})
    skipped: dict[str, int] = field(default_factory=lambda: {})


# Each callback may be written either way (`async def f(ctx: Ctx, ...)` or `def f(ctx: SyncCtx,
# ...)`); portability calls them with `ctx.call`.
ExportFn = Callable[[Ctx, Writer], Awaitable[None]] | Callable[[SyncCtx, Writer], None]
# Runs before any row is written, outside the import's write transaction (see `FileSource`).
PrepareFn = (
    Callable[[Ctx, dict[str, Any], IdMap, ImportOptions], Awaitable[None]]
    | Callable[[SyncCtx, dict[str, Any], IdMap, ImportOptions], None]
)
ImportFn = (
    Callable[[Ctx, dict[str, Any], Mapping[str, str], Any], Awaitable[Report]]
    | Callable[[SyncCtx, dict[str, Any], Mapping[str, str], Any], Report]
)
# Takes no ctx; `register_portability` wraps it so that it is always awaited.
PreviewFn = (
    Callable[[dict[str, Any]], Awaitable[dict[str, int]]]
    | Callable[[dict[str, Any]], dict[str, int]]
)
# Row id → secret, of the rows that have one this server can read.
CredentialsFn = Callable[[SyncCtx], dict[str, Secret]]
PurgeFn = Callable[[Ctx], Awaitable[None]] | Callable[[SyncCtx], None]
PurgeContentFn = Callable[[Ctx, bool], Awaitable[None]] | Callable[[SyncCtx, bool], None]


class OlderArchive(Protocol):
    """What an upgrade or reshape step sees of the archive it converts."""

    # When the import runs (what a migration would call "now").
    now: datetime
    # Whether the account's own settings and preferences are imported (`include_preferences`).
    preferences: bool
    # The language of the account the backup is restored into (`auth_users.locale`, the one it
    # signed up in): a backup holds no account row, and this is the language that account's own
    # rows are read by (migration 0114 reads a preference that followed the browser by it).
    account_locale: str | None

    def payload(self, module: str) -> dict[str, Any] | None:
        """Another module's payload: for an upgrade step, at that module's current schema
        version; for a reshape step, as it was before that step's migration."""
        ...


def older_zone(name: Any) -> ZoneInfo:
    """A Program's time zone as an older archive kept it: UTC when it is missing or unknown."""
    try:
        return ZoneInfo(str(name))
    except ZoneInfoNotFoundError, ValueError:
        return ZoneInfo("UTC")


def payload_rows(payload: Mapping[str, Any] | None, key: str) -> list[dict[str, Any]]:
    """The rows of table `key` in an archive payload, leaving out what is not a row."""
    return [r for r in (payload or {}).get(key) or [] if isinstance(r, dict)]  # pyright: ignore[reportUnknownVariableType]


UpgradeFn = Callable[[dict[str, Any], OlderArchive], dict[str, Any]]


@dataclass(frozen=True)
class Adapter:
    module: str
    schema_version: int
    depends_on: tuple[str, ...]
    export: ExportFn
    import_: ImportFn
    preview: Callable[[dict[str, Any]], Awaitable[dict[str, int]]]
    purge: PurgeFn
    purge_content: PurgeContentFn
    tables: tuple[str, ...]
    prepare: PrepareFn | None = None
    credentials: CredentialsFn | None = None
    # Row caps by table name (e.g. Sem memories), for the data overview.
    limits: Mapping[str, int] = field(default_factory=lambda: {})
    # Version n → n + 1 of the payload, for backups made by older versions.
    upgrades: Mapping[int, UpgradeFn] = field(default_factory=lambda: {})

    @property
    def oldest_version(self) -> int:
        """The oldest payload version the steps lead up from."""
        version = self.schema_version
        while version - 1 in self.upgrades:
            version -= 1
        return version

    def check_version(self, version: int) -> None:
        """Refuses a backup whose data for this module this version cannot read."""
        if not self.oldest_version <= version <= self.schema_version:
            raise AppError(
                "portability.unsupported_version", 400, version=f"{self.module} {version}"
            )


_adapters: dict[str, Adapter] = {}


def register_portability(
    *,
    module: str,
    schema_version: int,
    depends_on: tuple[str, ...] = (),
    export: ExportFn,
    import_: ImportFn,
    preview: PreviewFn,
    purge: PurgeFn,
    purge_content: PurgeContentFn | None = None,
    tables: tuple[str, ...] = (),
    prepare: PrepareFn | None = None,
    credentials: CredentialsFn | None = None,
    limits: Mapping[str, int] | None = None,
    upgrades: Mapping[int, UpgradeFn] | None = None,
) -> None:
    if module in _adapters:
        raise ValueError(f"duplicate portability adapter {module!r}")
    if any(not 1 <= n < schema_version for n in upgrades or {}):
        raise ValueError(f"{module}: upgrade steps go from 1 to {schema_version - 1}")

    async def purge_all(ctx: Ctx, preferences: bool) -> None:
        del preferences
        await ctx.call(purge)

    async def preview_of(payload: dict[str, Any]) -> dict[str, int]:
        result = preview(payload)
        return await result if inspect.isawaitable(result) else result

    _adapters[module] = Adapter(
        module=module,
        schema_version=schema_version,
        depends_on=tuple(depends_on),
        export=export,
        import_=import_,
        preview=preview_of,
        purge=purge,
        purge_content=purge_content or purge_all,
        tables=tuple(tables),
        prepare=prepare,
        credentials=credentials,
        limits=dict(limits or {}),
        upgrades=dict(upgrades or {}),
    )


# Migration revision → module → the step reading that module's payload of an older backup as the
# migration changed its tables.
_reshapes: dict[str, dict[str, UpgradeFn]] = {}


def register_reshape(revision: str, module: str, step: UpgradeFn) -> None:
    """A step of migration `revision` for `module`'s payload (see the module docstring). A
    module may reshape another's payload when its migration changed that module's rows (M09's
    settings live in M11's)."""
    if not (revision.isdigit() and len(revision) == 4):
        raise ValueError(f"reshape steps are named by their migration (0060), not {revision!r}")
    if module in _reshapes.setdefault(revision, {}):
        raise ValueError(f"duplicate reshape step {revision} for {module!r}")
    _reshapes[revision][module] = step


def reshapes() -> dict[str, dict[str, UpgradeFn]]:
    return _reshapes


def adapters() -> list[Adapter]:
    """All adapters, dependencies first (the import order; purge runs it backwards).
    Dependencies on modules without an adapter are ignored."""
    ordered: list[Adapter] = []
    state: dict[str, Literal["visiting", "done"]] = {}

    def visit(name: str) -> None:
        if state.get(name) == "done" or name not in _adapters:
            return
        if state.get(name) == "visiting":
            raise ValueError(f"portability adapters depend on each other in a cycle ({name})")
        state[name] = "visiting"
        for dep in _adapters[name].depends_on:
            visit(dep)
        state[name] = "done"
        ordered.append(_adapters[name])

    for name in sorted(_adapters):
        visit(name)
    return ordered


def get_adapter(module: str) -> Adapter | None:
    return _adapters.get(module)
