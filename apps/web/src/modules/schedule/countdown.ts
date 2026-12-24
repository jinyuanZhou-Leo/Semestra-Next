import { intl } from '@/lib/format'

/** A start this near stands out. */
export const SOON = 60 * 60_000

/** "in 25 minutes" / "in 2 hours" for a start time after `now`. */
export function countdown(startAt: string, now: number): string {
  const diff = Math.max(0, new Date(startAt).getTime() - now)
  const rtf = intl(Intl.RelativeTimeFormat, { numeric: 'auto' })
  const minutes = Math.round(diff / 60_000)
  if (minutes < 60) return rtf.format(minutes, 'minute')
  const hours = Math.round(minutes / 6) / 10
  if (hours < 24) return rtf.format(Math.round(hours), 'hour')
  return rtf.format(Math.round(hours / 24), 'day')
}
