import { caldavConnectionListOptions } from '@semestra/api-client/react-query'
import { ListChecks, ListTodo, Smartphone, Sun } from 'lucide-react'
import { defineModule, preloadable } from '@/app/extensions'
import { coursePath, termPath } from '@/modules/academics/paths'
import { MOBILE_OVERVIEW_SECTIONS, type MobileOverviewSection } from '@/modules/academics/types'
import { ASSESSMENT_COLUMNS, type AssessmentColumn } from '@/modules/grading/types'
import { m } from '@/paraglide/messages'
import NewTaskButton from './cards/NewTaskButton'
import { TaskDueWatcher } from './DueWatcher'
import { completeFromCalendar, rescheduleFromCalendar } from './calendar'
import AssessmentTaskCell from './components/AssessmentTaskCell'
import { CalendarOpenLabel, CalendarTaskLinks } from './components/CalendarOpen'
import {
  courseTasksOptions,
  prefetchTaskCounts,
  prefetchTaskList,
  prefetchTasksPage,
  prefetchTodayTasks,
} from './queries'

const TASK_QUERIES = ['tasksItemQuery', 'tasksItemGet', 'tasksListList', 'tasksItemCount'] as const
const CALENDAR_QUERIES = ['calendarOccurrenceList', 'calendarTodayGet'] as const
const TASK_EVENTS = [
  'tasks.item.created',
  'tasks.item.updated',
  'tasks.item.completed',
  'tasks.item.deleted',
  'tasks.list.created',
  'tasks.list.updated',
  'tasks.list.deleted',
]
/**
 * What a task's term is derived from (M05 §3): its course's terms and the terms' dates. A change
 * moves tasks between the terms' views and counts of that Program. Not `academics.course.updated`:
 * a course's own fields (name, code, color, how many terms it spans) change no task's term and no
 * task read; its terms change with `terms_changed`, and rows show the course from the course list.
 */
const TERM_EVENTS = ['academics.term.created', 'academics.course.terms_changed']
/** The Program's term views and counts (and their overdue answers). */
const programViews = (data: Readonly<Record<string, unknown>>) =>
  (['tasksItemQuery', 'tasksItemCount'] as const).map((_id) => ({
    _id,
    path: { program_id: data.program_id },
  }))

/**
 * M05 待办: task lists and tasks per Program, smart lists, a tasks page for every term and course,
 * three board cards, the `tasks.due` calendar source (check off, drag and create from the calendar)
 * and the task of every dated assessment.
 */
export default defineModule({
  id: 'tasks',
  kind: 'core',
  name: m.tasks_name,
  description: m.tasks_description,
  icon: ListChecks,
  overlays: [TaskDueWatcher],
  pages: [
    {
      id: 'tasks',
      scopes: ['program', 'term', 'course'],
      title: m.tasks_name,
      icon: ListChecks,
      component: preloadable(() => import('./pages/TasksPage')),
      prefetch: prefetchTasksPage,
      mobile: {
        component: preloadable(() => import('./mobile/TasksMobilePage')),
        scopes: ['program'],
        tab: { order: 10 },
      },
      order: 20,
    },
  ],
  searchProviders: [
    {
      id: 'tasks.items',
      title: m.tasks_name,
      icon: ListChecks,
      order: 10,
      search: (query, scope, queryClient) =>
        import('./search').then((search) => search.searchTasks(query, scope, queryClient)),
    },
  ],
  cards: [
    {
      id: 'tasks.today',
      scopes: ['today', 'program', 'term'],
      title: m.tasks_card_today,
      description: m.tasks_card_today_description,
      icon: Sun,
      sizes: ['m', 'l'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/TodayCard')),
      prefetch: prefetchTodayTasks,
      multiple: false,
      headerActions: NewTaskButton,
    },
    {
      id: 'tasks.list',
      scopes: ['term', 'course'],
      title: m.tasks_card_list,
      description: m.tasks_card_list_description,
      icon: ListTodo,
      sizes: ['m', 'l'],
      defaultSize: 'm',
      component: preloadable(() => import('./cards/ListCard')),
      settings: () => import('./cards/schema'),
      prefetch: prefetchTaskList,
      multiple: true,
      headerActions: NewTaskButton,
    },
    {
      id: 'tasks.counter',
      scopes: ['term'],
      title: m.tasks_card_counter,
      description: m.tasks_card_counter_description,
      icon: ListTodo,
      sizes: ['s'],
      defaultSize: 's',
      component: preloadable(() => import('./cards/CounterCard')),
      prefetch: prefetchTaskCounts,
      multiple: false,
    },
  ],
  defaultBoard: {
    today: [{ card: 'tasks.today', size: 'l' }],
  },
  settingsSections: [
    {
      id: 'tasks',
      level: 'program',
      untitled: true,
      group: 'tasks',
      title: m.tasks_name,
      icon: ListChecks,
      order: 50,
      namespace: 'tasks',
    },
    {
      id: 'tasks-reminders',
      level: 'program',
      group: 'tasks',
      title: m.tasks_reminders_title,
      description: m.tasks_reminders_description,
      icon: Smartphone,
      order: 60,
      component: preloadable(() => import('./settings/RemindersSection')),
      // The connected devices: found by the section's title.
      search: null,
      prefetch: (scope, queryClient) =>
        queryClient.ensureQueryData(
          caldavConnectionListOptions({ path: { program_id: scope?.programId ?? '' } }),
        ),
      // Only on servers that run the CalDAV server (`SEMESTRA_CALDAV`).
      available: async (scope, queryClient) =>
        (
          await queryClient.ensureQueryData({
            ...caldavConnectionListOptions({ path: { program_id: scope?.programId ?? '' } }),
            retry: false,
          })
        ).available,
    },
  ],
  calendarSources: [
    {
      source: 'tasks.due',
      label: m.tasks_calendar_source,
      icon: ListChecks,
      defaultVisible: true,
      open: {
        Label: CalendarOpenLabel,
        run: (occurrence, navigate, { programId }) => {
          // An assessment's task opens its row in the course's gradebook.
          const assessment = occurrence.meta?.assessment_id
          if (occurrence.course_id && assessment)
            navigate(
              `${coursePath(programId, occurrence.course_id, 'grades')}?assessment=${encodeURIComponent(assessment)}`,
            )
          else {
            // The to-do's details open on its page (`?task=`).
            const task = `?task=${encodeURIComponent(occurrence.ref.id)}`
            if (occurrence.course_id)
              navigate(`${coursePath(programId, occurrence.course_id, 'tasks')}${task}`)
            else if (occurrence.meta?.term_id)
              navigate(`${termPath(programId, occurrence.meta?.term_id, 'tasks')}${task}`)
            else navigate(`/p/${programId}/tasks${task}`)
          }
        },
      },
      More: CalendarTaskLinks,
      complete: completeFromCalendar,
      reschedule: rescheduleFromCalendar,
      create: {
        label: m.tasks_calendar_create,
        form: preloadable(() => import('./components/CalendarTaskForm')),
      },
    },
  ],
  extensions: {
    [MOBILE_OVERVIEW_SECTIONS]: [
      {
        id: 'tasks.course',
        order: 30,
        component: preloadable(() => import('./mobile/CourseTasksSection')),
      },
    ] satisfies MobileOverviewSection[],
    [ASSESSMENT_COLUMNS]: [
      {
        id: 'tasks.todo',
        header: m.tasks_assessment_column,
        Cell: AssessmentTaskCell,
        query: ({ programId, courseId }) => courseTasksOptions(programId, courseId),
      },
    ] satisfies AssessmentColumn[],
  },
  uiPrefPrefixes: ['tasks.'],
  // The to-do lists and their counts: shown at once when opened again, then read again (`app/kept-queries.ts`).
  keptQueries: {
    operations: ['tasksItemQuery', 'tasksItemCount', 'tasksListList'],
    // Due today, overdue and what those count.
    sameDay: ['tasksItemQuery', 'tasksItemCount'],
  },
  realtimeInvalidations: Object.fromEntries([
    ...TASK_EVENTS.map((event) => [event, TASK_QUERIES]),
    ['calendar.changed', CALENDAR_QUERIES],
    ...TERM_EVENTS.map((event) => [event, [programViews]]),
    // Only a term's dates move tasks between terms; its name and breaks do not.
    [
      'academics.term.updated',
      [
        (data: Readonly<Record<string, unknown>>) =>
          Array.isArray(data.fields) &&
          data.fields.some((field) => field === 'start_date' || field === 'end_date')
            ? programViews(data)
            : [],
      ],
    ],
    // The Program's day moved: what is due today and overdue (M05 §3).
    [
      'academics.program.updated',
      [
        (data: Readonly<Record<string, unknown>>) =>
          Array.isArray(data.fields) && data.fields.includes('timezone') ? programViews(data) : [],
      ],
    ],
    ['academics.course.deleted', ['tasksItemQuery', 'tasksItemCount']],
    ['academics.term.deleted', [...TASK_QUERIES]],
    ['settings.values.updated', ['tasksItemQuery', 'tasksItemCount']],
    ['caldav.connection.changed', ['caldavConnectionList']],
  ]),
})
