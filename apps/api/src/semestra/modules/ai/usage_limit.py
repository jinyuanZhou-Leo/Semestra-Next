"""The monthly usage limit (M06 §7.1): an estimated cost after which paid AI calls stop.

The user sets an amount in US dollars, or none (no limit, the default). What counts is the
estimated cost of this calendar month's calls in the user's own time zone
(`academics.zone.home_zone`). The models this server runs itself and the server's own provider (the
operator's key, not the user's money) neither count nor stop, and nor do models known to be free.
A model without a known price is not free: its calls add nothing to the sum (there is no estimate)
but still stop. One rule for every call, whoever started the work (owner 2026-12-02): once the
month's cost reaches the limit, the next call to such a model raises `ai.usage_limit_reached`
before sending anything (`check`), so calls already on their way can take the month a little past
it. Work stopped this way says so where the user sees it (the limit's notice, with the way to the
limit); what reads by itself (a sync's files, the search index) runs again on its own schedule
once the limit is raised or the month ends. Whether a purpose stops now is `stops`.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from semestra.core.config import Settings
from semestra.core.context import Ctx
from semestra.core.errors import AppError
from semestra.modules.ai import catalog, local_embedding, local_ocr
from semestra.modules.ai.llm import Purpose
from semestra.modules.ai.models import AiUsageEvent
from semestra.modules.ai.resolve import AiConfig, Resolved, load_config, resolve
from semestra.modules.ai.schemas import UsageLimit
from semestra.modules.settings import register_settings
from semestra.modules.settings import service as settings_service

NAMESPACE = "ai.usage"


class UsageSettings(BaseModel):
    monthly_limit_usd: float | None = Field(default=None, gt=0)


# Sem and MCP clients must not raise the limit on the user's money.
register_settings(
    namespace=NAMESPACE, schema=UsageSettings, levels=("account",), agent_writable=False
)


@dataclass(frozen=True)
class _Month:
    start: datetime  # UTC
    end: datetime  # UTC, exclusive
    next_first: date  # the next month's first day, in the user's time zone


def _month(now: datetime, zone: ZoneInfo) -> _Month:
    local = now.astimezone(zone)
    first = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    following = (
        first.replace(year=first.year + 1, month=1)
        if first.month == 12
        else (first.replace(month=first.month + 1))
    )
    return _Month(first.astimezone(UTC), following.astimezone(UTC), following.date())


async def _limit(ctx: Ctx) -> float | None:
    values = await settings_service.get_values(ctx, NAMESPACE, "account", None)
    return UsageSettings.model_validate(values.values).monthly_limit_usd


async def _zone(ctx: Ctx) -> ZoneInfo:
    from semestra.modules.academics.zone import home_zone

    return await home_zone(ctx)


async def _spent(db: AsyncSession, user_id: str, month: _Month) -> float:
    total = await db.scalar(
        select(func.sum(AiUsageEvent.cost_usd_estimate)).where(
            AiUsageEvent.user_id == user_id,
            AiUsageEvent.instance.is_(False),
            AiUsageEvent.created_at >= month.start,
            AiUsageEvent.created_at < month.end,
        )
    )
    return round(float(total or 0.0), 6)


async def state(ctx: Ctx) -> UsageLimit:
    """This month's limit, estimated cost so far, whether paid calls are stopped, and the day
    they run again."""
    assert ctx.user_id is not None
    month = _month(ctx.now, await _zone(ctx))
    limit = await _limit(ctx)
    spent = await _spent(ctx.db, ctx.user_id, month)
    return UsageLimit(
        monthly_limit_usd=limit,
        spent_usd=spent,
        reached=limit is not None and spent >= limit,
        resets_on=month.next_first,
    )


async def paused(ctx: Ctx) -> bool:
    """Whether this month's cost has reached the user's limit, so paid calls stop."""
    if ctx.user_id is None or (limit := await _limit(ctx)) is None:
        return False
    return await _spent(ctx.db, ctx.user_id, _month(ctx.now, await _zone(ctx))) >= limit


def counted(ctx: Ctx, resolved: Resolved) -> bool:
    """Whether calls to `resolved` stop at the limit: one of the user's own providers with a model
    not known to be free."""
    endpoint = resolved.endpoint
    return endpoint.provider_id is not None and not catalog.is_free(
        endpoint.kind, endpoint.base_url, resolved.model, ctx.now
    )


async def check(ctx: Ctx, resolved: Resolved) -> None:
    """Raises `ai.usage_limit_reached` when this month's cost has reached the user's limit and the
    call would go to a model that stops at it (`counted`). Every such call is checked."""
    if counted(ctx, resolved) and await paused(ctx):
        raise AppError("ai.usage_limit_reached", 429)


async def stops(ctx: Ctx, purpose: Purpose) -> bool:
    """Whether calls for `purpose` stop now at the limit (`check` would raise for them). A model
    this server runs itself (local OCR or embedding, when chosen) never does."""
    config = await load_config(ctx)
    if local_in(ctx.settings, config, purpose) is not None:
        return False
    resolved = resolve(ctx.settings, config, purpose, with_key=False)
    return resolved is not None and counted(ctx, resolved) and await paused(ctx)


async def local_choice(ctx: Ctx, purpose: Purpose) -> str | None:
    """The model this server runs itself for `purpose` for this user, if any."""
    if purpose == "ocr":
        return await local_ocr.choice(ctx)
    if purpose == "embedding":
        return await local_embedding.choice(ctx)
    return None


def local_in(settings: Settings, config: AiConfig, purpose: Purpose) -> str | None:
    """`local_choice` from the user's AI configuration."""
    if purpose == "ocr":
        return local_ocr.choose(settings, config.assignment("ocr"))
    if purpose == "embedding":
        return local_embedding.choose(settings, config)
    return None


async def crossed(ctx: Ctx, db: AsyncSession, cost: float, at: datetime) -> bool:
    """Whether a call that cost `cost` at `at`, just written in `db` (which holds the write lock,
    so the sum counts every call saved before it and none after), took the month to the limit."""
    limit = await _limit(ctx)
    if limit is None or ctx.user_id is None:
        return False
    spent = await _spent(db, ctx.user_id, _month(at, await _zone(ctx)))
    return spent - cost < limit <= spent
