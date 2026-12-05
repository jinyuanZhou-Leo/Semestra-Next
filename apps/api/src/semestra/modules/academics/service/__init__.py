"""Programs, terms and courses (M02). Capabilities stay thin and call into here.

Split by subject: `common` (loading, term links, shared events), `frame` (a Program's
skeleton for read-only work), `weeks`, `output` (API shapes), `programs`, `terms`, `courses`
and `previews` (the assistant's confirmation cards). Only what other modules use is exported
here.
"""

from semestra.modules.academics.service.common import (
    columns,
    course_ids_active_since,
    course_links,
    courses_by_id,
    default_program_id,
    get_course_row,
    get_program_row,
    get_term_row,
    only_program_row,
    program_links,
    program_rows,
    program_terms,
    program_today,
    terms_by_id,
)
from semestra.modules.academics.service.courses import (
    add_course_terms,
    create_courses,
    delete_course,
    find_courses,
    list_courses,
    program_courses,
    register_course_source,
    register_term_usage,
    set_course_terms,
    term_course_ids,
    term_usage,
    term_usage_kinds,
    update_course,
)
from semestra.modules.academics.service.frame import ProgramFrame, load_frame
from semestra.modules.academics.service.output import (
    course_out,
    course_with_terms,
    courses_out,
    program_out,
    term_out,
)
from semestra.modules.academics.service.previews import (
    preview_course_add_terms,
    preview_course_delete,
    preview_course_set_terms,
    preview_program_delete,
    preview_set_terms,
    preview_term_delete,
)
from semestra.modules.academics.service.programs import (
    create_program,
    delete_program,
    list_programs,
    set_subject_color,
    update_program,
)
from semestra.modules.academics.service.terms import (
    create_term,
    delete_preview,
    delete_term,
    list_terms,
    update_term,
)
from semestra.modules.academics.service.weeks import (
    calendar_info,
    term_breaks,
    term_week_of,
    week_start,
    weeks_of,
)

__all__ = [
    "ProgramFrame",
    "add_course_terms",
    "calendar_info",
    "columns",
    "course_ids_active_since",
    "course_links",
    "course_out",
    "course_with_terms",
    "courses_by_id",
    "courses_out",
    "create_courses",
    "create_program",
    "create_term",
    "default_program_id",
    "delete_course",
    "delete_preview",
    "delete_program",
    "delete_term",
    "find_courses",
    "get_course_row",
    "get_program_row",
    "get_term_row",
    "list_courses",
    "list_programs",
    "list_terms",
    "load_frame",
    "only_program_row",
    "preview_course_add_terms",
    "preview_course_delete",
    "preview_course_set_terms",
    "preview_program_delete",
    "preview_set_terms",
    "preview_term_delete",
    "program_courses",
    "program_links",
    "program_out",
    "program_rows",
    "program_terms",
    "program_today",
    "register_course_source",
    "register_term_usage",
    "set_course_terms",
    "set_subject_color",
    "term_breaks",
    "term_course_ids",
    "term_out",
    "term_usage",
    "term_usage_kinds",
    "term_week_of",
    "terms_by_id",
    "update_course",
    "update_program",
    "update_term",
    "week_start",
    "weeks_of",
]
