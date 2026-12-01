import { useSyncExternalStore } from 'react'

/**
 * Tasks just added from text pasted into the list (M05 §5.1), marked for a moment where they
 * appear so the eye finds them, in place of a line saying what was added.
 */
let marked: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const MARK_MS = 1600

function set(next: ReadonlySet<string>) {
  marked = next
  for (const listener of listeners) listener()
}

export function markJustAdded(ids: readonly string[]) {
  if (ids.length === 0) return
  set(new Set([...marked, ...ids]))
  setTimeout(() => set(new Set([...marked].filter((id) => !ids.includes(id)))), MARK_MS)
}

export function useJustAdded(taskId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => marked.has(taskId),
  )
}
