import type { Course, EventType } from '@semestra/api-client'
import type { CalendarSourceContribution } from '@/app/extensions'

/** The calendar's filters, saved per term (`calendar.filters.<termId>`, M04 §5.2). */
export type CalendarFilters = {
  /** Sources the user switched on or off; others follow their `defaultVisible`. */
  sources: Record<string, boolean>
  /** Hidden rather than shown, so a new course appears without touching the filters. */
  hiddenCourses: string[]
  /** Ids of the event types hidden, like courses; missing in filters saved before it. */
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

/**
 * What the filters hide right now: only courses of the term and types of the Program that still
 * exist, so ones deleted (or moved out of the term) since then hide nothing and don't mark the
 * filter button, and a type made again later with the same code starts shown. Types are matched
 * to items by their code, which is unique in a Program and can't change.
 */
export type HiddenNow = { courses: string[]; typeCodes: string[] }

export function hiddenNow(
  filters: CalendarFilters,
  courses: readonly Pick<Course, 'id'>[],
  types: readonly Pick<EventType, 'id' | 'code'>[],
): HiddenNow {
  const typeIds = filters.hiddenTypes ?? []
  return {
    courses: courses.filter((c) => filters.hiddenCourses.includes(c.id)).map((c) => c.id),
    typeCodes: types.filter((t) => typeIds.includes(t.id)).map((t) => t.code),
  }
}

/** Whether an item passes the course and type filters (items without either always do). */
export function passesFilters(
  hidden: HiddenNow,
  item: { course_id?: string | null; type_code?: string | null },
): boolean {
  return (
    (!item.course_id || !hidden.courses.includes(item.course_id)) &&
    (!item.type_code || !hidden.typeCodes.includes(item.type_code))
  )
}

/** Whether the filters hide anything a fresh calendar would show: the toolbar marks it. */
export function hidesSomething(
  filters: CalendarFilters,
  sources: readonly CalendarSourceContribution[],
  hidden: HiddenNow,
): boolean {
  return (
    hidden.courses.length > 0 ||
    hidden.typeCodes.length > 0 ||
    sources.some((s) => s.defaultVisible && filters.sources[s.source] === false)
  )
}
