"""Capability registry (M00 §3.6): define a business operation once, get REST + agent + MCP.

Only the pieces other modules need today are here: registration, the HTTP route generator,
and `registry.list/get/invoke`. The agent/MCP front-ends (M12) consume the registry only.
"""

import inspect
import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from functools import cached_property
from typing import (
    Annotated,
    Any,
    Literal,
    Protocol,
    cast,
    get_args,
    get_origin,
    get_type_hints,
)

from fastapi import Body, Depends, FastAPI, Path, Query
from fastapi.openapi.utils import get_openapi
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, ValidationError, create_model
from sqlalchemy.exc import IntegrityError
from starlette.routing import BaseRoute, Match, compile_path
from starlette.types import Receive, Scope, Send

from semestra.core import agent_output
from semestra.core.context import (
    AuthInfo,
    CapabilityRequest,
    Ctx,
    SyncCtx,
    get_capability_request,
    get_http_capability_request,
    is_async,
    refuse_awaitable,
    run_after_commit,
)
from semestra.core.db import is_duplicate
from semestra.core.errors import AppError, validation_error
from semestra.core.labels import Loader

Effect = Literal["read", "write", "destructive"]
Surface = Literal["http", "agent", "mcp"]
ALL_SURFACES: tuple[Surface, ...] = ("http", "agent", "mcp")
# Who an argument is for, when not everyone: `Field(json_schema_extra=HTTP_ONLY)` is for the app
# only (a cache bypass, say), `only_on("http", "agent")` for whoever has conversation attachments.
# The schema of any other surface leaves it out, at any depth, and a call that sends it anyway is
# refused like an unknown argument. `only_on_values` does the same for some values of an enum.
_ONLY_ON = "x-only-on"
_ONLY_ON_VALUES = "x-only-on-values"


def only_on(*surfaces: Surface) -> dict[str, Any]:
    return {_ONLY_ON: list(surfaces)}


def only_on_values(values: Mapping[str, tuple[Surface, ...]]) -> dict[str, Any]:
    return {_ONLY_ON_VALUES: {value: list(surfaces) for value, surfaces in values.items()}}


HTTP_ONLY: dict[str, Any] = only_on("http")


def offered(prop: Mapping[str, Any], surface: Surface) -> bool:
    """Whether an argument, by its JSON schema (or a field's `json_schema_extra`), is there for
    callers on `surface`."""
    return surface in prop.get(_ONLY_ON, ALL_SURFACES)


def withheld_values(prop: Mapping[str, Any], surface: Surface) -> set[str]:
    """The values of an enum argument that callers on `surface` do not have."""
    values: dict[str, list[Surface]] = prop.get(_ONLY_ON_VALUES, {})
    return {value for value, surfaces in values.items() if surface not in surfaces}


def withheld_fields(model: type[BaseModel], surface: Surface) -> set[str]:
    """The fields of `model` that callers on `surface` do not have, for a module that takes or
    returns one as a plain dict, where the checks here cannot see it."""
    fields = model.model_fields.items()
    return {n for n, f in fields if not offered(_marks(f.json_schema_extra), surface)}


def _marks(extra: object) -> dict[str, Any]:
    return cast(dict[str, Any], extra) if isinstance(extra, dict) else {}


# What a capability's parts may be while modules move to synchronous code: an
# `async def` taking a `Ctx`, or a `def` taking a `SyncCtx`, entered with `Ctx.run`.
type Part[*A, R] = Callable[[Ctx, *A], Awaitable[R]] | Callable[[SyncCtx, *A], R]
type Handler = Part[Any, Any]


class HandlerDecorator(Protocol):
    """Registers a capability and returns the function as written (sync or async)."""

    def __call__[F: Handler](self, fn: F, /) -> F: ...


# Names only a module knows, written `{name}` in text the model reads (a capability's summary and
# description, a skill's description and body) and filled in from `register_term`: the LMS
# module names the platforms its providers connect to ("LMS (Canvas)"), so a student who says
# "Canvas" finds its tools without shared code naming a platform. Unknown names stay as written.
_terms: dict[str, Callable[[], str]] = {}
_TERM = re.compile(r"\{([a-z][a-z0-9_]*)\}")


def register_term(name: str, value: Callable[[], str]) -> None:
    _terms[name] = value


def expand_terms(text: str) -> str:
    return _TERM.sub(lambda m: _terms[m[1]]() if m[1] in _terms else m[0], text)


class NoInput(BaseModel):
    """Input model for capabilities that take no arguments."""


@dataclass(frozen=True)
class Http:
    method: Literal["GET", "POST", "PUT", "PATCH", "DELETE"]
    path: str


@dataclass(frozen=True)
class Conflict:
    """One disagreement between a write and the user's data (`Capability.conflicts`).

    `overwrite`: `field` of `subject` is `before` in Semestra and would become `after`.
    `duplicate`: `subject` is already there; the call would add another one. `keep` is what
    happens unless the user chooses otherwise. `subject` is the user's own words (a course code,
    an assessment's title); whoever asks words the rest in the user's language."""

    key: str
    subject: str
    kind: Literal["overwrite", "duplicate"]
    field: str | None = None
    before: Any = None
    after: Any = None
    keep: bool = True


@dataclass(frozen=True)
class Capability:
    name: str
    summary: str
    description: str
    effect: Effect
    http: Http | None
    expose: tuple[Surface, ...]
    tags: tuple[str, ...]
    agent_core: bool
    public: bool
    plugin_id: str | None
    # Agent/MCP callers get only these output fields (HTTP callers get everything); `a.b` keeps
    # field `b` of the object in field `a`.
    agent_output_fields: tuple[str, ...] | None
    # The `fields` agent/MCP callers get when they ask for none (list items keep only these).
    agent_default_fields: tuple[str, ...] | None
    input_model: type[BaseModel]
    output_model: type[BaseModel]
    handler: Part[Any, BaseModel]
    preview: Part[Any, Any] | None = field(default=None, compare=False)
    # Rules the handler would refuse the input for, checked before anything runs: an agent's
    # write is refused before its confirmation card is shown, not after the user approved it.
    check: Part[Any, None] | None = field(default=None, compare=False)
    # Results quote text other people wrote (files, LMS content): agents get them marked as
    # untrusted, and the description says so.
    untrusted: bool = False
    # An update of one record: (the argument holding its id, how it is read). The agent's
    # confirmation card shows each sent field as stored before → after (`core.labels`).
    record: tuple[str, Loader] | None = field(default=None, compare=False)
    # An MCP client that can show forms asks the user before this write runs (deletes always
    # are): True, every time (applying a reviewed plan, like an import's commit); argument names,
    # when those arguments together list more than one record (a batch).
    confirm: bool | tuple[str, ...] = False
    # Sem always asks before this write, even when the user lets it make such changes without
    # asking (a routine: what runs later on its own is never set up unseen).
    always_ask: bool = False
    # This write only prepares something the user still reviews before anything takes effect
    # (an import to review): a routine allowed to create drafts may make it (M12 自动任务 · 权限).
    draft: bool = False
    # False: a write that changes none of the user's data, only Sem's own notes (its memory) or
    # how it reaches the user (a notification, a routine run's quiet mark). Sem runs it without
    # a card, a routine may run it whatever its permission, and it is not shown as a change.
    changes_data: bool = True
    # A write that replaces the whole of one thing the user made, with no way back in Semestra: a
    # grading scale's table, a sticky note's text, which LMS course a course is linked to. An
    # update of some of a record's fields (a to-do's notes, a term's breaks) is not one. MCP
    # clients are told it is destructive, like a delete, so they ask the user; Sem's card shows
    # the change as for any write.
    overwrites: bool = False
    # Reaches a service outside Semestra (the user's LMS), told to MCP clients (`openWorldHint`).
    external: bool = False
    # Where what the call would write disagrees with what the user has (an import's field that
    # differs from the course, an assessment that is already there). An MCP client that can show
    # forms lets the user choose for each one before it runs; `resolve_conflicts` records the
    # choices (key → keep what is there) in the caller's transaction, then the call runs.
    conflicts: Part[Any, list[Conflict]] | None = field(default=None, compare=False)
    resolve_conflicts: Part[Any, dict[str, bool], None] | None = field(default=None, compare=False)

    @property
    def operation_id(self) -> str:
        head, *rest = re.split(r"[._]", self.name)
        return head + "".join(p.capitalize() for p in rest)


# Returns the plugin ids the ctx user has installed (registered by M10's plugins module).
# Synchronous: it only reads the database, and `require_plugin` runs in synchronous code.
PluginGate = Callable[[SyncCtx], set[str]]


# Raises when the user has not allowed their personal access tokens this capability (M12
# registers the "allow MCP clients to delete" preference). Runs for every token call, whether it
# came over `/mcp` or a REST route.
class TokenPolicy(Protocol):
    """What happens around calls made with a personal access token (M12 §5)."""

    async def check(self, ctx: Ctx, cap: Capability) -> None:
        """Refuses a call the token's scope allows but the user's settings do not."""
        ...

    async def write(
        self, ctx: Ctx, cap: Capability, inp: BaseModel, run: Callable[[], Awaitable[Any]]
    ) -> Any:
        """Runs a change (`run`), in the caller's transaction, and keeps a record of it."""
        ...


# Fills an argument an agent or MCP client left out from the call's context (M02 registers
# `program_id`: the Program the user is in, or their only one). None leaves it missing.
ContextDefault = Part[str | None]


@dataclass(frozen=True)
class ContextArg:
    fill: ContextDefault
    # Appended to the field's description in the schema each surface gets: an agent works in a
    # Program, an MCP client does not.
    notes: dict[Surface, str]


class Registry:
    def __init__(self) -> None:
        self._items: dict[str, Capability] = {}
        self._plugin_gate: PluginGate | None = None
        self._token_policy: TokenPolicy | None = None
        self._context_args: dict[str, ContextArg] = {}
        self._id_sources: dict[str, str] = {}
        # Bumped whenever something that shapes agent tool schemas changes, so caches built from
        # the registry (`agent.tools`) know when to rebuild.
        self._generation = 0

    @property
    def generation(self) -> int:
        return self._generation

    def names(self) -> frozenset[str]:
        return frozenset(self._items)

    def set_context_default(
        self, field_name: str, fill: ContextDefault, notes: dict[Surface, str]
    ) -> None:
        """Agents and MCP clients may leave out a required `field_name`; it is filled from
        the call's context. HTTP callers still pass it."""
        arg = ContextArg(fill, notes)
        if self._context_args.get(field_name) != arg:  # every app built registers it again
            self._context_args[field_name] = arg
            self._generation += 1

    def set_id_source(self, field_name: str, capability: str) -> None:
        """The capability an agent gets `field_name` (and `<field_name>s`) from, e.g.
        `course_id` from `academics.course.find`. Agent and MCP schemas name it in the field's
        description, so a model never has to guess where an id comes from."""
        if self._id_sources.get(field_name, capability) != capability:
            raise ValueError(f"{field_name} already comes from {self._id_sources[field_name]}")
        if field_name not in self._id_sources:
            self._id_sources[field_name] = capability
            self._generation += 1

    @property
    def id_sources(self) -> dict[str, str]:
        return dict(self._id_sources)

    def context_args(self, cap: Capability) -> dict[str, ContextArg]:
        """The required inputs of `cap` an agent may leave out."""
        fields = cap.input_model.model_fields
        return {
            n: a for n, a in self._context_args.items() if n in fields and fields[n].is_required()
        }

    async def with_context_args(
        self, ctx: Ctx, cap: Capability, args: dict[str, Any]
    ) -> dict[str, Any]:
        out = dict(args)
        for name, arg in self.context_args(cap).items():
            if out.get(name) is None:
                value = await ctx.call(arg.fill)
                if value is not None:
                    out[name] = value
        return out

    async def validate(
        self, ctx: Ctx, cap: Capability, raw_args: dict[str, Any] | None, surface: Surface
    ) -> BaseModel:
        """The input model for these arguments, after the capability's own `check`. Agents and
        MCP clients get their left-out context arguments filled in first."""
        args = raw_args or {}
        if surface != "http":
            args = await self.with_context_args(ctx, cap, args)
        inp = _parse(cap, args, surface)
        if cap.check is not None:
            await ctx.call(cap.check, inp)
        return inp

    def set_plugin_gate(self, gate: PluginGate | None) -> None:
        """Capabilities with a `plugin_id` are refused (`plugins.not_installed`) and left out of
        `available()` unless the gate lists that plugin. Without a gate every plugin counts as
        installed."""
        if gate is not None and is_async(gate):
            raise TypeError(f"{gate!r}: the plugin gate is synchronous (def taking SyncCtx)")
        self._plugin_gate = gate

    def set_token_policy(self, policy: TokenPolicy | None) -> None:
        """Checks every call made with a personal access token, after its scope, and runs the
        token's changes."""
        self._token_policy = policy

    def require_plugin(self, ctx: SyncCtx, plugin_id: str | None) -> None:
        """Raises `plugins.not_installed` for a plugin the ctx user has not installed, for data
        a plugin owns but reaches through a generic capability (its settings). Synchronous:
        asynchronous callers use `await ctx.run(registry.require_plugin, plugin_id)`."""
        gate = self._plugin_gate
        if plugin_id is None or gate is None:
            return
        if plugin_id not in gate(ctx):
            raise AppError("plugins.not_installed", 403, plugin_id=plugin_id)

    def register(self, cap: Capability) -> None:
        if cap.name in self._items:
            raise ValueError(f"duplicate capability {cap.name!r}")
        self._items[cap.name] = cap
        self._generation += 1

    def get(self, name: str) -> Capability:
        try:
            return self._items[name]
        except KeyError:
            raise AppError("common.not_found", 404) from None

    def list(self, expose: Surface | None = None) -> list[Capability]:
        """Every registered capability, regardless of the user's plugins (see `available`)."""
        caps = sorted(self._items.values(), key=lambda c: c.name)
        return [c for c in caps if expose is None or expose in c.expose]

    async def available(self, ctx: Ctx, expose: Surface) -> list[Capability]:
        """What the ctx user can call on a surface: plugin capabilities only when installed.
        The agent and MCP tool lists (M12) use this."""
        caps = self.list(expose)
        if self._plugin_gate is None or not any(c.plugin_id for c in caps):
            return caps
        installed = await ctx.run(self._plugin_gate)
        return [c for c in caps if c.plugin_id is None or c.plugin_id in installed]

    async def invoke(
        self,
        ctx: Ctx,
        name: str,
        raw_args: dict[str, Any] | None = None,
        surface: Surface = "http",
        *,
        sign_in: Callable[[SyncCtx], None] | None = None,
    ) -> dict[str, Any] | BaseModel:
        """Runs a capability for `ctx`'s user: admission (`_admit`), the token policy, the
        plugin gate, the input (context arguments filled in off HTTP), `check`, then the
        handler. `sign_in` (capability routes, `CapabilityRequest`) signs the request in before
        any of it.

        When every part that runs is synchronous, the whole sequence, sign-in included, is one
        database call (`_invoke_here`): one thread round trip, not one per part. Otherwise, or
        for a personal access token while a token policy is set (the policy waits), the same
        steps run one by one from the event loop."""
        cap = self.get(name)
        args = raw_args or {}
        if self._synchronous(ctx, cap, surface, sign_in):
            ran = await ctx.run(self._invoke_here, cap, args, surface, sign_in)
            # None: signed in, and the token policy goes on from the event loop.
            inp, out = ran or await self._invoke_waiting(ctx, cap, args, surface)
        else:
            if sign_in is not None:
                await ctx.run(sign_in)
            inp, out = await self._invoke_waiting(ctx, cap, args, surface)
        if surface == "http":
            return out
        return await agent_output.shape(ctx, cap, inp, out)

    def _synchronous(
        self,
        ctx: Ctx,
        cap: Capability,
        surface: Surface,
        sign_in: Callable[[SyncCtx], None] | None,
    ) -> bool:
        """Whether `invoke` runs in one database call. Not for a request already signed in
        with a personal access token while a token policy is set: the policy waits, and the
        call would only find that out in the thread."""
        if sign_in is None and _token(ctx) is not None and self._token_policy is not None:
            return False
        parts: list[Callable[..., Any] | None] = [cap.handler, cap.check]
        if surface != "http":
            parts += [arg.fill for arg in self.context_args(cap).values()]
        return not any(part is not None and is_async(part) for part in parts)

    def _invoke_here(
        self,
        ctx: SyncCtx,
        cap: Capability,
        args: dict[str, Any],
        surface: Surface,
        sign_in: Callable[[SyncCtx], None] | None,
    ) -> tuple[BaseModel, Any] | None:
        """`invoke` in one database call, for synchronous parts only (`_synchronous`): the
        input and the output. None when it stops after signing in because a token policy has
        to run."""
        if sign_in is not None:
            sign_in(ctx)
        if _token(ctx) is not None and self._token_policy is not None:
            return None
        self._admit(ctx, cap, surface)
        self.require_plugin(ctx, cap.plugin_id)
        if surface != "http":
            args = dict(args)
            for arg_name, arg in self.context_args(cap).items():
                if args.get(arg_name) is None:
                    value = _sync(arg.fill)(ctx)
                    if value is not None:
                        args[arg_name] = value
        inp = _parse(cap, args, surface)
        if cap.check is not None:
            _sync(cap.check)(ctx, inp)
        outer, ctx.surface = ctx.surface, surface
        try:
            out = _sync(cap.handler)(ctx, inp)
        finally:
            ctx.surface = outer
        return inp, out

    async def _invoke_waiting(
        self, ctx: Ctx, cap: Capability, args: dict[str, Any], surface: Surface
    ) -> tuple[BaseModel, Any]:
        """`invoke`'s steps one by one from the event loop, for a capability with a part that
        waits, or a call under the token policy. The request is signed in already."""
        self._admit(ctx, cap, surface)
        policy = self._token_policy
        token = _token(ctx)
        if token is not None and policy is not None:
            await policy.check(ctx, cap)
        if cap.plugin_id is not None:
            await ctx.run(self.require_plugin, cap.plugin_id)
        inp = await self.validate(ctx, cap, args, surface)
        outer, ctx.surface = ctx.surface, surface
        try:
            if token is not None and policy is not None and cap.effect != "read":
                out = await policy.write(ctx, cap, inp, lambda: ctx.call(cap.handler, inp))
            else:
                out = await ctx.call(cap.handler, inp)
        finally:
            ctx.surface = outer
        return inp, out

    def _admit(self, ctx: Ctx | SyncCtx, cap: Capability, surface: Surface) -> None:
        """Who may call `cap` here at all, from what the request already knows."""
        if surface not in cap.expose:
            raise AppError("common.not_found", 404)
        if ctx.user is None and not cap.public:
            raise AppError("common.unauthenticated", 401)
        token = _token(ctx)
        if token is not None:
            # Personal access tokens are for MCP clients: only capabilities exposed to MCP,
            # and the read scope can only call read capabilities.
            if "mcp" not in cap.expose:
                raise AppError("auth.token_scope", 403)
            if cap.effect != "read" and "write" not in token.scopes:
                raise AppError("auth.token_scope", 403, required="write")


def _sync(fn: Callable[..., Any]) -> Callable[..., Any]:
    """A synchronous capability part, called in a database thread; refuses an awaitable."""

    def call(*args: Any) -> Any:
        result = fn(*args)
        refuse_awaitable(fn, result)
        return result

    return call


def _token(ctx: Ctx | SyncCtx) -> AuthInfo | None:
    """The personal access token the request was made with, if it was."""
    return ctx.auth if ctx.auth is not None and ctx.auth.kind == "pat" else None


def _parse(cap: Capability, args: dict[str, Any], surface: Surface) -> BaseModel:
    """The input model. A model gets a mistake back instead of a call that quietly did something
    else: off HTTP an argument the tool does not have (a misspelt `due` for `due_date`, at any
    depth) is refused, not ignored. The app's calls are typed by the generated client."""
    try:
        inp = cap.input_model.model_validate(args, extra=None if surface == "http" else "forbid")
    except ValidationError as exc:
        raise validation_error(exc) from exc
    if surface != "http" and (errors := _not_offered(inp, surface, ())):
        raise AppError("common.validation", 422, errors=errors)
    return inp


def _not_offered(value: Any, surface: Surface, loc: tuple[str | int, ...]) -> list[dict[str, Any]]:
    """The arguments sent that `surface` does not have (`only_on`), as `field_errors` words an
    unknown one."""
    if isinstance(value, list | tuple):
        return [e for i, v in enumerate(value) for e in _not_offered(v, surface, (*loc, i))]  # pyright: ignore[reportUnknownVariableType, reportUnknownArgumentType]
    if not isinstance(value, BaseModel):
        return []
    out: list[dict[str, Any]] = []
    for name in type(value).model_fields:
        if name not in value.model_fields_set:
            continue
        marks = _marks(type(value).model_fields[name].json_schema_extra)
        inner, at = getattr(value, name), (*loc, name)
        if not offered(marks, surface):
            out.append(_refusal(at, "extra_forbidden", "Extra inputs are not permitted"))
        elif isinstance(inner, str) and inner in withheld_values(marks, surface):
            out.append(_refusal(at, "literal_error", f"{inner!r} is not a value of this tool"))
        else:
            out += _not_offered(inner, surface, at)
    return out


def _refusal(loc: tuple[str | int, ...], code: str, msg: str) -> dict[str, Any]:
    return {"loc": list(loc), "code": code, "msg": msg}


registry = Registry()


def _is_list(annotation: object) -> bool:
    """`list[...]`, or `list[...] | None`."""
    if get_origin(annotation) is list:
        return True
    return any(get_origin(a) is list for a in get_args(annotation))


def capability(
    *,
    name: str,
    summary: str,
    description: str,
    effect: Effect,
    http: Http | None = None,
    expose: tuple[Surface, ...] = ALL_SURFACES,
    tags: tuple[str, ...] = (),
    agent_core: bool = False,
    public: bool = False,
    plugin_id: str | None = None,
    agent_output_fields: tuple[str, ...] | None = None,
    agent_default_fields: tuple[str, ...] | None = None,
    preview: Part[Any, Any] | None = None,
    check: Part[Any, None] | None = None,
    untrusted: bool = False,
    record: tuple[str, Loader] | None = None,
    confirm: bool | tuple[str, ...] = False,
    always_ask: bool = False,
    draft: bool = False,
    changes_data: bool = True,
    overwrites: bool = False,
    external: bool = False,
    conflicts: Part[Any, list[Conflict]] | None = None,
    resolve_conflicts: Part[Any, dict[str, bool], None] | None = None,
    target: Registry | None = None,
) -> HandlerDecorator:
    def decorate[F: Handler](fn: F) -> F:
        hints = get_type_hints(fn)
        params = [p for p in inspect.signature(fn).parameters if p != "return"]
        if len(params) != 2:
            raise TypeError(f"{name}: a capability takes (ctx, inp)")
        input_model = hints[params[1]]
        output_model = hints["return"]
        for model in (input_model, output_model):
            if not (isinstance(model, type) and issubclass(model, BaseModel)):
                raise TypeError(f"{name}: input and output must be Pydantic models")
        missing = [f"{n}" for n, f in input_model.model_fields.items() if not f.description]
        if missing:
            raise TypeError(f"{name}: input fields need Field(description=...): {missing}")
        if isinstance(confirm, tuple):
            fields = input_model.model_fields
            wrong = [n for n in confirm if n not in fields or not _is_list(fields[n].annotation)]
            if not confirm or wrong:
                raise TypeError(f"{name}: confirm names list arguments of the input: {wrong}")
        if not changes_data and effect != "write":
            raise TypeError(f"{name}: only a write can leave the user's data unchanged")
        if overwrites and effect != "write":
            raise TypeError(f"{name}: only a write overwrites; a delete is destructive already")
        (target or registry).register(
            Capability(
                name=name,
                summary=expand_terms(summary),
                description=expand_terms(description),
                effect=effect,
                http=http,
                expose=expose,
                tags=tags,
                agent_core=agent_core,
                public=public,
                plugin_id=plugin_id,
                agent_output_fields=agent_output_fields,
                agent_default_fields=agent_default_fields,
                input_model=input_model,
                output_model=output_model,
                handler=fn,
                preview=preview,
                check=check,
                untrusted=untrusted,
                record=record,
                confirm=confirm,
                always_ask=always_ask,
                draft=draft,
                changes_data=changes_data,
                overwrites=overwrites,
                external=external,
                conflicts=conflicts,
                resolve_conflicts=resolve_conflicts,
            )
        )
        return fn

    return decorate


def _path_names(path: str) -> set[str]:
    return set(re.findall(r"{(\w+)}", path))


def _endpoint_for(cap: Capability, reg: Registry) -> Callable[..., Awaitable[Any]]:
    assert cap.http is not None
    is_read = cap.http.method == "GET"
    path_names = _path_names(cap.http.path)
    fields = cap.input_model.model_fields

    params: list[inspect.Parameter] = [
        inspect.Parameter(
            "ctx",
            inspect.Parameter.KEYWORD_ONLY,
            annotation=Annotated[
                CapabilityRequest,
                Depends(
                    get_capability_request if "mcp" in cap.expose else get_http_capability_request
                ),
            ],
        )
    ]
    body_fields: dict[str, Any] = {}
    for fname, finfo in fields.items():
        if fname in path_names:
            params.append(
                inspect.Parameter(
                    fname,
                    inspect.Parameter.KEYWORD_ONLY,
                    annotation=Annotated[finfo.annotation, Path(description=finfo.description)],
                )
            )
        elif cap.http.method in ("GET", "DELETE"):
            default = inspect.Parameter.empty if finfo.is_required() else finfo.get_default()
            params.append(
                inspect.Parameter(
                    fname,
                    inspect.Parameter.KEYWORD_ONLY,
                    default=default,
                    annotation=Annotated[finfo.annotation, Query(description=finfo.description)],
                )
            )
        else:
            body_fields[fname] = (finfo.annotation, finfo)
    body_model: type[BaseModel] | None = None
    if body_fields:
        # The body refuses unknown fields when the input model does (`extra="forbid"`).
        extra = cap.input_model.model_config.get("extra")
        config = ConfigDict(extra=extra) if extra else None
        body_model = create_model(
            f"{cap.input_model.__name__}Body", __config__=config, **body_fields
        )
        params.append(
            inspect.Parameter(
                "body",
                inspect.Parameter.KEYWORD_ONLY,
                annotation=Annotated[body_model, Body()],
            )
        )

    async def endpoint(**kwargs: Any) -> Any:
        req: CapabilityRequest = kwargs.pop("ctx")
        ctx = req.ctx
        body: BaseModel | None = kwargs.pop("body", None)
        raw: dict[str, Any] = dict(kwargs)
        if body is not None:
            # Keep explicit nulls: for PATCH-style inputs "set to null" differs from "absent".
            raw.update({k: getattr(body, k) for k in body.model_fields_set})
        ctx.origin_request = ctx.request_id
        ctx.reading = is_read

        async def run() -> Any:
            out = await reg.invoke(ctx, cap.name, raw, "http", sign_in=req.sign_in)
            await ctx.commit()
            return out

        try:
            out = await run()
        except IntegrityError as exc:
            # Two requests made the same thing at once: both looked, neither found it, and the
            # other one wrote first. Run again, this one finds it there and answers as it does
            # whenever it is ("already exists", or its update). Only for a synchronous handler,
            # which does nothing but database work, all of it rolled back; the others, which may
            # have called a service, answer `common.conflict` (`install_error_handlers`).
            if not is_duplicate(exc) or is_async(cap.handler):
                raise
            await ctx.start_over()
            out = await run()
        await run_after_commit(ctx)
        return out

    endpoint.__name__ = cap.operation_id
    endpoint.__signature__ = inspect.Signature(params)  # pyright: ignore[reportAttributeAccessIssue]
    return endpoint


def first_segment(path: str) -> str:
    """`/programs/{program_id}/tasks` → `programs`; `/me/ui-state:get` → `me`."""
    return path.lstrip("/").split("/", 1)[0].split(":", 1)[0]


class _CapabilityRoute:
    """One capability's REST route. Matching needs only its path; FastAPI's route (the models of
    its parameters, body and answer) is made by the first request for it."""

    def __init__(self, cap: Capability, reg: Registry) -> None:
        assert cap.http is not None
        self._cap = cap
        self._reg = reg
        self.path = cap.http.path
        self.methods = [cap.http.method]
        self.segment = first_segment(self.path)
        if not self.segment or "{" in self.segment:
            raise ValueError(f"{cap.name}: the path must start with a literal segment")
        unknown = _path_names(self.path) - set(cap.input_model.model_fields)
        if unknown:
            raise TypeError(f"{cap.name}: path parameters {unknown} are not input fields")

    @cached_property
    def _regex(self) -> re.Pattern[str]:
        return compile_path(self.path)[0]

    def matches(self, path: str, method: str) -> tuple[Match, dict[str, str]]:
        found = self._regex.match(path)
        if found is None:
            return Match.NONE, {}
        return Match.FULL if method in self.methods else Match.PARTIAL, found.groupdict()

    @cached_property
    def api_route(self) -> APIRoute:
        from semestra.core.errors import ErrorResponse

        cap = self._cap
        return APIRoute(
            self.path,
            _endpoint_for(cap, self._reg),
            methods=self.methods,
            operation_id=cap.operation_id,
            response_model=cap.output_model,
            summary=cap.summary,
            description=cap.description,
            tags=list(cap.tags),
            responses={"default": {"model": ErrorResponse}},
        )


class CapabilityRoutes(BaseRoute):
    """The REST routes of every capability, as one route of the app.

    FastAPI makes each route of an included router twice, once when it is declared and once when
    a request first reaches the router, about 3 ms a route: with ~320 of them that was a third of
    the time the server took to start, which the desktop app's user waits for, and the first
    request to `/programs/…` waited for sixty of them. Here a route is made when it is first
    asked for (`_CapabilityRoute`).

    A request is only compared with the routes whose path starts with the same segment, which is
    always literal: no other could match. Within one, the first in registration order wins."""

    def __init__(self, caps: list[Capability], reg: Registry) -> None:
        self._routes = [_CapabilityRoute(cap, reg) for cap in caps]
        self._by_segment: dict[str, list[_CapabilityRoute]] = {}
        for route in self._routes:
            self._by_segment.setdefault(route.segment, []).append(route)

    def api_routes(self) -> list[APIRoute]:
        """All of them, made now: for the OpenAPI schema."""
        return [route.api_route for route in self._routes]

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if scope["type"] != "http":
            return Match.NONE, {}
        path: str = scope["path"]
        root: str = scope.get("root_path", "")
        if root and path.startswith(root):
            path = path[len(root) :]
        partial: Scope | None = None
        for route in self._by_segment.get(first_segment(path), ()):
            match, params = route.matches(path, scope["method"])
            if match == Match.NONE:
                continue
            child: Scope = {
                "route": route,
                "path_params": {**scope.get("path_params", {}), **params},
            }
            if match == Match.FULL:
                return match, child
            partial = partial or child
        return (Match.PARTIAL, partial) if partial is not None else (Match.NONE, {})

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        route = cast("_CapabilityRoute", scope["route"]).api_route
        scope["route"] = route
        scope["endpoint"] = route.endpoint
        await route.handle(scope, receive, send)


# Reused by every app built from the same capabilities: tests build one app per test.
_mounted: dict[tuple[int, tuple[int, ...]], CapabilityRoutes] = {}


def mount_http(app: FastAPI, reg: Registry | None = None) -> None:
    """Generate one REST route per capability that declares `http=` and exposes it."""
    reg = reg or registry
    caps = [c for c in reg.list(expose="http") if c.http is not None]
    key = (id(reg), tuple(id(c) for c in caps))
    routes = _mounted.get(key)
    if routes is None:
        routes = _mounted[key] = CapabilityRoutes(caps, reg)
    app.router.routes.append(routes)

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is None:
            app.openapi_schema = get_openapi(
                title=app.title,
                version=app.version,
                openapi_version=app.openapi_version,
                routes=[
                    each
                    for route in app.routes
                    for each in (
                        route.api_routes() if isinstance(route, CapabilityRoutes) else [route]
                    )
                ],
            )
        return app.openapi_schema

    app.openapi = openapi
