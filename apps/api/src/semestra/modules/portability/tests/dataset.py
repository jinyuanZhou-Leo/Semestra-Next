"""A user with a row in every table that holds user data, written directly (no services)."""

from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy.orm import Session

from semestra.core.db import new_id
from semestra.modules.academics.models import (
    AcademicsCourse,
    AcademicsCourseTerm,
    AcademicsProgram,
    AcademicsTerm,
)
from semestra.modules.agent.models import (
    AgentAttachment,
    AgentAttachmentPage,
    AgentCall,
    AgentMcpChange,
    AgentMemory,
    AgentMessage,
    AgentPreferences,
    AgentPresetOff,
    AgentPresetOffer,
    AgentRoutine,
    AgentRoutineRun,
    AgentSession,
    AgentSuggestions,
)
from semestra.modules.ai.models import AiModelAssignment, AiProvider, AiUsageEvent
from semestra.modules.auth.models import AuthPersonalAccessToken
from semestra.modules.caldav.models import CaldavCollection, CaldavConnection, CaldavItem
from semestra.modules.files.models import (
    FilesChunk,
    FilesDocument,
    FilesDocumentPage,
    FilesFolder,
    FilesIndexState,
    FilesItem,
    FilesOrganizePlan,
    FilesSourceFolder,
)
from semestra.modules.grading.models import (
    GradingAssessment,
    GradingCategory,
    GradingCourseResult,
    GradingScale,
)
from semestra.modules.imports.models import ImportsItem, ImportsSession, ImportsUpload
from semestra.modules.layouts.models import (
    LayoutsBoard,
    LayoutsCardSetting,
    LayoutsNav,
    LayoutsTemplate,
)
from semestra.modules.lms.models import (
    LmsAnnouncement,
    LmsAnnouncementFlag,
    LmsAssignment,
    LmsCalendarEvent,
    LmsConnection,
    LmsCourseLink,
    LmsImportedRef,
    LmsItemCheck,
    LmsMaterial,
    LmsProgramBinding,
    LmsSyncChange,
)
from semestra.modules.plugins.models import PluginsDefaultOffer, PluginsInstallation
from semestra.modules.plugins_builtin.habit_streak.models import HabitCheckin
from semestra.modules.plugins_builtin.pomodoro.models import PomodoroSession
from semestra.modules.schedule.models import (
    ScheduleEvent,
    ScheduleEventType,
    ScheduleFeed,
    ScheduleMeeting,
    ScheduleMeetingException,
    ScheduleSection,
)
from semestra.modules.settings.models import SettingsPreferences, SettingsUiState, SettingsValue
from semestra.modules.tasks.models import TasksItem, TasksList

SECRET_KEY = "sk-very-secret-key-123"
FEED_TOKEN_HASH = "feed-token-hash-xyz"
LMS_CREDENTIALS = "v1:sealed-canvas-token-xyz"
NOW = datetime(2026, 1, 15, 12, 0, tzinfo=UTC)


def populate(
    db: Session, user_id: str, *, name: str = "Engineering", singletons: bool = True
) -> dict[str, Any]:
    """Returns the ids of the main rows. `singletons=False` leaves out the rows a user has only
    one of (preferences, tab bars, ...), to add a second Program to the same user."""
    u = {"user_id": user_id}
    task_id = new_id()
    routine_id = new_id()
    repeat_series = new_id()
    program = AcademicsProgram(**u, name=name, timezone="America/Toronto", subject_colors={})
    db.add(program)
    db.flush()
    term = AcademicsTerm(
        **u,
        program_id=program.id,
        name="Fall 2025",
        start_date=date(2025, 9, 1),
        end_date=date(2025, 12, 20),
        breaks=[
            {"id": "b1", "name": "Reading", "start_date": "2025-10-27", "end_date": "2025-10-31"}
        ],
    )
    course = AcademicsCourse(
        **u, program_id=program.id, code="APS100", title="Orientation", credits=0.5
    )
    # An MCP client's API token, which `AgentMcpChange` rows belong to.
    token = AuthPersonalAccessToken(
        **u,
        name="Claude Desktop",
        token_hash=f"pat-hash-{program.id}",
        prefix="spat_abc",
        scopes=["read", "write"],
    )
    db.add_all([term, course, token])
    db.flush()
    category = GradingCategory(**u, course_id=course.id, key="exam", name="Exams", color="red")
    section = ScheduleSection(**u, course_id=course.id, term_id=term.id, type_code="LEC")
    db.add(section)
    db.flush()
    meeting = ScheduleMeeting(
        **u, section_id=section.id, weekday=1, start_time=time(9), end_time=time(10)
    )
    card = LayoutsCardSetting(
        instance_id=new_id(),
        **u,
        card_id="sticky-note.note",
        scope_type="course",
        scope_id=course.id,
        settings={"text": "Remember the quiz", "course": course.id},
    )
    provider = AiProvider(
        **u,
        kind="openai",
        display_name="OpenAI",
        api_key_encrypted=SECRET_KEY,
        key_hint="…123",
        capabilities=["chat"],
    )
    task_list = TasksList(**u, program_id=program.id, name="Errands")
    folder = FilesFolder(**u, course_id=course.id, name="Lectures")
    import_session = ImportsSession(
        **u,
        program_id=program.id,
        source_kind="ics",
        target={"program_id": program.id},
        status="review",
    )
    connection = LmsConnection(
        **u,
        provider="canvas",
        display_name="Quercus",
        config_json={"base_url": "https://q.example.edu"},
        credentials_encrypted=LMS_CREDENTIALS,
        credentials_hint_json={"token": "…xyz"},
        account_name="Alice",
    )
    chat = AgentSession(
        **u, program_id=program.id, title="Plan the week", created_at=NOW, updated_at=NOW
    )
    db.add_all(
        [category, meeting, card, provider, task_list, folder, import_session, connection, chat]
    )
    db.flush()
    db.add(
        FilesSourceFolder(
            **u,
            course_id=course.id,
            source_kind="lms",
            path='["module:1"]',
            name="Week 1",
            source_name="Quercus",
            folder_id=folder.id,
        )
    )
    db.add(FilesOrganizePlan(**u, course_id=course.id, job_id=new_id(), moves=[], left=1))
    # A link: a stored file needs storage, see `test_course_files_travel_with_their_contents`.
    link = FilesItem(
        **u,
        course_id=course.id,
        folder_id=folder.id,
        kind="link",
        display_name="Syllabus",
        url="https://example.com/syllabus",
    )
    course_link = LmsCourseLink(
        **u,
        course_id=course.id,
        program_id=program.id,
        connection_id=connection.id,
        external_course_id="101",
        external_code="APS100",
        total_score=88.5,
        total_grade="A-",
        area_reads={
            "calendar": {"result": "whole", "at": NOW.isoformat(), "read_at": NOW.isoformat()}
        },
    )
    db.add_all(
        [
            link,
            course_link,
            LmsProgramBinding(**u, program_id=program.id, connection_id=connection.id),
            chat_message := AgentMessage(
                **u, session_id=chat.id, role="assistant", content=[], created_at=NOW
            ),
        ]
    )
    db.flush()
    # Derived rows: purged with the account, never exported.
    document = FilesDocument(**u, item_id=link.id, parser_fingerprint="html-1", created_at=NOW)
    db.add(document)
    db.flush()
    db.add_all(
        [
            FilesDocumentPage(**u, document_id=document.id, page_no=1, markdown="# Syllabus"),
            FilesChunk(
                **u,
                document_id=document.id,
                item_id=link.id,
                course_id=course.id,
                chunk_no=0,
                page_from=1,
                page_to=1,
                text="Syllabus",
                token_count=1,
                content_hash="h",
            ),
            FilesIndexState(**u, item_id=link.id, vector_document_id=document.id, updated_at=NOW),
        ]
    )
    db.flush()
    assessment_id = new_id()
    attachment_id = new_id()
    pomodoro_card = LayoutsCardSetting(
        instance_id=new_id(),
        **u,
        card_id="pomodoro.timer",
        scope_type="program",
        scope_id=program.id,
        settings={},
    )
    db.add(pomodoro_card)
    db.add_all(
        [
            AcademicsCourseTerm(**u, course_id=course.id, term_id=term.id),
            GradingScale(
                **u,
                program_id=program.id,
                bands=[{"min": 85, "max": 100, "points": 4.0, "letter": "A"}],
                default_categories=[{"key": "exam", "name": "Exams", "color": "red"}],
            ),
            GradingCourseResult(**u, course_id=course.id, target_points=3.7),
            GradingAssessment(
                **u,
                id=assessment_id,
                course_id=course.id,
                category_id=category.id,
                title="Midterm",
                due_date=date(2025, 10, 20),
                due_time=time(10, 0),
                weight=30,
                score_percentage=88,
            ),
            ScheduleEventType(**u, program_id=program.id, code="LEC", name="Lecture"),
            ScheduleMeetingException(
                **u, meeting_id=meeting.id, original_date=date(2025, 9, 8), kind="cancelled"
            ),
            ScheduleEvent(
                **u,
                program_id=program.id,
                term_id=term.id,
                course_id=course.id,
                title="Final exam",
                start_at=datetime(2025, 12, 15, 14, tzinfo=UTC),
                end_at=datetime(2025, 12, 15, 17, tzinfo=UTC),
            ),
            ScheduleEvent(
                **u,
                program_id=program.id,
                title="Reading week",
                all_day=True,
                start_date=date(2025, 11, 3),
                end_date=date(2025, 11, 7),
            ),
            ScheduleFeed(
                **u,
                program_id=program.id,
                token_hash=f"{FEED_TOKEN_HASH}-{program.id}",
                prefix="abcd",
                created_at=NOW,
            ),
            SettingsUiState(**u, key=f"courses.sort.{program.id}", value={"by": "code"}),
            SettingsValue(
                **u, namespace="lms.materials", scope_type="program", scope_id=program.id, data={}
            ),
            LayoutsBoard(
                **u,
                scope_type="course",
                scope_id=course.id,
                cards=[{"instance_id": card.instance_id, "card_id": card.card_id, "x": 0, "y": 0}],
            ),
            AiUsageEvent(
                **u,
                purpose="chat",
                provider_kind="openai",
                model="gpt-5",
                source_module="assistant",
                input_tokens=1200,
                output_tokens=80,
                cached_tokens=600,
                cost_usd_estimate=0.0123,
                instance=True,
                duration_ms=900,
                status="ok",
                created_at=NOW,
            ),
            HabitCheckin(**u, instance_id=card.instance_id, day=date(2026, 1, 14)),
            ImportsItem(**u, session_id=import_session.id, type="course", data={"code": "APS100"}),
            ImportsUpload(
                **u,
                session_id=import_session.id,
                storage_key=f"users/{user_id}/imports/x",
                filename="timetable.ics",
                mime_type="text/calendar",
                size_bytes=10,
                sha256="0" * 64,
                created_at=NOW,
            ),
            lms_ref := LmsImportedRef(
                **u,
                link_id=course_link.id,
                external_id="9001",
                target_kind="assessment",
                target_id=assessment_id,
                snapshot={"title": "Midterm"},
                imported_at=NOW,
            ),
            LmsMaterial(
                **u,
                link_id=course_link.id,
                kind="link",
                external_id="77",
                item_id=link.id,
                title="Syllabus",
                version="https://example.com/syllabus",
                name="Syllabus",
                path=[["module:1", "Week 1"]],
                placed_folder_id=folder.id,
                imported_at=NOW,
            ),
            LmsAnnouncement(
                **u,
                link_id=course_link.id,
                external_id="501",
                title="Room change",
                html="<p>Room change</p>",
                posted_at=NOW,
                attachments=[{"external_id": "88", "name": "map.pdf", "size_bytes": 10}],
                read_at=NOW,
            ),
            LmsAnnouncementFlag(
                **u, course_id=course_link.course_id, external_id="501", flagged_at=NOW
            ),
            LmsCalendarEvent(
                **u,
                link_id=course_link.id,
                external_id="900",
                title="Office hours",
                location="BA 1200",
                start_at=NOW,
                end_at=NOW + timedelta(hours=1),
            ),
            AgentCall(
                **u,
                session_id=chat.id,
                message_id=chat_message.id,
                call_id="call-1",
                capability="tasks.item.create",
                args={"title": "Read chapter 3"},
                created_at=NOW,
            ),
            AgentMcpChange(
                **u,
                token_id=token.id,
                client="Claude Desktop",
                capability="tasks.item.create",
                target=["Read"],
                created_at=NOW,
            ),
            AgentSuggestions(
                **u,
                program_id=program.id,
                locale="en",
                items=[{"key": None, "course_id": None, "text": "Plan my week"}],
                generated_at=NOW,
            ),
            AgentMemory(
                **u,
                # Memory names are unique per user: one per Program seeded.
                name=f"short-answers-{name.lower().replace(' ', '-')}",
                type="feedback",
                description="Prefers short answers.",
                body="Why: reads on the phone. How to apply: a few lines, no tables.",
                source_session_id=chat.id,
                created_at=NOW,
                updated_at=NOW,
            ),
            AgentRoutine(
                **u,
                id=routine_id,
                program_id=program.id,
                title="Morning plan",
                prompt="Plan my day around @APS100",
                references=[{"kind": "course", "id": course.id, "label": "APS100"}],
                schedule={
                    "kind": "daily",
                    "time": "08:00",
                    "date": None,
                    "weekdays": [],
                    "day": None,
                },
                enabled=True,
                next_run_at=NOW,
                created_at=NOW,
                updated_at=NOW,
            ),
            AgentRoutineRun(
                **u,
                routine_id=routine_id,
                scheduled_for=NOW,
                status="done",
                session_id=chat.id,
                created_at=NOW,
            ),
            AgentPresetOffer(
                **u, program_id=program.id, preset="announcement_changes", created_at=NOW
            ),
            AgentAttachment(
                **u,
                id=attachment_id,
                session_id=chat.id,
                kind="file",
                name="notes.txt",
                storage_key=f"users/{user_id}/agent/x",
                mime="text/plain",
                size=10,
                created_at=NOW,
                doc_kind="text",
                page_count=1,
            ),
            AgentAttachmentPage(**u, attachment_id=attachment_id, page_no=1, markdown="notes"),
            LmsItemCheck(
                **u,
                link_id=course_link.id,
                kind="file",
                external_id="77",
                result="unavailable",
                reason="lms.area_hidden",
                at=NOW,
                unavailable_since=NOW,
            ),
            TasksItem(
                **u,
                id=task_id,
                program_id=program.id,
                course_id=course.id,
                list_id=task_list.id,
                title="Study for the midterm",
                due_date=date(2025, 10, 19),
                source_kind="assessment",
                source_ref=assessment_id,
            ),
            # Made from the announcement above: it names the announcement in its course.
            TasksItem(
                **u,
                program_id=program.id,
                course_id=course.id,
                title="Check the new room",
                source_kind="lms_announcement",
                source_ref=f"lms:{course.id}:announcement:501",
            ),
            # A repeat: the done task and the next one, which holds the rule.
            *(
                TasksItem(
                    **u,
                    program_id=program.id,
                    title="Weekly reading",
                    due_date=date(2025, 10, day),
                    completed_at=NOW if day == 3 else None,
                    repeat_rule=None if day == 3 else "FREQ=WEEKLY",
                    repeat_series=repeat_series,
                )
                for day in (3, 10)
            ),
            PomodoroSession(
                **u,
                instance_id=pomodoro_card.instance_id,
                course_id=course.id,
                started_at=NOW,
                ended_at=NOW.replace(minute=25),
                duration_sec=1500,
                mode="focus",
            ),
        ]
    )
    db.flush()
    db.add(
        LmsSyncChange(**u, ref_id=lms_ref.id, field="title", old="Midterm", new="Midterm 1", at=NOW)
    )
    feedback = {
        "external_id": "s1",
        "assignment_id": "9001",
        "score": 88,
        "comments": [{"id": "1", "author": "Prof", "comment": "Good", "created_at": None}],
        "rubric_scores": [{"criterion_id": "c1", "points": 9}],
    }
    assignment = {
        "external_id": "9001",
        "name": "Midterm",
        "points": 100,
        "rubric": [{"id": "c1", "description": "Clarity", "points": 10, "ratings": []}],
    }
    db.add_all(
        [
            LmsAssignment(
                **u,
                link_id=course_link.id,
                course_id=course.id,
                provider="canvas",
                external_id="9001",
                assignment=assignment,
                submission=feedback,
            ),
            # Held for the to-do: it no longer follows the assignment (M09 §3.2).
            LmsAssignment(
                **u,
                held_for_kind="task",
                held_for_id=task_id,
                course_id=course.id,
                provider="canvas",
                external_id="9001",
                assignment=assignment,
                submission=feedback,
                seen_at=NOW,
            ),
        ]
    )
    db.add_all(
        [
            CaldavConnection(
                **u,
                program_id=program.id,
                token_hash=f"caldav-token-hash-{program.id}",
                created_at=NOW,
            ),
            CaldavItem(
                **u,
                program_id=program.id,
                task_id=task_id,
                uid=f"uid-{task_id}",
                name=f"{task_id}.ics",
                ical="",
            ),
            CaldavCollection(**u, program_id=program.id, key="inbox", properties={}),
        ]
    )
    if singletons:
        db.add_all(
            [
                SettingsPreferences(
                    **u,
                    theme="dark",
                    accent="green",
                    week_start=1,
                    active_program_id=program.id,
                ),
                SettingsValue(**u, namespace="calendar", scope_type="account", data={"week": 1}),
                LayoutsNav(**u, scope_type="course", order=["grades", "schedule"], hidden=[]),
                LayoutsTemplate(**u, scope_type="course", cards=[{"card_id": "x", "size": "2x1"}]),
                PluginsInstallation(**u, plugin_id="pomodoro", installed_at=NOW),
                PluginsDefaultOffer(**u, plugin_id="pomodoro"),
                AiModelAssignment(**u, purpose="chat", provider_id=provider.id, model="gpt-5"),
                AiModelAssignment(**u, purpose="ocr", provider_id=None, model="PP-OCRv6_small"),
                AgentPreferences(**u, auto_approve=["tasks.item.create"], updated_at=NOW),
                AgentPresetOff(**u, preset="announcement_changes", created_at=NOW),
            ]
        )
    db.commit()
    return {"program": program.id, "term": term.id, "course": course.id}
