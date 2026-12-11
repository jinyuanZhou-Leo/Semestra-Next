"""M10 布局: page order per scope type, card boards per scope, default layouts, card settings.

For modules keeping data per card instance (M14): `get_card_instance`, `list_card_instances`,
the `layouts.card.deleted` event, and `register_card_settings` for settings rules a JSON Schema
cannot express.
"""

from fastapi import FastAPI

from semestra.core.capability import registry
from semestra.core.events import events
from semestra.modules.layouts import (  # noqa: F401  (registers on import)
    capabilities,
    labels,
    models,
    portability,
    subscribers,
)
from semestra.modules.layouts.service import (
    CardInstance,
    get_card_instance,
    list_card_instances,
    register_card_settings,
)

__all__ = [
    "CardInstance",
    "get_card_instance",
    "list_card_instances",
    "register",
    "register_card_settings",
]

events.declare(
    "layouts.board.updated",
    "layouts.card.deleted",
    "layouts.card.settings_updated",
    "layouts.nav.updated",
    "layouts.template.updated",
)


def register(app: FastAPI) -> None:
    del app
    registry.set_id_source("instance_id", "layouts.card.list")
