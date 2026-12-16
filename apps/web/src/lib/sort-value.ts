import { constructSortFn } from '@tanstack/react-table'

/** What a sortable column sorts by: a number or a text. A row without one has `undefined`. */
export type SortValue = string | number

/** Ascending order: numbers by size, text in natural order ("A2" before "A10"), case ignored. */
export function compareSortValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

/**
 * The options of a sortable Table v9 column: it sorts by its accessor's value, and the rows whose
 * accessor gives `undefined` (no due date, no grade yet) stay last in both directions, so the
 * comparison only ever sees values.
 */
export const sortableByValue = {
  sortFn: constructSortFn({ sort: compareSortValues }),
  sortUndefined: 'last',
} as const
