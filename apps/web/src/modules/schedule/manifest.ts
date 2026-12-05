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
import { type CalendarOpenAction, defineModule, preloadable } from '@/app/extensions'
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
const SCHEDULE_QUERIES = [
  'scheduleSectionList',
  'scheduleSectionListForTerm',
  'scheduleEventList',
  'scheduleEventGet',
  'scheduleEventTypeList',
  'scheduleConflictList',
  'scheduleFeedGet',
] as const

/** Each of these comes with `calendar.changed`, which refreshes the calendar queries. */
const SCHEDULE_EVENTS = [
  'schedule.section.created',
  'schedule.section.updated',
  'schedule.section.deleted',
  'schedule.exception.upserted',
  'schedule.exception.deleted',
  'schedule.event.created',
  'schedule.event.updated',
  'schedule.event.deleted',
  'schedule.event_type.created',
  'schedule.event_type.updated',
  'schedule.event_type.deleted',
] as const

/** Academics changes that move or remove calendar items (course colors, terms, deletions). */
const ACADEMICS_EVENTS = [
  'academics.program.updated',
  'academics.term.updated',
  'academics.term.deleted',
  'academics.course.updated',
  'academics.course.deleted',
  'academics.course.terms_changed',
] as const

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
      prefetch: (scope, queryClient) =>
        queryClient.ensureQueryData(
          scheduleEventTypeListOptions({ path: { program_id: scope?.programId ?? '' } }),
        ),
    },
    ...(['program', 'term'] as const).map((level) => ({
      id: 'calendar',
      level,
      group: 'calendar' as const,
      title: m.schedule_settings_calendar,
      icon: Settings2,
      order: 40,
      namespace: 'calendar',
    })),
    {
      id: 'calendar',
      level: 'account',
      group: 'calendar',
      title: m.schedule_settings_calendar,
      icon: Settings2,
      order: 30,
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
  realtimeInvalidations: Object.fromEntries([
    ['calendar.changed', CALENDAR_QUERIES],
    ...SCHEDULE_EVENTS.map((event) => [event, SCHEDULE_QUERIES]),
    ...ACADEMICS_EVENTS.map((event) => [
      event,
      [...CALENDAR_QUERIES, 'scheduleSectionList', 'scheduleSectionListForTerm'],
    ]),
    ['schedule.feed.created', ['scheduleFeedGet']],
    ['schedule.feed.updated', ['scheduleFeedGet']],
    ['schedule.feed.revoked', ['scheduleFeedGet']],
  ]),
  // Every schedule write in this tab refetches the schedule and the calendar itself
  // (`invalidateSchedule`), or writes the feed it got back: its echoes, `calendar.changed`
  // included, need no second fetch. A to-do checked off on the calendar is a tasks write, whose
  // `calendar.changed` still refetches.
  realtimeSkipOwn: [
    'calendar.changed',
    ...SCHEDULE_EVENTS,
    'schedule.feed.created',
    'schedule.feed.updated',
    'schedule.feed.revoked',
  ],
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
