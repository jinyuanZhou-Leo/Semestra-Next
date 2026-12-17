import {
  createSortedRowModel,
  createTableHook,
  rowSortingFeature,
  tableFeatures,
} from '@tanstack/react-table'
import { sortableByValue } from './sort-value'

/** The features of every table that can be sorted by its column headers. */
export const sortableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
})

/**
 * `useTable` for a table with sorting: the features and the shared column sort rule
 * (`sortableByValue`) come with it, so a table can't forget the rule. A column that wants
 * something else says so in its own definition (`sortableByDate`, `sortableByDeadline`).
 */
export const { useAppTable: useSortableTable } = createTableHook({
  features: sortableFeatures,
  defaultColumn: sortableByValue,
})
