import type { ExternalCourse, Program } from '@semestra/api-client'
import {
  lmsCourseListOptions,
  lmsProgramBindingGetOptions,
  lmsProviderListOptions,
} from '@semestra/api-client/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { daysBetween } from '@/lib/day'
import type { SuggestedDates } from '@/modules/academics/types'
import { todayIn, wallDate } from '@/modules/schedule/time'

/** Longer than this is a year-long course or a page that never closes, not a term. */
const MAX_TERM_DAYS = 200

/**
 * The first and last day of the term the platform's courses are in: the one running on `today`,
 * else the next one to start. Of its courses' dates the pair most of them share wins, as single
 * courses may open early or close late. Null when no course says.
 */
export function platformTermDates(
  courses: readonly Pick<ExternalCourse, 'start_at' | 'end_at'>[],
  timezone: string,
  today: string,
): { start: string; end: string } | null {
  const counts = new Map<string, { start: string; end: string; courses: number }>()
  for (const course of courses) {
    if (!course.start_at || !course.end_at) continue
    const start = wallDate(course.start_at, timezone)
    const end = wallDate(course.end_at, timezone)
    if (end < today || start >= end || daysBetween(start, end) > MAX_TERM_DAYS) continue
    const key = `${start} ${end}`
    counts.set(key, { start, end, courses: (counts.get(key)?.courses ?? 0) + 1 })
  }
  const spans = [...counts.values()]
  const running = spans.filter((span) => span.start <= today)
  const best = (running.length > 0 ? running : spans).toSorted(
    (a, b) =>
      // Between terms the next one; several running overlap, so only how many share them counts.
      (running.length > 0 ? 0 : a.start.localeCompare(b.start)) ||
      b.courses - a.courses ||
      a.start.localeCompare(b.start),
  )[0]
  return best ? { start: best.start, end: best.end } : null
}

/** The dates a Program's first term opens with (M02 §5.6): its platform's, once it has one. */
export async function termDates(
  program: Program,
  queryClient: QueryClient,
): Promise<SuggestedDates | null> {
  const path = { program_id: program.id }
  // `fetchQuery`: another connection chosen meanwhile makes these stale, and its dates count.
  const binding = await queryClient.fetchQuery(lmsProgramBindingGetOptions({ path }))
  if (!binding.connection) return null
  const { provider } = binding.connection
  // The same read as the course picker's, which is often opened next.
  const [courses, platforms] = await Promise.all([
    queryClient.fetchQuery(lmsCourseListOptions({ path, query: { include_past: false } })),
    queryClient.ensureQueryData(lmsProviderListOptions()),
  ])
  const dates = platformTermDates(courses.items, program.timezone, todayIn(program.timezone))
  const from = platforms.items.find((p) => p.kind === provider)?.display_name ?? provider
  return dates && { ...dates, from }
}
