import type { Repeat as ApiRepeat, ShownRepeat } from '@semestra/api-client'
import { formatDate, intl, weekdayName } from '@/lib/format'
import { dayDate, isoWeekday, plusDays } from '@/lib/day'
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

/** A repeat weekday as an ISO weekday (1 = Monday … 7 = Sunday), and back. */
export function isoOf(day: Weekday): number {
  return WEEKDAYS.indexOf(day) + 1
}
export function weekdayOfIso(weekday: number): Weekday {
  return WEEKDAYS[weekday - 1] ?? 'mo'
}

/** The repeat weekday a date falls on. */
export function weekdayOfDate(day: string): Weekday {
  return weekdayOfIso(isoWeekday(dayDate(day)))
}

const EVERY: Record<Frequency, string> = {
  daily: 'tasks_repeat_every_days',
  weekly: 'tasks_repeat_every_weeks',
  monthly: 'tasks_repeat_every_months',
  yearly: 'tasks_repeat_every_years',
}

/**
 * How a repeat is worded, as message keys: a preset by name, else every `count` units, then its
 * weekdays (ISO) and end date. The server words the repeats on Sem's confirmation card and the
 * MCP form with the same parts (`agent/shown.py`); `repeat-wording.cases.json` holds both to it.
 */
export type RepeatWording = Omit<ShownRepeat, 'k'>

export function repeatWording(repeat: Repeat): RepeatWording {
  const preset = presetOf(repeat)
  const none = { count: null, on: null, weekdays: [], until: repeat.until }
  if (preset) return { ...none, key: `tasks_repeat_${preset}` }
  const wording: RepeatWording =
    repeat.interval === 1
      ? { ...none, key: `tasks_repeat_${repeat.frequency}` }
      : { ...none, key: EVERY[repeat.frequency], count: repeat.interval }
  if (repeat.weekdays.length === 0) return wording
  const weekly = repeat.frequency === 'weekly' && repeat.interval === 1
  return {
    ...wording,
    on: weekly ? 'tasks_repeat_weekly_on' : 'tasks_repeat_on',
    weekdays: WEEKDAYS.filter((d) => repeat.weekdays.includes(d)).map(isoOf),
  }
}

const UNITS: Record<string, (params: { count: number }) => string> = {
  tasks_repeat_daily: m.tasks_repeat_daily,
  tasks_repeat_weekdays: m.tasks_repeat_weekdays,
  tasks_repeat_weekly: m.tasks_repeat_weekly,
  tasks_repeat_biweekly: m.tasks_repeat_biweekly,
  tasks_repeat_monthly: m.tasks_repeat_monthly,
  tasks_repeat_yearly: m.tasks_repeat_yearly,
  tasks_repeat_every_days: m.tasks_repeat_every_days,
  tasks_repeat_every_weeks: m.tasks_repeat_every_weeks,
  tasks_repeat_every_months: m.tasks_repeat_every_months,
  tasks_repeat_every_years: m.tasks_repeat_every_years,
}
const ON: Record<string, (params: { repeat: string; weekdays: string }) => string> = {
  tasks_repeat_weekly_on: m.tasks_repeat_weekly_on,
  tasks_repeat_on: m.tasks_repeat_on,
}

/** A repeat's wording in words: "Every 2 weeks on Mon, Wed, until Dec 31, 2026". */
export function repeatWords(wording: RepeatWording): string {
  let text = UNITS[wording.key]?.({ count: wording.count ?? 1 }) ?? wording.key
  if (wording.on) {
    const weekdays = intl(Intl.ListFormat, { type: 'conjunction', style: 'narrow' }).format(
      wording.weekdays.map((day) => weekdayName(day, 'short')),
    )
    text = ON[wording.on]?.({ repeat: text, weekdays }) ?? text
  }
  return wording.until
    ? m.tasks_repeat_until({ repeat: text, date: formatDate(dayDate(wording.until)) })
    : text
}

/**
 * "Weekly", "Every 2 weeks on Mon, Wed" ("每 2 周的周一、周三"), "Weekdays". The end date is left
 * to `repeatText`.
 */
export function repeatLabel(repeat: Repeat): string {
  return repeatWords({ ...repeatWording(repeat), until: null })
}

/** The whole repeat in words, with its end date: for tooltips and screen readers. */
export function repeatText(repeat: Repeat): string {
  return repeatWords(repeatWording(repeat))
}

/** The first due date of a repeat typed into a new task's title: today, or the next of its
 * weekdays from today. */
export function firstDue(repeat: Repeat, today: string): string {
  if (repeat.weekdays.length === 0) return today
  for (let ahead = 0; ahead < 7; ahead++) {
    const day = plusDays(today, ahead)
    if (repeat.weekdays.includes(weekdayOfDate(day))) return day
  }
  return today
}
