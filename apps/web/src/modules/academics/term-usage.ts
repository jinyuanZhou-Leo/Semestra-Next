import type { TermUsage } from '@semestra/api-client'
import { intl } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'

/** Words for what a course has in a term (`academics.course.preview_set_terms`), by kind. */
const KINDS: Record<string, (count: number) => string> = {
  'schedule.sections': (count) =>
    count === 1
      ? m.academics_term_usage_sections_one()
      : m.academics_term_usage_sections({ count }),
  'schedule.meetings': (count) =>
    count === 1
      ? m.academics_term_usage_meetings_one()
      : m.academics_term_usage_meetings({ count }),
  'schedule.exceptions': (count) =>
    count === 1
      ? m.academics_term_usage_exceptions_one()
      : m.academics_term_usage_exceptions({ count }),
}

/** "2 sections, 5 class times and 1 cancelled or moved class". */
export function termUsageText(usage: readonly TermUsage[]): string {
  return listText(usage.flatMap((u) => KINDS[u.kind]?.(u.count) ?? []))
}

/** Names in a sentence: "A, B and C"; in Chinese "A、B、C", which keeps the spaces around Latin
 * words that `Intl.ListFormat`'s "和" drops. */
export function listText(parts: string[]): string {
  if (getLocale() === 'zh-CN') return parts.join('、')
  return intl(Intl.ListFormat, { type: 'conjunction' }).format(parts)
}
