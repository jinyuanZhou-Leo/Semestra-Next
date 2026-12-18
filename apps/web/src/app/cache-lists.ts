import type { QueryClient, QueryFilters, QueryKey } from '@tanstack/react-query'

type Row = { id: string; updated_at?: string }
type Rows<T> = { items: T[] }

/**
 * Writes rows the server just answered with (created or saved) into the cached lists `filters`
 * match (M00 §4.7): a row a list has is replaced in place, a new one goes last; a list
 * `belongs` says it does not show is left alone. So a dialog closes with its row already there,
 * and the refetch the write starts only corrects the order and what the server works out.
 * A row that carries `updated_at` does not replace a newer one: of two edits sent together, the
 * first answer can arrive last.
 */
export function putInLists<T extends Row>(
  queryClient: QueryClient,
  filters: QueryFilters,
  rows: readonly T[],
  belongs: (queryKey: QueryKey, row: T) => boolean = () => true,
) {
  for (const [key, list] of queryClient.getQueriesData<Rows<T>>(filters)) {
    if (!list) continue
    let items = list.items
    for (const row of rows) {
      const at = items.findIndex((item) => item.id === row.id)
      if (at >= 0) {
        if (!older(row, items[at]!)) items = items.with(at, row)
      } else if (belongs(key, row)) items = [...items, row]
    }
    if (items !== list.items) queryClient.setQueryData<Rows<T>>(key, { ...list, items })
  }
}

/** Whether `row` was saved before `cached` (only rows that say when they were saved can tell). */
const older = (row: Row, cached: Row) =>
  row.updated_at !== undefined &&
  cached.updated_at !== undefined &&
  Date.parse(row.updated_at) < Date.parse(cached.updated_at)

/** Takes rows just deleted off the cached lists `filters` match. */
export function removeFromLists(
  queryClient: QueryClient,
  filters: QueryFilters,
  ids: readonly string[],
) {
  queryClient.setQueriesData<Rows<Row>>(filters, (list) =>
    list?.items.some((item) => ids.includes(item.id))
      ? { ...list, items: list.items.filter((item) => !ids.includes(item.id)) }
      : undefined,
  )
}

/** The cached reads of one generated operation (`[{ _id }]` matches every call of it). */
export function operation(id: string): QueryFilters {
  return { queryKey: [{ _id: id }] }
}
