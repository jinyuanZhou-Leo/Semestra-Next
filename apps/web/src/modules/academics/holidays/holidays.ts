import { lunarToGregorian } from './lunar'

/** The days the app dresses up for (M02 §5.8). */
export type HolidayId =
  | 'new_year'
  | 'spring_eve'
  | 'spring'
  | 'lantern'
  | 'valentine'
  | 'mid_autumn'
  | 'thanksgiving'
  | 'halloween'
  | 'christmas_eve'
  | 'christmas'
  | 'new_year_eve'
  | 'term_start'
  | 'term_end'

const FIXED: Record<string, HolidayId> = {
  '01-01': 'new_year',
  '02-14': 'valentine',
  '10-31': 'halloween',
  '12-24': 'christmas_eve',
  // Christmas stays up until New Year's Eve.
  '12-25': 'christmas',
  '12-26': 'christmas',
  '12-27': 'christmas',
  '12-28': 'christmas',
  '12-29': 'christmas',
  '12-30': 'christmas',
  '12-31': 'new_year_eve',
}

const DAY_MS = 86_400_000

function shift(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** Canadian Thanksgiving: the second Monday of October. */
function thanksgiving(year: number): string {
  const weekday = new Date(Date.UTC(year, 9, 1)).getUTCDay()
  const firstMonday = 1 + ((8 - weekday) % 7)
  return `${year}-10-${String(firstMonday + 7).padStart(2, '0')}`
}

function lunarHoliday(date: string, year: number): HolidayId | null {
  const spring = lunarToGregorian(year, 1, 1)
  if (date === spring) return 'spring'
  if (date === shift(spring, -1)) return 'spring_eve'
  if (date === shift(spring, 14)) return 'lantern'
  if (date === lunarToGregorian(year, 8, 15)) return 'mid_autumn'
  return null
}

/**
 * What `date` (`YYYY-MM-DD`, the Program's local day) is, if anything: a holiday first, otherwise
 * the first or last day of one of `terms`.
 */
export function holidayOn(
  date: string,
  terms: readonly { start_date: string; end_date: string }[],
): HolidayId | null {
  const year = Number(date.slice(0, 4))
  const holiday = FIXED[date.slice(5)] ?? lunarHoliday(date, year)
  if (holiday) return holiday
  if (date === thanksgiving(year)) return 'thanksgiving'
  if (terms.some((term) => term.start_date === date)) return 'term_start'
  if (terms.some((term) => term.end_date === date)) return 'term_end'
  return null
}
