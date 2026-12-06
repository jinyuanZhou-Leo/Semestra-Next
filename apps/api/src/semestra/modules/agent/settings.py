"""The `assistant` settings namespace (M12 §6.1, M11): how conversations with Sem look."""

from typing import Literal

from pydantic import BaseModel, Field


class AssistantSettings(BaseModel):
    show_reasoning: bool = Field(
        default=True,
        description="Show the model's thinking text in the collapsible thinking block",
    )
    ai_suggestions: bool = Field(
        default=True,
        description="Word the suggested questions with the small model, at most twice a day",
    )
    prompt_cache: Literal["5m", "1h"] = Field(
        default="5m",
        description=(
            "How long the provider keeps a conversation cached (Anthropic only offers 1h): an hour "
            "costs more to write and saves only when the user comes back after 5 to 60 minutes"
        ),
    )
