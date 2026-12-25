import type { CalendarInfo, Term, TermList } from '@semestra/api-client'

/**
 * What the server derives from today's date in its reads of terms, worked out again for a copy kept
 * from an earlier day (`KeptQueries.byDate`), by the same rules as the server (`academics/rules.py`).
 * The manifest loads this file, so it only does string and calendar arithmetic. Dates are
 * `YYYY-MM-DD`, which sort as text.
 */

const DAY_MS = 24 * 60 * 60 * 1000

function addDays(day: string, days: number): string {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10)
}

/** The term `today` falls in; else the next to start; else the one that ended last. */
function currentTerm(terms: readonly Term[], today: string): Term | undefined {
  const order = (a: Term, b: Term) =>
    a.start_date.localeCompare(b.start_date) ||
    a.end_date.localeCompare(b.end_date) ||
    a.id.localeCompare(b.id)
  const byStart = terms.toSorted(order)
  return (
    byStart.find((t) => t.start_date <= today && today <= t.end_date) ??
    byStart.find((t) => t.start_date > today) ??
    byStart.toSorted((a, b) => a.end_date.localeCompare(b.end_date)).at(-1)
  )
}

/**
 * The term's week on `today`, counted on from the week the copy has. Null (no week shown until the
 * server answers) when that does not tell: the copy has none, or a break lies in between, whose
 * weeks may not count.
 */
function weekOn(term: Term, today: string): Term['this_week'] {
  const week = term.this_week
  if (!week || today < term.start_date || today > term.end_date) return null
  const later = Math.floor((Date.parse(today) - Date.parse(week.start_date)) / DAY_MS / 7)
  if (later === 0) return week
  const start_date = addDays(week.start_date, later * 7)
  const end_date = addDays(start_date, 6)
  const breakBetween = term.breaks.some(
    (b) => b.start_date <= end_date && b.end_date >= week.start_date,
  )
  if (later < 0 || week.number === null || week.break_info || breakBetween) return null
  return { start_date, end_date, number: week.number + later, break_info: null }
}

/** A Program's terms as they are on `today`. */
export function termsOn(list: TermList, today: string): TermList {
  const current = currentTerm(list.items, today)
  return {
    ...list,
    items: list.items.map((term) => ({
      ...term,
      is_current: term.id === current?.id,
      this_week: weekOn(term, today),
    })),
  }
}

/**
 * A term's weeks as they are on `today`. The term's own first and last day are not in the answer,
 * so in a week the term only partly fills, the days outside it count as that week too.
 */
export function weeksOn(info: CalendarInfo, today: string): CalendarInfo {
  const index = info.weeks.findIndex((w) => w.start_date <= today && today <= w.end_date)
  return { ...info, today, today_week: index < 0 ? null : index }
}
