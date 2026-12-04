import type { Today } from '@semestra/api-client'
import type { PageProps } from '@/app/extensions'
import { HolidayGreeting } from '@/modules/academics/holidays/HolidayGreeting'
import { useHoliday } from '@/modules/academics/holidays/use-holiday'
import { m } from '@/paraglide/messages'
import { longDayLabel, weekLabel } from '../labels'
import { useToday } from '../queries'

/**
 * The date and the term week, under the title of the Today page; on a holiday the greeting comes
 * first (M02 §5.8).
 */
export function TodaySubtitle({ scope }: PageProps) {
  const today = useToday(scope.programId).data
  const holiday = useHoliday(scope.programId)
  if (!today) return null
  const line = dayLine(today)
  if (!holiday) return line
  return (
    <>
      <HolidayGreeting holiday={holiday} /> · {line}
    </>
  )
}

function dayLine(today: Today): string {
  const week = today.week
  if (!week) return `${longDayLabel(today.day)} · ${m.schedule_no_term_today()}`
  return [
    longDayLabel(today.day),
    week.term_name,
    weekLabel(week.number, week.break_name),
    week.number != null ? week.break_name : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
