import type {
  CalendarOccurrenceListData,
  Occurrence,
  OneOffEvent,
  OneOffEventList,
  Occurrences,
  Section,
  Term,
} from '@semestra/api-client'
import {
  academicsProgramGetOptions,
  academicsTermGetWeeksOptions,
  academicsTermListOptions,
  calendarOccurrenceListOptions,
  calendarTodayGetOptions,
  scheduleConflictListOptions,
  scheduleEventListOptions,
  scheduleEventTypeListOptions,
  scheduleFeedGetOptions,
  scheduleSectionListForTermOptions,
  scheduleSectionListOptions,
  settingsPreferenceGetOptions,
  settingsValueGetOptions,
} from '@semestra/api-client/react-query'
import { type QueryClient, keepPreviousData, useQuery } from '@tanstack/react-query'
import { addMonths } from 'date-fns'
import { invalidateOperationPrefixes, invalidateOperations, operationIdOf } from '@/app/api'
import { operationsFilter, refreshed } from '@/app/refreshed'
import type { ModuleManifest, Scope } from '@/app/extensions'
import { PREFERENCES_STALE } from '@/app/preferences'
import { readUiPref } from '@/app/ui-pref'
import { courseListOptions } from '@/modules/academics/queries'
import { type CalendarFilters, DEFAULT_FILTERS, visibleSources } from './filters'
import { dayDate, isoDay, plusDays, weekStartOf } from '@/lib/day'
import { todayIn } from './time'

export function useEventTypes(programId: string) {
  return useQuery({
    ...scheduleEventTypeListOptions({ path: { program_id: programId } }),
  })
}

export function useSections(courseId: string, termId?: string) {
  return useQuery({
    ...scheduleSectionListOptions({
      path: { course_id: courseId },
      query: termId ? { term_id: termId } : {},
    }),
  })
}

/** Every section of the term's courses (the timetable and the export). */
export function useTermSections(termId: string, enabled = true) {
  const query = useQuery({
    ...scheduleSectionListForTermOptions({ path: { term_id: termId } }),
    enabled,
  })
  return { items: query.data?.items ?? NO_SECTIONS, isPending: query.isPending }
}

const NO_SECTIONS: Section[] = []

export function useConflicts(termId: string) {
  return useQuery({
    ...scheduleConflictListOptions({ path: { term_id: termId } }),
  })
}

export function useEvents(programId: string, query: { course_id?: string; term_id?: string }) {
  return useQuery({
    ...scheduleEventListOptions({ path: { program_id: programId }, query }),
  })
}

/**
 * Puts a one-off event just saved into the cached lists of events where it belongs now (in start
 * order, as the server lists them) and takes it off those it left, so a course's events show it
 * with the server's answer. The calendars follow by refetch (`invalidateSchedule`).
 */
export function putEvent(queryClient: QueryClient, event: OneOffEvent) {
  for (const [key, list] of queryClient.getQueriesData<OneOffEventList>({
    predicate: (q) => operationIdOf(q.queryKey) === 'scheduleEventList',
  })) {
    const head = key[0] as {
      path?: { program_id?: string }
      query?: { course_id?: string | null; term_id?: string | null; source_refs?: unknown }
    }
    if (!list || head.path?.program_id !== event.program_id || head.query?.source_refs) continue
    const belongs =
      (head.query?.course_id == null || head.query.course_id === event.course_id) &&
      (head.query?.term_id == null || head.query.term_id === event.term_id)
    const others = list.items.filter((e) => e.id !== event.id)
    if (!belongs && others.length === list.items.length) continue
    const items = belongs
      ? [...others, event].sort((a, b) =>
          a.start_at === b.start_at
            ? a.id.localeCompare(b.id)
            : a.start_at.localeCompare(b.start_at),
        )
      : others
    queryClient.setQueryData<OneOffEventList>(key, { ...list, items })
  }
}

/** Takes a one-off event just deleted off the cached lists of events. */
export function removeEvent(queryClient: QueryClient, eventId: string) {
  queryClient.setQueriesData<OneOffEventList>(
    { predicate: (q) => operationIdOf(q.queryKey) === 'scheduleEventList' },
    (list) =>
      list?.items.some((e) => e.id === eventId)
        ? { ...list, items: list.items.filter((e) => e.id !== eventId) }
        : undefined,
  )
}

export function useFeed(programId: string) {
  return useQuery(scheduleFeedGetOptions({ path: { program_id: programId } }))
}

/** The term's weeks (M02), for week pickers and labels. */
export function useCalendarInfo(termId: string) {
  return useQuery({
    ...academicsTermGetWeeksOptions({ path: { term_id: termId } }),
  })
}

function todayOptions(programId: string) {
  return calendarTodayGetOptions({ path: { program_id: programId } })
}

export function useToday(programId: string) {
  return useQuery({
    ...todayOptions(programId),
    // Keep "now" fresh on a page that stays open all day.
    refetchInterval: 5 * 60_000,
  })
}

/** The Today and Upcoming cards' data (`CardContribution.prefetch`). */
export function prefetchToday(scope: Scope, queryClient: QueryClient) {
  void queryClient.prefetchQuery(todayOptions(scope.programId))
}

export type OccurrenceParams = CalendarOccurrenceListData['query']

export function occurrenceOptions(programId: string, params: OccurrenceParams) {
  return calendarOccurrenceListOptions({ path: { program_id: programId }, query: params })
}

export function useOccurrences(programId: string, params: OccurrenceParams, enabled = true) {
  return useQuery({
    ...occurrenceOptions(programId, params),
    placeholderData: keepPreviousData,
    enabled,
  })
}

const WEEK_SOURCES = ['schedule.meetings', 'schedule.events']
/** Days shown from yesterday on: L fits 5 columns (yesterday to 3 days ahead), XL 7 (5 without weekends). */
export const WEEK_DAYS = { l: 5, xl: 7 } as const

/**
 * What the week card reads: from yesterday for the widest size, so every size shares one request.
 * The grid places items by weekday, so no weekday may show twice: without weekends that is at
 * most five days, looking a few days further ahead to skip the weekend. `today` '' (the time
 * zone is not known yet) gives an empty range.
 */
export function weekWindow(scope: Scope, today: string, showWeekends: boolean) {
  const most = showWeekends ? 7 : 5
  const span = Math.min(WEEK_DAYS.xl, most) + (showWeekends ? 0 : 2)
  const start = today ? plusDays(today, -1) : ''
  const params: OccurrenceParams = {
    start,
    end: start ? plusDays(start, span) : '',
    sources: WEEK_SOURCES,
    ...(scope.kind === 'term' ? { term_id: scope.termId } : {}),
    ...(scope.kind === 'course' ? { course_ids: [scope.courseId] } : {}),
  }
  return { most, span, params }
}

/** The week card's data (`CardContribution.prefetch`), once the Program's time zone is known. */
export function prefetchWeek(scope: Scope, queryClient: QueryClient) {
  const termId = scope.kind === 'term' ? scope.termId : undefined
  Promise.all([
    queryClient.fetchQuery(academicsProgramGetOptions({ path: { program_id: scope.programId } })),
    queryClient.fetchQuery(calendarSettingsOptions(termId)),
  ])
    .then(([program, values]) => {
      const showWeekends =
        (values.values as Partial<CalendarSettings>).show_weekends ??
        DEFAULT_CALENDAR_SETTINGS.show_weekends
      const { params } = weekWindow(scope, todayIn(program.timezone), showWeekends)
      return queryClient.prefetchQuery(occurrenceOptions(scope.programId, params))
    })
    .catch(() => undefined) // The card's own queries report errors.
}

/** The next-class card's data (`CardContribution.prefetch`): the next two weeks' meetings. */
export function prefetchNext(scope: Scope, queryClient: QueryClient) {
  if (scope.kind !== 'course') return
  queryClient
    .fetchQuery(academicsProgramGetOptions({ path: { program_id: scope.programId } }))
    .then((program) => {
      const start = todayIn(program.timezone)
      return queryClient.prefetchQuery(
        occurrenceOptions(scope.programId, nextParams(scope.courseId, start)),
      )
    })
    .catch(() => undefined)
}

export function nextParams(courseId: string, start: string): OccurrenceParams {
  return {
    start,
    end: start ? plusDays(start, 14) : '',
    sources: ['schedule.meetings'],
    course_ids: [courseId],
  }
}

export type CalendarView = CalendarSettings['default_view']
/** Where the term calendar was left (`calendar.nav.<termId>`): its view and a day it showed. */
export type CalendarNav = { view: CalendarView; date: string }

/** The day the calendar opens on: where it was left, else today within the term, else its start. */
export function calendarAnchor(
  nav: CalendarNav | null | undefined,
  term: Pick<Term, 'start_date' | 'end_date'>,
  today: string,
): string {
  return nav?.date ?? (today >= term.start_date && today <= term.end_date ? today : term.start_date)
}

/**
 * The days the calendar asks occurrences for: the week around `date`, or the six-week grid of its
 * month. Worked out here instead of read back from FullCalendar, so the request starts with the
 * page (and from its prefetch) rather than after the calendar has drawn. It covers what
 * FullCalendar shows, which may be less (hidden weekends); occurrences outside are not drawn.
 */
export function occurrenceRange(
  view: Exclude<CalendarView, 'timetable'>,
  date: string,
  firstDay: 1 | 7,
): { start: string; end: string } {
  if (view === 'month') {
    const start = weekStartOf(`${date.slice(0, 7)}-01`, firstDay)
    return { start, end: plusDays(start, 42) }
  }
  const start = weekStartOf(date, firstDay)
  return { start, end: plusDays(start, 7) }
}

/** A day in the period before (`-1`) or after (`1`) the one `date` is in, as the arrows move. */
export function stepPeriod(view: Exclude<CalendarView, 'timetable'>, date: string, step: -1 | 1) {
  return view === 'month'
    ? isoDay(addMonths(dayDate(`${date.slice(0, 7)}-01`), step))
    : plusDays(date, 7 * step)
}

export type CalendarSettings = {
  default_view: 'week' | 'month' | 'list' | 'timetable'
  day_start: string
  day_end: string
  show_weekends: boolean
  min_column_width: 0 | 140 | 200
  cancelled_display: 'strike' | 'hide'
}

const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = {
  default_view: 'week',
  day_start: '08:00',
  day_end: '22:00',
  show_weekends: true,
  min_column_width: 0,
  cancelled_display: 'strike',
}

/** The `calendar` namespace (M11), resolved for a term when given. */
export function useCalendarSettings(termId?: string): CalendarSettings {
  return useCalendarSettingsState(termId).settings
}

function calendarSettingsOptions(termId?: string) {
  return settingsValueGetOptions({
    path: { namespace: 'calendar' },
    query: termId ? { scope_type: 'term', scope_id: termId } : { scope_type: 'account' },
  })
}

/**
 * What the term calendar needs (`PageContribution.prefetch`): its settings, the term's weeks and
 * courses, and what it opens on: the occurrences of the first week (or month), or the meetings
 * when it opens on the timetable. A hovered link gets the cheap part only.
 */
export function prefetchCalendarPage(
  scope: Scope,
  queryClient: QueryClient,
  { preload, modules }: { preload: boolean; modules: readonly ModuleManifest[] },
) {
  if (scope.kind !== 'term') return
  const { programId, termId } = scope
  void queryClient.prefetchQuery(academicsTermGetWeeksOptions({ path: { term_id: termId } }))
  const settings = queryClient.fetchQuery(calendarSettingsOptions(termId))
  const courses = queryClient.fetchQuery(courseListOptions(programId, termId))
  // The filter panel lists them.
  const types = queryClient.fetchQuery(
    scheduleEventTypeListOptions({ path: { program_id: programId } }),
  )
  const opening = preload
    ? Promise.resolve()
    : Promise.all([
        settings,
        readUiPref<CalendarNav>(queryClient, `calendar.nav.${termId}`, { displayOnly: true }),
        readUiPref<CalendarFilters>(queryClient, `calendar.filters.${termId}`, {
          displayOnly: true,
        }),
        queryClient.fetchQuery(academicsProgramGetOptions({ path: { program_id: programId } })),
        queryClient.fetchQuery(academicsTermListOptions({ path: { program_id: programId } })),
        // The week start: the page renders after `PreferencesSync` has applied it, this runs before.
        queryClient.fetchQuery({ ...settingsPreferenceGetOptions(), staleTime: PREFERENCES_STALE }),
      ]).then(([values, nav, filters, program, terms, preferences]) => {
        const defaults = {
          ...DEFAULT_CALENDAR_SETTINGS,
          ...(values.values as Partial<CalendarSettings>),
        }
        const view = nav?.view ?? defaults.default_view
        if (view === 'timetable') {
          return queryClient.prefetchQuery(
            scheduleSectionListForTermOptions({ path: { term_id: termId } }),
          )
        }
        const term = terms.items.find((t) => t.id === termId)
        const sources = visibleSources(
          filters ?? DEFAULT_FILTERS,
          modules.flatMap((m) => m.calendarSources ?? []),
        )
        if (!term || sources.length === 0) return
        const date = calendarAnchor(nav, term, todayIn(program.timezone))
        return queryClient.prefetchQuery(
          occurrenceOptions(programId, {
            ...occurrenceRange(view, date, preferences.week_start),
            term_id: termId,
            sources,
          }),
        )
      })
  // The page's own queries report errors.
  Promise.all([settings, courses, types, opening]).catch(() => undefined)
}

/** `useCalendarSettings` plus whether the Program's values are still loading (defaults only). */
export function useCalendarSettingsState(termId?: string): {
  settings: CalendarSettings
  isPending: boolean
} {
  const query = useQuery(calendarSettingsOptions(termId))
  const values = query.data?.values as Partial<CalendarSettings> | undefined
  return { settings: { ...DEFAULT_CALENDAR_SETTINGS, ...values }, isPending: query.isPending }
}

/**
 * Changes one item in every cached occurrence list (checking it off shows at once); the returned
 * function puts the lists back.
 */
export function patchOccurrence(
  queryClient: QueryClient,
  id: string,
  patch: Partial<Occurrence>,
): () => void {
  const snapshot = queryClient.getQueriesData<Occurrences>({
    predicate: (query) => operationIdOf(query.queryKey) === 'calendarOccurrenceList',
  })
  for (const [key, data] of snapshot) {
    if (!data) continue
    queryClient.setQueryData<Occurrences>(key, {
      ...data,
      items: data.items.map((o) => (o.id === id ? { ...o, ...patch } : o)),
    })
  }
  return () => {
    for (const [key, data] of snapshot) queryClient.setQueryData(key, data)
  }
}

/** What shows calendar items: the term calendars and the today page. */
export const CALENDAR_QUERIES = ['calendarOccurrenceList', 'calendarTodayGet'] as const
/** What shows a section's weekly times and their changed dates, and the clashes between them. */
export const SECTION_QUERIES = [
  'scheduleSectionList',
  'scheduleSectionListForTerm',
  'scheduleConflictList',
] as const
/** What shows one-off events. */
export const EVENT_QUERIES = ['scheduleEventList', 'scheduleEventGet'] as const

/**
 * After a change made in this tab moved or checked off calendar items (M00 §4.7): the calendars
 * and the today page are read again where they are shown, the rest when next opened (an item
 * moved to another week, today's classes), with `also`, what else the change shows in (a class's
 * sections, a one-off's event). The change's echo then refetches nothing more.
 */
export function invalidateCalendar(queryClient: QueryClient, also: readonly string[] = []) {
  invalidateOperations(queryClient, [...CALENDAR_QUERIES, ...also])
}

/**
 * After an edit of a section's times or of one of its dates: refetches everything the schedule
 * and the calendar show, and waits (1 s at most, `refreshed`) for the course's sections and the
 * calendars, so the dialog closes on the new times. The answer (one meeting, one exception) is
 * not the shape those lists hold, so it is not written in.
 */
export function refreshedSchedule(queryClient: QueryClient): Promise<void> {
  invalidateSchedule(queryClient)
  return refreshed(queryClient, operationsFilter([...SECTION_QUERIES, ...CALENDAR_QUERIES]), {
    joinRunning: true,
  })
}

/** Refetch everything the schedule and the calendar show, after an edit of schedule data made in this tab. */
export function invalidateSchedule(queryClient: QueryClient) {
  invalidateOperationPrefixes(queryClient, ['schedule', 'calendar'])
}
