"""Names behind ids, for people (M12 §6.1, §3.5): the assistant's chat says "Lab 3", never an id.

Each module names its own records here, in its own package (`<module>/labels.py`): `resolver`
registers how ids of one argument become names, `owned_names` builds the usual one (one query for
all the ids, the user's own rows only). What a write's confirmation card compares before → after
is declared on the capability (`@capability(record=...)`, a `Loader`). `choices` registers what
a person can pick from for an argument, for an MCP client that asks the user (M12 §5 "forms").
"""

from collections.abc import Awaitable, Callable, Iterable
from typing import Any

from sqlalchemy import inspect, select
from sqlalchemy.orm import Mapper

from semestra.core.context import Ctx, SyncCtx
from semestra.core.errors import AppError

# Each may be written either way (`async def` taking `Ctx`, or `def` taking `SyncCtx`); callers
# use `ctx.call`.
# (ctx, ids, the call's arguments) → id → label
type Resolver = (
    Callable[[Ctx, list[str], dict[str, Any]], Awaitable[dict[str, str]]]
    | Callable[[SyncCtx, list[str], dict[str, Any]], dict[str, str]]
)
# (ctx, id) → the record an update is about, as stored (None when it is not the user's)
type Loader = Callable[[Ctx, str], Awaitable[Any]] | Callable[[SyncCtx, str], Any]

# (ctx, the call's arguments so far) → (id, label) for each record the user can pick, best first
type Choices = (
    Callable[[Ctx, dict[str, Any]], Awaitable[list[tuple[str, str]]]]
    | Callable[[SyncCtx, dict[str, Any]], list[tuple[str, str]]]
)

_CHOICES: dict[str, Choices] = {}

# Keyed by (a capability name or a prefix of it such as its module, or None for any; the
# argument's name without `_id`/`_ids`). The longest prefix wins.
_RESOLVERS: dict[tuple[str | None, str], Resolver] = {}


def resolver(field: str, module: str | None = None) -> Callable[[Resolver], Resolver]:
    """Registers how ids in `<field>_id`/`<field>_ids` arguments are named, for every capability
    or those under `module` (a capability name or a prefix of it)."""

    def register(fn: Resolver) -> Resolver:
        _RESOLVERS[(module, field)] = fn
        return fn

    return register


def registered() -> list[tuple[str | None, str, Resolver]]:
    """Every resolver, as (capability prefix, field, resolver)."""
    return [(module, field, fn) for (module, field), fn in _RESOLVERS.items()]


def lookup(capability: str, field: str) -> Resolver | None:
    parts = capability.split(".")
    for n in range(len(parts), 0, -1):
        found = _RESOLVERS.get((".".join(parts[:n]), field))
        if found is not None:
            return found
    return _RESOLVERS.get((None, field))


def choices(field: str) -> Callable[[Choices], Choices]:
    """Registers what the user can pick from for a `<field>_id` argument: when a call leaves
    it out, an MCP client that can show forms asks the user to pick one."""

    def register(fn: Choices) -> Choices:
        _CHOICES[field] = fn
        return fn

    return register


def choices_for(field: str) -> Choices | None:
    return _CHOICES.get(field)


def owned_names(model: type[Any], name: Callable[[Any], str | None]) -> Resolver:
    """Names of the user's own rows of `model`, read in one query."""
    mapper: Mapper[Any] = inspect(model, raiseerr=True)
    key = mapper.get_property_by_column(mapper.primary_key[0]).key

    def resolve(ctx: SyncCtx, ids: list[str], args: dict[str, Any]) -> dict[str, str]:
        if not ids:
            return {}
        rows = ctx.db.scalars(
            select(model).where(getattr(model, key).in_(set(ids)), model.user_id == ctx.user_id)
        )
        return {getattr(row, key): label for row in rows if (label := name(row))}

    return resolve


def owned_row(model: type[Any]) -> Loader:
    """The user's own row of `model` by id."""

    def load(ctx: SyncCtx, id_: str) -> Any:
        row = ctx.db.get(model, id_)
        return row if row is not None and row.user_id == ctx.user_id else None

    return load


async def each(ids: Iterable[str], label: Callable[[str], Awaitable[str | None]]) -> dict[str, str]:
    """Names one id at a time, for labels that need more than one row (a meeting with its
    course); ids that are not the user's are left out."""
    out: dict[str, str] = {}
    for id_ in ids:
        try:
            found = await label(id_)
        except AppError:
            continue
        if found:
            out[id_] = found
    return out
