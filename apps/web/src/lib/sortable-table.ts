import {
  type CellContext,
  type RowData,
  type TableOptions,
  type TableState,
  createSortedRowModel,
  createTableHook,
  rowSortingFeature,
  tableFeatures,
} from '@tanstack/react-table'
import { sortableByValue } from './sort-value'

/**
 * The features of every table that can be sorted by its column headers. Only this file imports
 * the sorting feature (`.oxlintrc.json`): a sortable table is built with what it exports.
 */
export const sortableFeatures = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
})

const hook = createTableHook({
  features: sortableFeatures,
  defaultColumn: sortableByValue,
})

/** The column helper of a sortable table (`sortableColumnHelper<Row>()`), bound to its features. */
export const sortableColumnHelper = hook.createAppColumnHelper

/**
 * `useTable` for a table with sorting: the features and the shared column sort rule
 * (`sortableByValue`) come with it, so a table can't forget the rule. A column that wants
 * something else says so in its own definition (`sortableByDate`, `sortableByDeadline`). The
 * options take no `defaultColumn`: a table's own would replace the rule, not add to it.
 */
export const useSortableTable = hook.useAppTable as <
  TData extends RowData,
  TSelected = TableState<typeof sortableFeatures>,
>(
  options: Omit<TableOptions<typeof sortableFeatures, TData>, 'features' | 'defaultColumn'>,
  selector?: (state: TableState<typeof sortableFeatures>) => TSelected,
) => ReturnType<typeof hook.useAppTable<TData, TSelected>>

/**
 * What a cell component of a sortable table gets (`sortableColumnHelper`). Any value type: one
 * component may serve columns whose accessors give different values.
 */
// oxlint-disable-next-line typescript/no-explicit-any -- the column's value type varies by column
export type SortableCellProps<TData extends RowData> = CellContext<
  typeof sortableFeatures,
  TData,
  any
>
