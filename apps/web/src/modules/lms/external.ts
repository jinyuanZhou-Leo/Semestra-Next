import type { ExternalCourse } from '@semestra/api-client'
import { m } from '@/paraglide/messages'

export type TermGroup = { term: string; courses: ExternalCourse[] }

/** Whether a platform course runs during the given days (both ends inclusive, `YYYY-MM-DD`). */
export function runsDuring(course: ExternalCourse, start?: string, end?: string): boolean {
  if (!start || !end || !course.start_at || !course.end_at) return false
  return course.start_at.slice(0, 10) <= end && course.end_at.slice(0, 10) >= start
}

/**
 * External courses by the platform's term (M09 §7.1): the terms running during `during` (the
 * term the courses are for) first, then current terms, then newest.
 */
export function groupByTerm(
  courses: readonly ExternalCourse[],
  during?: { start?: string; end?: string },
): TermGroup[] {
  const groups = new Map<string, ExternalCourse[]>()
  for (const course of courses) {
    const term = course.term || m.lms_term_none()
    groups.set(term, [...(groups.get(term) ?? []), course])
  }
  const newest = (list: ExternalCourse[]) =>
    Math.max(0, ...list.map((c) => Date.parse(c.start_at ?? '') || 0))
  return [...groups]
    .map(([term, list]) => ({ term, courses: list }))
    .toSorted(
      (a, b) =>
        Number(b.courses.some((c) => runsDuring(c, during?.start, during?.end))) -
          Number(a.courses.some((c) => runsDuring(c, during?.start, during?.end))) ||
        Number(b.courses.some((c) => c.is_current)) - Number(a.courses.some((c) => c.is_current)) ||
        newest(b.courses) - newest(a.courses),
    )
}

export function externalLabel(course: { code?: string | null; name: string }): string {
  return course.code && !course.name.startsWith(course.code)
    ? `${course.code} · ${course.name}`
    : course.name
}
