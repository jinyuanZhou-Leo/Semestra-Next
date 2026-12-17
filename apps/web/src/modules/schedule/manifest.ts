import { scheduleEventTypeListOptions } from '@semestra/api-client/react-query'
import {
  CalendarClock,
  CalendarDays,
  CalendarRange,
  CalendarCheck,
  Clock,
  ListTodo,
  Settings2,
  Sun,
  Tags,
} from 'lucide-react'
import {
  type CalendarOpenAction,
  defineModule,
  preloadable,
  type QueryKeyPrefix,
} from '@/app/extensions'
import { coursePath } from '@/modules/academics/paths'
import { MOBILE_OVERVIEW_SECTIONS, type MobileOverviewSection } from '@/modules/academics/types'
import { m } from '@/paraglide/messages'
import { TodaySubtitle } from './components/TodaySubtitle'
import { prefetchCalendarPage, prefetchNext, prefetchToday, prefetchWeek } from './queries'

/** Classes and events lead to their course's schedule; an event without a course leads nowhere. */
const OPEN_COURSE_SCHEDULE: CalendarOpenAction = {
  Label: () => m.schedule_open_course_schedule(),
  available: (o) => o.course_id != null,
  run: (o, navigate, { programId }) => {
    if (o.course_id) navigate(coursePath(programId, o.course_id, 'schedule'))
  },
}

const CALENDAR_QUERIES = ['calendarOccurrenceList', 'calendarTodayGet'] as const
const SECTION_QUERIES = [
  'scheduleSectionList',
  'scheduleSectionListForTerm',
  'scheduleConflictList',
] as const
const EVENT_QUERIES = ['scheduleEventList', 'scheduleEventGet'] as const
const TYPED_QUERIES = [...SECTION_QUERIES, ...EVENT_QUERIES, 'scheduleEventTypeList'] as const

/**
 * What each schedule change shows in (each also comes with `calendar.changed`, which refreshes
 * the calendar queries): a section or one of its dates changes the sections and their clashes, a
 * one-off event the events. Moving an event on the calendar so refetches no event types; a type
 * renamed, recoloured or deleted shows in both.
 */
const SCHEDULE_EVENTS: Record<string, readonly QueryKeyPrefix[]> = {
  'schedule.section.created': SECTION_QUERIES,
  'schedule.section.updated': SECTION_QUERIES,
  'schedule.section.deleted': SECTION_QUERIES,
  'schedule.exception.upserted': SECTION_QUERIES,
  'schedule.exception.deleted': SECTION_QUERIES,
  'schedule.event.created': EVENT_QUERIES,
  'schedule.event.updated': EVENT_QUERIES,
  'schedule.event.deleted': EVENT_QUERIES,
  'schedule.event_type.created': ['scheduleEventTypeList'],
  'schedule.event_type.updated': TYPED_QUERIES,
  'schedule.event_type.deleted': TYPED_QUERIES,
}

/**
 * Academics changes that move or remove calendar items (course colors, terms, deletions) and the
 * sections' clashes, whose shared dates follow the terms; a new term takes the to-dos without a
 * course due in its dates (M05 §3).
 */
const ACADEMICS_EVENTS = [
  'academics.program.updated',
  'academics.term.created',
  'academics.term.deleted',
  'academics.course.updated',
  'academics.course.deleted',
  'academics.course.terms_changed',
] as const

/**
 * A term's dates and breaks move its classes and the dates two sections share (their clashes);
 * its name shows only on the today page (`fields`, M00 §4.7).
 */
const termUpdated = (data: Readonly<Record<string, unknown>>): QueryKeyPrefix[] => {
  const fields = Array.isArray(data.fields) ? (data.fields as unknown[]) : []
  const has = (...names: string[]) => names.some((name) => fields.includes(name))
  return [
    ...(has('start_date', 'end_date', 'breaks', 'count_break_weeks')
      ? [...CALENDAR_QUERIES, ...SECTION_QUERIES]
      : []),
    ...(has('name') ? ['calendarTodayGet' as const] : []),
  ]
}

/**
 * M04 课表与日历: event types, sections with their weekly times and exceptions, one-off events, the term calendar
 * that merges every calendar source, the Program's "today" page, export and ICS feeds.
 * Extension point for other modules: `schedule.meetingImportSources` (see `./types.ts`).
 */
export default defineModule({
  id: 'schedule',
  kind: 'core',
  name: m.schedule_name,
  description: m.schedule_description,
  icon: CalendarDays,
  pages: [
    {
      id: 'today',
      scopes: ['program'],
      title: m.schedule_today,
      icon: Sun,
      component: preloadable(() => import('./pages/TodayPage')),
      board: 'today',
      headerSubtitle: TodaySubtitle,
      mobile: { component: preloadable(() => import('./mobile/TodayAgenda')), tab: { order: 0 } },
      // First in the sidebar, before the term's overview (M02 §5.1).
      order: -10,
    },
    {
      id: 'calendar',
      scopes: ['term'],
      title: m.schedule_nav_calendar,
      icon: CalendarDays,
      component: preloadable(() => import('./pages/CalendarPage')),
      prefetch: prefetchCalendarPage,
      order: 10,
    },
    {
      id: 'schedule',
      scopes: ['course'],
      title: m.schedule_nav_schedule,
      icon: CalendarClock,
      component: preloadable(() => import('./pages/CourseSchedulePage')),
      order: 10,
    },
  ],
  cards: [
    {
      id: 'schedule.today',
      scopes: ['today', 'program', 'term'],
      title: m.schedule_card_today,
      description: m.schedule_card_today_description,
      icon: CalendarCheck,
      sizes: ['m', 'l', 'xl'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/TodayCard')),
      prefetch: prefetchToday,
      multiple: false,
    },
    {
      id: 'schedule.upcoming',
      scopes: ['today', 'program'],
      title: m.schedule_card_upcoming,
      description: m.schedule_card_upcoming_description,
      icon: ListTodo,
      sizes: ['m', 'l'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/UpcomingCard')),
      prefetch: prefetchToday,
      multiple: false,
    },
    {
      id: 'schedule.week',
      scopes: ['term', 'course'],
      title: m.schedule_card_week,
      description: m.schedule_card_week_description,
      icon: CalendarRange,
      sizes: ['l', 'xl'],
      defaultSize: 'l',
      component: preloadable(() => import('./cards/WeekCard')),
      prefetch: prefetchWeek,
      multiple: false,
    },
    {
      id: 'schedule.next',
      scopes: ['course'],
      title: m.schedule_card_next,
      description: m.schedule_card_next_description,
      icon: Clock,
      sizes: ['s'],
      defaultSize: 's',
      component: preloadable(() => import('./cards/NextCard')),
      prefetch: prefetchNext,
      multiple: false,
    },
  ],
  defaultBoard: {
    today: [
      { card: 'schedule.today', size: 'xl' },
      { card: 'schedule.upcoming', size: 'l' },
    ],
  },
  settingsSections: [
    {
      id: 'event-types',
      level: 'program',
      group: 'calendar',
      title: m.schedule_settings_event_types,
      description: m.schedule_settings_event_types_description,
      icon: Tags,
      order: 30,
      component: preloadable(() =>
        import('./settings/EventTypesSection').then((s) => ({ default: s.EventTypesSection })),
      ),
      // The Program's event types: found by the section's title.
      search: null,
      prefetch: (scope, queryClient) =>
        queryClient.ensureQueryData(
          scheduleEventTypeListOptions({ path: { program_id: scope?.programId ?? '' } }),
        ),
    },
    {
      id: 'calendar',
      level: 'account',
      // How calendars look is a personal preference, the same in every Program.
      group: 'preferences',
      title: m.schedule_settings_calendar,
      icon: Settings2,
      order: 40,
      namespace: 'calendar',
      fields: {
        order: [
          'default_view',
          'day_start',
          'day_end',
          'show_weekends',
          'min_column_width',
          'cancelled_display',
        ],
      },
    },
  ],
  calendarSources: [
    {
      source: 'schedule.meetings',
      label: m.schedule_source_meetings,
      icon: CalendarDays,
      defaultVisible: true,
      open: OPEN_COURSE_SCHEDULE,
    },
    {
      source: 'schedule.events',
      label: m.schedule_source_events,
      icon: CalendarClock,
      defaultVisible: true,
      open: OPEN_COURSE_SCHEDULE,
    },
  ],
  uiPrefPrefixes: ['calendar.'],
  // The today page and the weeks of the calendar: shown at once when opened again, then read again (`app/kept-queries.ts`).
  keptQueries: {
    operations: ['calendarTodayGet', 'calendarOccurrenceList', 'scheduleEventTypeList'],
    sameDay: ['calendarTodayGet'],
  },
  realtimeInvalidations: Object.fromEntries([
    ['calendar.changed', CALENDAR_QUERIES],
    ...Object.entries(SCHEDULE_EVENTS),
    ...ACADEMICS_EVENTS.map((event) => [event, [...CALENDAR_QUERIES, ...SECTION_QUERIES]]),
    ['academics.term.updated', [termUpdated]],
    ['schedule.feed.created', ['scheduleFeedGet']],
    ['schedule.feed.updated', ['scheduleFeedGet']],
    ['schedule.feed.revoked', ['scheduleFeedGet']],
  ]),
  extensions: {
    [MOBILE_OVERVIEW_SECTIONS]: [
      {
        id: 'schedule.classes',
        order: 10,
        component: preloadable(() => import('./mobile/CourseClassesSection')),
      },
    ] satisfies MobileOverviewSection[],
  },
})
