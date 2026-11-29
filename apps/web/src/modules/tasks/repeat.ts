import type { Repeat as ApiRepeat } from '@semestra/api-client'
import { formatDate, intl } from '@/lib/format'
import { dayDate, plusDays } from '@/lib/day'
import { m } from '@/paraglide/messages'

/** A repeat with every field filled in (the API leaves defaults out). */
export type Repeat = Required<ApiRepeat>
export type Weekday = Repeat['weekdays'][number]

export function fullRepeat(repeat: ApiRepeat): Repeat {
  return {
    frequency: repeat.frequency,
    interval: repeat.interval ?? 1,
    weekdays: repeat.weekdays ?? [],
    until: repeat.until ?? null,
  }
}
export type Frequency = Repeat['frequency']

/**
 * The repeat once the due date moves to `due`: moving past its end date ends it, as the server
 * does (M05 §3.4), so the end is never before the due date.
 */
export function repeatOnMove<R extends ApiRepeat>(repeat: R | null, due: string): R | null {
  return repeat?.until && repeat.until < due ? null : repeat
}

export const WEEKDAYS: readonly Weekday[] = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']
const WORKDAYS: readonly Weekday[] = ['mo', 'tu', 'we', 'th', 'fr']

/** The repeats offered in one click, like Reminders; anything else is "Custom". */
export const PRESETS = ['daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'yearly'] as const
export type Preset = (typeof PRESETS)[number]

export const PRESET_NAMES: Record<Preset, () => string> = {
  daily: m.tasks_repeat_daily,
  weekdays: m.tasks_repeat_weekdays,
  weekly: m.tasks_repeat_weekly,
  biweekly: m.tasks_repeat_biweekly,
  monthly: m.tasks_repeat_monthly,
  yearly: m.tasks_repeat_yearly,
}

/** A preset as a repeat; the end date carries over when the pattern changes. */
export function presetRepeat(preset: Preset, until: string | null = null): Repeat {
  switch (preset) {
    case 'weekdays':
      return { frequency: 'weekly', interval: 1, weekdays: [...WORKDAYS], until }
    case 'biweekly':
      return { frequency: 'weekly', interval: 2, weekdays: [], until }
    default:
      return { frequency: preset, interval: 1, weekdays: [], until }
  }
}

/** The preset a repeat is, or null when it is a custom one. */
export function presetOf(repeat: Repeat): Preset | null {
  const { frequency, interval, weekdays } = repeat
  if (frequency === 'weekly' && interval === 1 && sameDays(weekdays, WORKDAYS)) return 'weekdays'
  if (weekdays.length > 0) return null
  if (frequency === 'weekly' && interval === 2) return 'biweekly'
  return interval === 1 ? frequency : null
}

function sameDays(a: readonly Weekday[], b: readonly Weekday[]): boolean {
  return a.length === b.length && b.every((d) => a.includes(d))
}

/** Short weekday names in the UI language, Monday first ("Mon", "周一"). */
export function weekdayName(day: Weekday, width: 'short' | 'narrow' = 'short'): string {
  // 2024-01-01 was a Monday.
  const date = new Date(2024, 0, 1 + WEEKDAYS.indexOf(day))
  return intl(Intl.DateTimeFormat, { weekday: width }).format(date)
}

const EVERY: Record<Frequency, (count: { count: number }) => string> = {
  daily: m.tasks_repeat_every_days,
  weekly: m.tasks_repeat_every_weeks,
  monthly: m.tasks_repeat_every_months,
  yearly: m.tasks_repeat_every_years,
}

/**
 * "Weekly", "Every 2 weeks on Mon, Wed" ("每 2 周的周一、周三"), "Weekdays". The end date is left
 * to `repeatText`.
 */
export function repeatLabel(repeat: Repeat): string {
  const preset = presetOf(repeat)
  if (preset) return PRESET_NAMES[preset]()
  const base =
    repeat.interval === 1
      ? PRESET_NAMES[repeat.frequency]()
      : EVERY[repeat.frequency]({ count: repeat.interval })
  if (repeat.weekdays.length === 0) return base
  const weekdays = intl(Intl.ListFormat, { type: 'conjunction', style: 'narrow' }).format(
    WEEKDAYS.filter((d) => repeat.weekdays.includes(d)).map((d) => weekdayName(d)),
  )
  if (repeat.frequency === 'weekly' && repeat.interval === 1)
    return m.tasks_repeat_weekly_on({ weekdays })
  return m.tasks_repeat_on({ repeat: base, weekdays })
}

/** The whole repeat in words, with its end date: for tooltips and screen readers. */
export function repeatText(repeat: Repeat): string {
  const label = repeatLabel(repeat)
  return repeat.until
    ? m.tasks_repeat_until({ repeat: label, date: formatDate(dayDate(repeat.until)) })
    : label
}

/** The first due date of a repeat typed into a new task's title: today, or the next of its
 * weekdays from today. */
export function firstDue(repeat: Repeat, today: string): string {
  if (repeat.weekdays.length === 0) return today
  for (let ahead = 0; ahead < 7; ahead++) {
    const day = plusDays(today, ahead)
    if (repeat.weekdays.includes(WEEKDAYS[(dayDate(day).getDay() + 6) % 7]!)) return day
  }
  return today
}
