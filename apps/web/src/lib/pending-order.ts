import { useRef, useState } from 'react'

/**
 * The order a sortable list shows right after a drop, until its save settles. The saved order
 * reaches `items` a moment after the drop; without this the dropped row snaps back and then
 * jumps. Only the latest drop clears it, so a second drag made while the first is still saving
 * does not flash back to the server's order. Items that appear or disappear meanwhile (a plugin
 * just installed) are not held: new ones stay where `items` puts them.
 */
export function usePendingOrder<T>(items: readonly T[], getId: (item: T) => string) {
  const [pending, setPending] = useState<string[] | null>(null)
  const latest = useRef(0)

  let shown: readonly T[] = items
  if (pending) {
    const rank = new Map(pending.map((id, index) => [id, index]))
    const ordered = items
      .filter((item) => rank.has(getId(item)))
      .toSorted((a, b) => rank.get(getId(a))! - rank.get(getId(b))!)
    const queue = [...ordered]
    shown = items.map((item) => (rank.has(getId(item)) ? queue.shift()! : item))
  }

  /** Shows `ids` at once and clears them when `save` settles (a failure is the caller's to report). */
  const reorder = (ids: string[], save: (ids: string[]) => Promise<unknown>) => {
    setPending(ids)
    latest.current += 1
    const request = latest.current
    void save(ids)
      .catch(() => {})
      .finally(() => {
        if (latest.current === request) setPending(null)
      })
  }
  return { shown, reorder }
}
