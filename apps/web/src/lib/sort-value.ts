import { constructSortFn } from '@tanstack/react-table'
import { compareNatural } from './compare'

/** What a sortable column sorts by: a number or a text. A row without one has `undefined`. */
export type SortValue = string | number

/**
 * The options of a sortable Table v9 column: it sorts by its accessor's value, and the rows whose
 * accessor gives `undefined` (no due date, no grade yet) stay last in both directions, so the
 * comparison (`compareNatural`) only ever sees values.
 */
export const sortableByValue = {
  sortFn: constructSortFn({ sort: compareNatural }),
  sortUndefined: 'last',
} as const
