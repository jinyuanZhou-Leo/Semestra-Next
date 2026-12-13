import type { Schedule } from '@semestra/api-client'
import { formatDate, formatTime, weekdayName } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { toWall, wallDate } from '@/modules/schedule/time'

export type Weekday = NonNullable<Schedule['weekdays']>[number]

/** The API's weekday codes in ISO order (1 = Monday … 7 = Sunday). */
export const WEEKDAYS: readonly Weekday[] = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su']
export const isoOf = (day: Weekday) => WEEKDAYS.indexOf(day) + 1
export const codeOf = (iso: number) => WEEKDAYS[iso - 1] as Weekday

const WORKDAYS = 'mo,tu,we,th,fr'

/** "Every weekday at 08:00", "每月 1 日 09:00": what a schedule says, in the Program's time. */
export function scheduleText(schedule: Schedule): string {
  const time = formatTime(schedule.time)
  switch (schedule.kind) {
    case 'once':
      return m.routines_schedule_once({ date: formatDate(schedule.date ?? ''), time })
    case 'daily':
      return m.routines_schedule_daily({ time })
    case 'weekly': {
      const days = schedule.weekdays ?? []
      if (days.join(',') === WORKDAYS) return m.routines_schedule_workdays({ time })
      const names = days
        .map((d) => weekdayName(isoOf(d), 'short'))
        .join(m.routines_list_separator())
      return m.routines_schedule_weekly({ days: names, time })
    }
    case 'monthly':
      return m.routines_schedule_monthly({ day: schedule.day ?? 1, time })
  }
}

/**
 * An instant as the Program's wall-clock day and time, with the day of the week a weekly routine
 * is told by ("Tue, Dec 1 08:00", "12月1日周二 08:00").
 */
export function wallTime(iso: string, timezone: string | undefined): string {
  const local = timezone ? toWall(iso, timezone) : iso
  return `${formatDate(local, { short: true, weekday: true })} ${formatTime(local)}`
}

/** An instant as the Program's day ("Dec 1"). */
export function wallDay(iso: string, timezone: string | undefined): string {
  return formatDate(timezone ? wallDate(iso, timezone) : iso, { short: true })
}
