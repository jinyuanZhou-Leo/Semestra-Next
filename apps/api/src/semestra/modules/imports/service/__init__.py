"""Import sessions: create, review, commit, discard (M08 §2-§5).

Split by step: `rows` (rows and outputs), `context` (what building and validating items
needs), `uploads`, `create`, `review`, `committing` and `retention`.
"""

from semestra.modules.imports.service.committing import (
    CommitHook,
    commit,
    register_commit_hook,
)
from semestra.modules.imports.service.context import build_context, revalidate, term_dates_of
from semestra.modules.imports.service.create import (
    add_items,
    add_items_capability,
    create_session,
    open_session,
    read_upload_bytes,
    retry,
)
from semestra.modules.imports.service.patches import (
    class_day,
    event_fields,
    patch_imported,
    same_day,
    same_value,
)
from semestra.modules.imports.service.retention import cleanup
from semestra.modules.imports.service.review import (
    bulk_decide,
    commit_conflicts,
    commit_preview,
    discard,
    list_sessions,
    preview_add_items,
    preview_bulk_decide,
    preview_discard,
    preview_update_item,
    resolve_commit_conflicts,
    update_item,
)
from semestra.modules.imports.service.rows import (
    AGENT_ITEM_FIELDS,
    AGENT_PAGE,
    ModuleSession,
    add_source_refs,
    detail,
    for_agent,
    get_session_row,
    module_meta,
    module_sessions,
    session_items,
    set_module_meta,
    wait_while_extracting,
)
from semestra.modules.imports.service.uploads import get_upload, store_upload

__all__ = [
    "AGENT_ITEM_FIELDS",
    "AGENT_PAGE",
    "CommitHook",
    "ModuleSession",
    "add_items",
    "add_items_capability",
    "add_source_refs",
    "build_context",
    "bulk_decide",
    "class_day",
    "cleanup",
    "commit",
    "commit_conflicts",
    "commit_preview",
    "create_session",
    "detail",
    "discard",
    "event_fields",
    "for_agent",
    "get_session_row",
    "get_upload",
    "list_sessions",
    "module_meta",
    "module_sessions",
    "open_session",
    "patch_imported",
    "preview_add_items",
    "preview_bulk_decide",
    "preview_discard",
    "preview_update_item",
    "read_upload_bytes",
    "register_commit_hook",
    "resolve_commit_conflicts",
    "retry",
    "revalidate",
    "same_day",
    "same_value",
    "session_items",
    "set_module_meta",
    "store_upload",
    "term_dates_of",
    "update_item",
    "wait_while_extracting",
]
