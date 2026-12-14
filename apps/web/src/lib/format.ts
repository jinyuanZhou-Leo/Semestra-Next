import { differenceInCalendarDays } from 'date-fns'
import { getLocale } from '@/paraglide/runtime'

/**
 * Locale-aware formatting (M00 §4.5). Always format through these helpers, never by hand.
 * The clock format and first day of the week follow the user's preferences (M11); an explicit
 * `hour12` option overrides the clock preference for one call.
 */

export type FormatPreferences = {
  timeFormat: 'auto' | '12h' | '24h'
  /** 1 = Monday, 7 = Sunday (the account's, M11 §2); null until the preferences have loaded. */
  weekStart: 1 | 7 | null
}

type Formatter = Intl.DateTimeFormat | Intl.NumberFormat | Intl.RelativeTimeFormat | Intl.ListFormat
const formatters = new Map<string, Formatter>()

/**
 * An `Intl` formatter for these options in the interface language (or `locale`), built once:
 * building one costs about 70 times as much as formatting with it, and a table or task list
 * formats hundreds of values per render. One without a `timeZone` keeps the system time zone it
 * was built in, even if the system's changes while the page is open.
 */
export function intl<F extends Formatter, O extends object>(
  Kind: new (locale: string, options: O) => F,
  options: NoInfer<O>,
  locale: string = getLocale(),
): F {
  const key = `${Kind.name} ${locale} ${JSON.stringify(options)}`
  let formatter = formatters.get(key) as F | undefined
  if (!formatter) {
    formatter = new Kind(locale, options)
    formatters.set(key, formatter)
  }
  return formatter
}

let preferences: FormatPreferences = { timeFormat: 'auto', weekStart: null }

export function getFormatPreferences(): FormatPreferences {
  return preferences
}

/** Set by `PreferencesSync` once the user's preferences are known. */
export function setFormatPreferences(next: FormatPreferences) {
  preferences = next
}

function hourCycle(opts: { hour12?: boolean }): { hourCycle?: 'h12' | 'h23' } {
  const hour12 =
    opts.hour12 ??
    (preferences.timeFormat === 'auto' ? undefined : preferences.timeFormat === '12h')
  // `hourCycle` instead of `hour12: false`, which prints midnight as "24:00" in some locales.
  return hour12 === undefined ? {} : { hourCycle: hour12 ? 'h12' : 'h23' }
}

/**
 * The first day of the week as 1 (Monday) or 7 (Sunday): the account's (M11 §2). Signed out, before
 * the preferences load, it is the one a new account in this language gets.
 */
export function firstDayOfWeek(): 1 | 7 {
  return preferences.weekStart ?? (getLocale().startsWith('zh') ? 1 : 7)
}

export function formatDateTime(value: string | Date, opts: { hour12?: boolean } = {}): string {
  return intl(Intl.DateTimeFormat, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...hourCycle(opts),
  }).format(new Date(value))
}

/** Two moments as one range: "Dec 5, 2026, 5:00 – 6:00 PM" on one day. */
export function formatDateTimeRange(start: string | Date, end: string | Date): string {
  return intl(Intl.DateTimeFormat, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...hourCycle({}),
  }).formatRange(new Date(start), new Date(end))
}

const AGO_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['week', 7 * 86_400],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
]

/** "5 minutes ago", "yesterday", "now": a past moment in its largest whole unit. */
export function formatTimeAgo(value: string | Date, now: number = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(value).getTime()) / 1000)
  const rtf = intl(Intl.RelativeTimeFormat, { numeric: 'auto' })
  for (const [unit, size] of AGO_UNITS) {
    if (seconds >= size) return rtf.format(-Math.floor(seconds / size), unit)
  }
  return rtf.format(0, 'second')
}

/** "today", "tomorrow", "in 5 days": how many calendar days until a moment. */
export function formatDaysUntil(value: string | Date, now: number = Date.now()): string {
  const days = differenceInCalendarDays(new Date(value), now)
  return intl(Intl.RelativeTimeFormat, { numeric: 'auto' }).format(days, 'day')
}

/**
 * A calendar day: a Date, an ISO timestamp, or a date-only `YYYY-MM-DD` from the API. `short`
 * leaves out the year ("Jan 15"), for chart axes and labels within one recent range; `weekday`
 * adds the day of the week to a short one ("Thu, Jan 15", "1月15日周四").
 */
export function formatDate(
  value: string | Date,
  opts: { short?: boolean; weekday?: boolean } = {},
): string {
  // `new Date('2026-01-15')` is midnight UTC, which west of Greenwich is still the 14th locally:
  // a date without a time is a calendar day and keeps its own day.
  const calendarDay = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  return intl(Intl.DateTimeFormat, {
    ...(opts.short
      ? { month: 'short', day: 'numeric', ...(opts.weekday ? { weekday: 'short' } : {}) }
      : { dateStyle: 'medium' }),
    ...(calendarDay ? { timeZone: 'UTC' } : {}),
  }).format(new Date(value))
}

/**
 * When something happened, as lists show it (a file added, an announcement posted): the time if
 * today, the day without the year if this year, else the full date.
 */
export function formatStamp(value: string | Date, now: number = Date.now()): string {
  const date = new Date(value)
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) return formatTime(date)
  return formatDate(date, { short: date.getFullYear() === today.getFullYear() })
}

/** A time of day: a Date, an ISO timestamp, or a local `HH:MM[:SS]` from the API. */
export function formatTime(value: string | Date, opts: { hour12?: boolean } = {}): string {
  const date =
    typeof value === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(value)
      ? new Date(`1970-01-01T${value}`)
      : new Date(value)
  return intl(Intl.DateTimeFormat, { timeStyle: 'short', ...hourCycle(opts) }).format(date)
}

/** `ratio` is a fraction: 0.875 → "87.5%". */
export function formatPercent(ratio: number, maxFractionDigits = 1): string {
  return intl(Intl.NumberFormat, {
    style: 'percent',
    maximumFractionDigits: maxFractionDigits,
  }).format(ratio)
}

export function formatGpa(value: number, fractionDigits = 2): string {
  return intl(Intl.NumberFormat, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value)
}

export function formatCredits(value: number): string {
  return intl(Intl.NumberFormat, { maximumFractionDigits: 2 }).format(value)
}

export function formatBytes(bytes: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return intl(Intl.NumberFormat, {
    style: 'unit',
    unit: units[unit],
    unitDisplay: 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value)
}

/** A count, in full. */
export function formatCount(value: number): string {
  return intl(Intl.NumberFormat, { maximumFractionDigits: 0 }).format(value)
}

const TOKEN_UNITS = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'k'],
] as const

/** A token count, short: "840", "12k", "1.2M" in every language (not "1.2万"). */
export function formatTokens(value: number): string {
  const short = intl(Intl.NumberFormat, { maximumFractionDigits: 1 })
  for (const [size, unit] of TOKEN_UNITS) {
    // 999,960 rounds to "1000k": the next unit up takes it.
    if (Math.abs(value) >= size * 0.99995) return `${short.format(value / size)}${unit}`
  }
  return formatCount(value)
}

/** An amount in US dollars (provider prices); small amounts keep enough digits to be non-zero. */
export function formatUsd(value: number): string {
  return intl(Intl.NumberFormat, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value !== 0 && Math.abs(value) < 0.01 ? 4 : 2,
  }).format(value)
}

/** Localized weekday name; `weekday` is ISO: 1 = Monday … 7 = Sunday. */
export function weekdayName(weekday: number, width: 'long' | 'short' | 'narrow' = 'long'): string {
  // 2024-01-01 was a Monday.
  return intl(Intl.DateTimeFormat, { weekday: width }).format(new Date(2024, 0, weekday))
}
