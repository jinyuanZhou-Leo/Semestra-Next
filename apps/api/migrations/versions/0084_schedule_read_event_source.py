"""schedule: events read from a document or text share one source kind

Imports that read a syllabus, a pasted text or a timetable image wrote their to-dos with the
source kind `syllabus` but their events with the session's own kind (`text`, ...), so reading the
same exam from a pasted announcement after the syllabus updated its to-do and added its event a
second time. Their events now have the kind `syllabus` too (`imports.build.written_source_kind`);
existing ones are brought in line. Their refs already all start with `syllabus:`.

Revision ID: 0084
Revises: 0082
Create Date: 2026-11-29 20:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0084"
down_revision: str | Sequence[str] | None = "0082"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE schedule_events SET source_kind = 'syllabus' "
        "WHERE source_kind IN ('text', 'timetable_image')"
    )


def downgrade() -> None:
    pass  # which of them came from a text is not kept
