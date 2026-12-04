import type { PageProps } from '@/app/extensions'
import { m } from '@/paraglide/messages'
import { SAMPLE_TEXT, sampleConcept, sampleHoliday } from '@/app/holidays/sample-state'
import { SampleSubtitle } from '@/app/holidays/Sample'
import { longDayLabel, weekLabel } from '../labels'
import { useToday } from '../queries'

/** The date and the term week, under the title of the Today page. */
export function TodaySubtitle({ scope }: PageProps) {
  const today = useToday(scope.programId).data
  const week = today?.week
  if (!today) return null
  const egg = sampleHoliday()
  if (egg && sampleConcept().includes('b'))
    return (
      <>
        <SampleSubtitle /> · {SAMPLE_TEXT[egg].date}
        {week ? ` · ${week.term_name} · ${weekLabel(week.number, week.break_name)}` : ''}
      </>
    )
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
