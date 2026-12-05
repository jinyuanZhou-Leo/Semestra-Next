"""The `files` settings namespace (M07 §6.4, M11): whether new course files are indexed, synced
ones included (scanned pages too)."""

from collections.abc import Sequence

from pydantic import BaseModel, Field

from semestra.core.context import Ctx
from semestra.modules.settings import register_settings
from semestra.modules.settings import service as settings_service


class FilesSettings(BaseModel):
    auto_index: bool = Field(
        default=True,
        description="Read and index new files as they are added (search, Sem, scanned pages)",
    )


register_settings(namespace="files", schema=FilesSettings, levels=("program", "course"))


async def auto_index(ctx: Ctx, course_id: str) -> bool:
    resolved = await ctx.run(settings_service.get_values, "files", "course", course_id)
    return bool(resolved.values["auto_index"])


async def auto_index_many(ctx: Ctx, course_ids: Sequence[str]) -> dict[str, bool]:
    """`auto_index` of several courses, in a fixed number of reads however many there are."""
    resolved = await ctx.run(settings_service.get_values_many, "files", "course", course_ids)
    return {course_id: bool(r.values["auto_index"]) for course_id, r in resolved.items()}
