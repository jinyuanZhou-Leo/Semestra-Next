"""Loading the AI SDKs of the provider kinds in use (and Pydantic AI), in the background after
start."""

import asyncio

from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.datastructures import State

from semestra.core.context import own_session
from semestra.modules.ai.adapters import sdk
from semestra.modules.ai.models import AiProvider


def _kinds_in_use(db: Session, instance_kind: str) -> list[str]:
    kinds = list(db.scalars(select(AiProvider.kind).distinct()).all())
    return [*kinds, instance_kind] if instance_kind else kinds


async def warm_up_sdks(state: State) -> bool:
    """Imports the SDKs of the kinds users connected (and the instance's own), so the first Sem
    reply is not slowed by it. With none connected nothing is loaded, and it returns False."""
    kinds = await own_session(state, _kinds_in_use, state.settings.instance_ai_kind)
    await asyncio.to_thread(sdk.warm_up, kinds)
    return bool(kinds)
