"""Every registered name lookup (`core.labels`) can run: one that raises takes the names, and
once the whole content, off Sem's confirmation cards."""

from semestra.core.context import system_ctx
from semestra.core.labels import registered


async def test_every_label_resolver_runs(app, make_user):
    user = await make_user()
    found = registered()
    assert any(field == "instance" for _, field, _ in found)
    for module, field, resolve in found:
        async with system_ctx(app.state, user.id) as ctx:
            assert await ctx.call(resolve, ["missing"], {}) == {}, (module, field)
