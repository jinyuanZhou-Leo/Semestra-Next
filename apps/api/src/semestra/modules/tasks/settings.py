"""The `tasks` settings namespace (M05 §5.4, M11): Program-level defaults."""

from pydantic import BaseModel, Field

from semestra.modules.tasks.schemas import Priority


class TasksSettings(BaseModel):
    default_priority: Priority = Field(
        default="none", description="Priority of tasks created without one"
    )
    show_completed_in_lists: bool = Field(
        default=False, description="Keep completed tasks visible in lists and smart lists"
    )
    smart_parsing: bool = Field(
        default=True,
        description="Read dates, priority marks and course codes typed in a new task's title",
    )
