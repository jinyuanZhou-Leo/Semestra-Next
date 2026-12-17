import { usePreferences } from '@/app/preferences'
import { useTodayIn } from '@/modules/schedule/time'
import { useProgramTimezone, useTerms } from '../queries'
import { holidayOn, type HolidayId } from './holidays'

export type Holiday = { id: HolidayId; date: string }

/**
 * The holiday (or first or last day of a term) it is today in the Program's time zone, unless the
 * user turned holiday touches off in Settings → Appearance (M02 §5.8).
 */
export function useHoliday(programId: string): Holiday | null {
  const on = usePreferences().data?.holiday_touches ?? false
  // Nothing more is read while they are turned off.
  const timeZone = useProgramTimezone(on && programId ? programId : undefined)
  const terms = useTerms(on ? programId : '').data?.items
  const date = useTodayIn(timeZone)
  if (!on || !date || !terms) return null
  const id = holidayOn(date, terms)
  return id ? { id, date } : null
}
