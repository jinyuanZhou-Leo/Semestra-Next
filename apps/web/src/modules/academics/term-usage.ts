import type { TermUsage } from '@semestra/api-client'
import { intl } from '@/lib/format'
import { termUsageMessages } from '@/lib/message-groups/term-usage.gen'
import { getLocale } from '@/paraglide/runtime'

/** "3 class times": one kind of what leaving terms deletes (`academics.course.preview_set_terms`),
 * from `term_usage_<module>_<kind>` and `..._one`, which the backend checks every registered
 * kind has. */
function usageText({ kind, count }: TermUsage): string {
  const key = `term_usage_${kind.replaceAll('.', '_')}`
  const text = termUsageMessages[count === 1 ? `${key}_one` : key]
  return text ? text({ count }) : `${kind}: ${count}`
}

/** "2 sections, 5 class times and 1 cancelled or moved class". */
export function termUsageText(usage: readonly TermUsage[]): string {
  return listText(usage.map(usageText))
}

/** Names in a sentence: "A, B and C"; in Chinese "A、B、C", which keeps the spaces around Latin
 * words that `Intl.ListFormat`'s "和" drops. */
export function listText(parts: string[]): string {
  if (getLocale() === 'zh-CN') return parts.join('、')
  return intl(Intl.ListFormat, { type: 'conjunction' }).format(parts)
}
