from datetime import date, datetime, time
from typing import Any

from sqlalchemy import (
    Boolean,
    Date,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Time,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from semestra.core.db import Base, OwnedMixin, TimestampMixin, new_id
from semestra.modules.tasks import rules


class TasksList(Base, OwnedMixin, TimestampMixin):
    """A named list of tasks; term-less lists are visible in every term of the Program."""

    __tablename__ = "tasks_lists"
    __table_args__ = (
        UniqueConstraint("program_id", "term_id", "name"),
        Index("ix_tasks_lists_program", "user_id", "program_id"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str] = mapped_column(
        String, ForeignKey("academics_programs.id", ondelete="CASCADE")
    )
    term_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("academics_terms.id", ondelete="CASCADE"), default=None, index=True
    )
    name: Mapped[str] = mapped_column(String)
    color: Mapped[str | None] = mapped_column(String, default=None)
    icon: Mapped[str | None] = mapped_column(String, default=None)
    position: Mapped[int] = mapped_column(Integer, default=0)


class TasksItem(Base, OwnedMixin, TimestampMixin):
    __tablename__ = "tasks_items"
    __table_args__ = (
        Index("ix_tasks_items_program", "user_id", "program_id"),
        Index("ix_tasks_items_course", "course_id"),
        Index("ix_tasks_items_list", "list_id"),
        # An LMS import never creates the same platform item twice in a Program, nor an
        # announcement two to-dos; Programs never share one (migration 0094).
        Index(
            "uq_tasks_items_source",
            "program_id",
            "source_kind",
            "source_ref",
            unique=True,
            sqlite_where=text("source_kind IN ('lms', 'lms_announcement')"),
        ),
        # A dated assessment has exactly one task (M05 §3).
        Index(
            "uq_tasks_items_assessment",
            "assessment_id",
            unique=True,
            sqlite_where=text("assessment_id IS NOT NULL"),
        ),
        # A repeat goes on in one task at a time (M05 §3.4): completing it twice, or giving an
        # earlier task of it its repeat back, never makes a second line of tasks.
        Index(
            "uq_tasks_items_repeat",
            "user_id",
            "repeat_series",
            unique=True,
            sqlite_where=text("repeat_rule IS NOT NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, default=new_id)
    program_id: Mapped[str] = mapped_column(
        String, ForeignKey("academics_programs.id", ondelete="CASCADE"), index=True
    )
    term_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("academics_terms.id", ondelete="SET NULL"), default=None, index=True
    )
    course_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("academics_courses.id", ondelete="SET NULL"), default=None
    )
    list_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("tasks_lists.id", ondelete="SET NULL"), default=None
    )
    title: Mapped[str] = mapped_column(String)
    notes: Mapped[str] = mapped_column(String, default="")
    # Where it happens (an exam's room): a place, not free text, so an import can change it.
    location: Mapped[str | None] = mapped_column(String, default=None)
    due_date: Mapped[date | None] = mapped_column(Date, default=None)
    # Wall-clock time in the Program's time zone; only set together with `due_date`.
    due_time: Mapped[time | None] = mapped_column(Time, default=None)
    priority: Mapped[str] = mapped_column(String, default="none")
    flagged: Mapped[bool] = mapped_column(Boolean, default=False)
    completed_at: Mapped[datetime | None] = mapped_column(default=None)
    # An iCalendar RRULE value (rules.parse_rule); only on an open task with a due date.
    # Completing the task creates the next one, which takes the rule over.
    repeat_rule: Mapped[str | None] = mapped_column(String, default=None)
    # The tasks of one repeat share it and keep it once done; the one holding `repeat_rule` is
    # where the repeat goes on. Its own id, not a task's: restoring a backup gives the series a
    # new id shared the same way (portability `Table.group_ids`).
    repeat_series: Mapped[str | None] = mapped_column(String, default=None)
    position: Mapped[float] = mapped_column(Float, default=0.0)
    source_kind: Mapped[str | None] = mapped_column(String, default=None)
    source_ref: Mapped[str | None] = mapped_column(String, default=None)
    # The assessment this task stands for: title, due date and course follow it (auto.py), and
    # the task goes with it.
    assessment_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("grading_assessments.id", ondelete="CASCADE"), default=None
    )

    @property
    def repeat(self) -> dict[str, Any] | None:
        """The repeat as the API gives it (`schemas.Repeat`), so a confirmation card for a change
        to it shows the rule it had."""
        return rules.repeat_fields(self.repeat_rule)
