import type { CalendarSourceContribution } from '@/app/extensions'

/** The calendar's filters, saved per term (`calendar.filters.<termId>`, M04 §5.2). */
export type CalendarFilters = {
  /** Sources the user switched on or off; others follow their `defaultVisible`. */
  sources: Record<string, boolean>
  /** Hidden rather than shown, so a new course appears without touching the filters. */
  hiddenCourses: string[]
  /**
   * Codes of the event types hidden (LEC, TUT…): classes of sections of that type and one-off
   * events of it. Hidden rather than shown, like courses; missing in filters saved before it.
   */
  hiddenTypes?: string[]
  /** null follows the "cancelled classes" preference. */
  showCancelled: boolean | null
}

export const DEFAULT_FILTERS: CalendarFilters = {
  sources: {},
  hiddenCourses: [],
  hiddenTypes: [],
  showCancelled: null,
}

export function visibleSources(
  filters: CalendarFilters,
  sources: readonly CalendarSourceContribution[],
): string[] {
  return sources.filter((s) => filters.sources[s.source] ?? s.defaultVisible).map((s) => s.source)
}

/** Whether an item passes the course and type filters (items without either always do). */
export function passesFilters(
  filters: Pick<CalendarFilters, 'hiddenCourses' | 'hiddenTypes'>,
  item: { course_id?: string | null; type_code?: string | null },
): boolean {
  return (
    (!item.course_id || !filters.hiddenCourses.includes(item.course_id)) &&
    (!item.type_code || !(filters.hiddenTypes ?? []).includes(item.type_code))
  )
}

/** Whether the filters hide anything a fresh calendar would show: the toolbar marks it. */
export function hidesSomething(
  filters: CalendarFilters,
  sources: readonly CalendarSourceContribution[],
): boolean {
  return (
    filters.hiddenCourses.length > 0 ||
    (filters.hiddenTypes ?? []).length > 0 ||
    sources.some((s) => s.defaultVisible && filters.sources[s.source] === false)
  )
}
