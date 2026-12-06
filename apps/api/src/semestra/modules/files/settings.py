"""The `files` settings namespace (M07 §6.4, M11): whether new course files are indexed, synced
ones included (scanned pages too)."""

from collections.abc import Sequence

from pydantic import BaseModel, Field

from semestra.core.context import SyncCtx
from semestra.modules.settings import register_settings
from semestra.modules.settings import service as settings_service


class FilesSettings(BaseModel):
    auto_index: bool = Field(
        default=True,
        description="Read and index new files as they are added (search, Sem, scanned pages)",
    )


register_settings(namespace="files", schema=FilesSettings, levels=("program", "course"))


def auto_index(ctx: SyncCtx, course_id: str) -> bool:
    resolved = settings_service.get_values(ctx, "files", "course", course_id)
    return bool(resolved.values["auto_index"])


def auto_index_many(ctx: SyncCtx, course_ids: Sequence[str]) -> dict[str, bool]:
    """`auto_index` of several courses, in a fixed number of reads however many there are."""
    resolved = settings_service.get_values_many(ctx, "files", "course", course_ids)
    return {course_id: bool(r.values["auto_index"]) for course_id, r in resolved.items()}
