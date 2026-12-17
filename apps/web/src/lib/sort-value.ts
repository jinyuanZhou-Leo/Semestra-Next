import { constructSortFn } from '@tanstack/react-table'
import { compareNatural } from './compare'

/** What a sortable column sorts by: a number or a text. A row without one has `undefined`. */
export type SortValue = string | number

/**
 * The sort of every column of a sortable table: it sorts by its accessor's value, and the rows
 * whose accessor gives `undefined` (no due date, no grade yet) stay last in both directions, so
 * the comparison (`compareNatural`) only ever sees values. Pass it as `useTable`'s
 * `defaultColumn`, so a column that says nothing about its sort follows the shared rule
 * (`sort-value.test.ts` checks that every table with sorting does).
 */
export const sortableByValue = {
  sortFn: constructSortFn({ sort: compareNatural }),
  sortUndefined: 'last',
} as const

/**
 * Date columns pick the first-click direction by what the date means, not by the data (Table v9
 * guesses from the first value: ISO strings go ascending, timestamps descending):
 * - a time something happened (modified, updated): the most recent first (`sortableByDate`);
 * - a deadline: the earliest first, the one coming up (`sortableByDeadline`).
 * The second click reverses it, the third clears it.
 */
export const sortableByDate = { ...sortableByValue, sortDescFirst: true } as const
export const sortableByDeadline = { ...sortableByValue, sortDescFirst: false } as const
