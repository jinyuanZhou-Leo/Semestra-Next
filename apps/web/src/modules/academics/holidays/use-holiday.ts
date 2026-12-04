import { useSyncExternalStore } from 'react'
import { usePreferences } from '@/app/preferences'
import { useProgram, useTerms } from '../queries'
import { holidayOn, type HolidayId } from './holidays'

export type Holiday = { id: HolidayId; date: string }

// A minute is close enough for noticing that the day changed while the app stays open.
function subscribe(onChange: () => void) {
  const timer = setInterval(onChange, 60_000)
  return () => clearInterval(timer)
}

function dayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
}

/**
 * The holiday (or first or last day of a term) it is today in the Program's time zone, unless the
 * user turned holiday touches off in Settings → Appearance (M02 §5.8).
 */
export function useHoliday(programId: string): Holiday | null {
  const on = usePreferences().data?.holiday_touches ?? false
  // Nothing more is read while they are turned off.
  const timeZone = useProgram(on && programId ? programId : undefined).data?.timezone
  const terms = useTerms(on ? programId : '').data?.items
  const date = useSyncExternalStore(subscribe, () => (timeZone ? dayIn(timeZone) : ''))
  if (!on || !date || !terms) return null
  const id = holidayOn(date, terms)
  return id ? { id, date } : null
}
