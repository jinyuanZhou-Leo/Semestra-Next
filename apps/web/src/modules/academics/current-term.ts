import type { Term } from '@semestra/api-client'
import { useUiPref } from '@/app/ui-pref'
import { todayDay } from '@/lib/day'
import { useTodayIn } from '@/modules/schedule/time'
import { useProgramTimezone, useTerms } from './queries'

/** UI state `academics.current_term.<programId>`: a term id the user chose, null for "by date". */
export const CURRENT_TERM_KEY = 'academics.current_term'

/**
 * The term today's date points at: the one the server marks `is_current`, else (between terms)
 * the next one that starts, else the one that ended last.
 */
export function termByDate(terms: readonly Term[] | undefined, today: string): Term | undefined {
  const current = terms?.find((t) => t.is_current)
  if (current || !terms) return current
  const byStart = terms.toSorted((a, b) => a.start_date.localeCompare(b.start_date))
  return byStart.find((t) => t.start_date >= today) ?? byStart.at(-1)
}

export type TermPhase = 'upcoming' | 'ongoing' | 'ended'

/**
 * Where a term stands on `today` (the Program's day, as for `termByDate`): running is what the
 * server marks `is_current`, so the two never disagree; otherwise by its dates.
 */
export function termPhase(term: Term, today: string): TermPhase {
  if (term.is_current) return 'ongoing'
  if (term.start_date > today) return 'upcoming'
  return term.end_date < today ? 'ended' : 'ongoing'
}

/** The terms by phase, upcoming first, keeping their order inside a phase; empty phases left out. */
export function termsByPhase(
  terms: readonly Term[],
  today: string,
): { phase: TermPhase; terms: Term[] }[] {
  return (['upcoming', 'ongoing', 'ended'] as const)
    .map((phase) => ({ phase, terms: terms.filter((t) => termPhase(t, today) === phase) }))
    .filter((group) => group.terms.length > 0)
}

/** The term in effect: the one the user chose, else the one the date points at. */
export function termInEffect(
  terms: readonly Term[] | undefined,
  chosenId: string | null | undefined,
  today: string,
): Term | undefined {
  return terms?.find((t) => t.id === chosenId) ?? termByDate(terms, today)
}

/**
 * The current term of a Program. It only decides what the sidebar shows and which term the
 * "Terms & courses" page selects first; the Today page and the week numbers keep following the
 * real date. The choice is a UI preference, not Program data.
 *
 * - `term`: the term in effect, undefined while terms load or when the Program has none.
 * - `autoTerm`: the term the date alone would give.
 * - `isManual`: whether a chosen term is in effect (false after it was deleted).
 * - `today`: the Program's date the above is worked out for (`YYYY-MM-DD`).
 * - `setCurrentTerm(id)`: choose a term; `setCurrentTerm(null)` goes back to "by date".
 */
export function useCurrentTerm(programId: string) {
  const termsQuery = useTerms(programId)
  const terms = termsQuery.data?.items
  // Today where the Program is, as the server's `is_current` is worked out (until it is known,
  // the browser's day).
  const timezone = useProgramTimezone(programId || undefined)
  const today = useTodayIn(timezone) || todayDay()
  const [chosenId, setChosenId] = useUiPref<string | null>(CURRENT_TERM_KEY, null, {
    scope: programId,
  })
  const autoTerm = termByDate(terms, today)
  const chosen = terms?.find((t) => t.id === chosenId)
  return {
    term: termInEffect(terms, chosenId, today),
    autoTerm,
    isManual: chosen !== undefined,
    isLoading: termsQuery.isPending,
    today,
    setCurrentTerm: setChosenId,
  }
}
