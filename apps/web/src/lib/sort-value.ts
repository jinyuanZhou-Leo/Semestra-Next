import { constructSortFn } from '@tanstack/react-table'
import { compareNatural } from './compare'

/** What a sortable column sorts by: a number or a text. A row without one has `undefined`. */
export type SortValue = string | number

/**
 * The sort of every column of a sortable table: it sorts by its accessor's value, and the rows
 * whose accessor gives `undefined` (no due date, no grade yet) stay last in both directions, so
 * the comparison (`compareNatural`) only ever sees values. It is the `defaultColumn` of
 * `useSortableTable` (`sortable-table.ts`), so every table with sorting has it and a column that
 * says nothing about its sort follows the shared rule.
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
 * The second click reverses it, the third clears it. They only set the direction; the rest of the
 * sort is the default column's.
 */
export const sortableByDate = { sortDescFirst: true } as const
export const sortableByDeadline = { sortDescFirst: false } as const
