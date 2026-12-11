"""Which AI SDKs the API loads after start: those of the provider kinds in use."""

import respx

from semestra.core.context import own_session
from semestra.modules.ai.tests.conftest import Ai, models_ok
from semestra.modules.ai.warm_up import _kinds_in_use  # pyright: ignore[reportPrivateUsage]


async def test_no_provider_connected_loads_nothing(ai: Ai) -> None:
    assert await own_session(ai.app.state, _kinds_in_use, "") == []


async def test_kinds_in_use_are_the_connected_ones_once_and_the_instance_s(
    ai: Ai, mock: respx.MockRouter
) -> None:
    models_ok(mock)
    await ai.provider("anthropic")
    await ai.provider("anthropic", display_name="Second")
    await ai.provider("gemini")

    kinds = await own_session(ai.app.state, _kinds_in_use, "ollama")

    assert sorted(kinds) == ["anthropic", "gemini", "ollama"]
