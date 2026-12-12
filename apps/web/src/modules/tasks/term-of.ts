import type { Course, Term } from '@semestra/api-client'

type Span = Pick<Term, 'id' | 'start_date' | 'end_date'>

/**
 * The terms a task belongs to (M05 §3), derived like the backend's `TermPlan.of`
 * (`tasks/rules.py`) so the page and the server agree on where a task shows:
 *
 * - With a course: the course's term; for a course in several terms (full-year) the latest that
 *   started on or before the due date, or the first when due earlier; an undated task belongs to
 *   all of them. A course in no term gives none.
 * - Without a course: the terms whose dates contain the due date. Undated, or due outside every
 *   term, none.
 *
 * A task that belongs to no term shows in every term's view. Dates are `YYYY-MM-DD`, compared as
 * strings (the Program's own calendar dates, no time zone involved).
 */
export function termsOfTask(
  task: { course_id: string | null; due_date: string | null },
  terms: readonly Span[],
  courses: readonly Pick<Course, 'id' | 'term_ids'>[],
): string[] {
  const byStart = (a: Span, b: Span) => a.start_date.localeCompare(b.start_date)
  const due = task.due_date
  if (task.course_id !== null) {
    const ids = courses.find((c) => c.id === task.course_id)?.term_ids ?? []
    const spans = terms.filter((t) => ids.includes(t.id)).toSorted(byStart)
    if (due === null || spans.length === 0) return spans.map((t) => t.id)
    const started = spans.filter((t) => t.start_date <= due)
    return [(started.at(-1) ?? spans[0]!).id]
  }
  if (due === null) return []
  return terms
    .filter((t) => t.start_date <= due && due <= t.end_date)
    .toSorted(byStart)
    .map((t) => t.id)
}

/**
 * The term a just-saved task went to when it is not in the term being viewed (so its row is
 * gone from that page), else null: it belongs to the viewed term, or to none and so shows in
 * every term.
 */
export function movedToTerm(
  task: { course_id: string | null; due_date: string | null },
  viewedTermId: string,
  terms: readonly Term[],
  courses: readonly Pick<Course, 'id' | 'term_ids'>[],
): Term | null {
  const belongs = termsOfTask(task, terms, courses)
  if (belongs.length === 0 || belongs.includes(viewedTermId)) return null
  return terms.find((t) => t.id === belongs[0]) ?? null
}
