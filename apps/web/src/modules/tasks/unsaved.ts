import { useSyncExternalStore } from 'react'
import type { ChipValues } from './components/TaskChips'
import type { TokenKind } from './parse'

/** A new task as it was typed: the title with its words still in it, the notes and the chips. */
export type NewTaskDraft = {
  title: string
  notes: string
  values: ChipValues
  /** Words of the title pressed to stay text. */
  kept: readonly string[]
  /** Chips picked by hand, which win over the title. */
  picked: readonly (TokenKind | 'time')[]
}

/** `draft` is null once it was sent again, while its row stays open for the next task. */
export type UnsavedTask = { id: number; draft: NewTaskDraft | null }

// The new tasks that could not be saved after their row had closed (or had something newer in
// it), by where they were typed: a card, or a list of a Tasks page. Outside the components, so
// they wait for a page that was left meanwhile. The keys name a Program's things, so another
// account never comes across them.
const unsaved = new Map<string, readonly UnsavedTask[]>()
const listeners = new Set<() => void>()
let counter = 0

function set(key: string, tasks: readonly UnsavedTask[]) {
  if (tasks.length > 0) unsaved.set(key, tasks)
  else unsaved.delete(key)
  for (const listener of listeners) listener()
}

export const unsavedTasks = {
  add(key: string, draft: NewTaskDraft) {
    set(key, [...(unsaved.get(key) ?? []), { id: ++counter, draft }])
  },
  /** Sent again from its row, which stays open. */
  sent(key: string, id: number) {
    const tasks = unsaved.get(key)
    if (tasks) {
      set(
        key,
        tasks.map((task) => (task.id === id ? { id, draft: null } : task)),
      )
    }
  },
  /** Its row went away with its page after it was sent again. */
  forgetSent(key: string, id: number) {
    if (unsaved.get(key)?.some((task) => task.id === id && !task.draft)) this.remove(key, id)
  },
  /** Its row closed: saved, sent again or given up. */
  remove(key: string, id: number) {
    const tasks = unsaved.get(key)
    if (tasks?.some((task) => task.id === id)) {
      set(
        key,
        tasks.filter((task) => task.id !== id),
      )
    }
  },
}

/** The oldest new task typed here that could not be saved: its row is open until it is dealt with. */
export function useUnsavedTask(key: string): UnsavedTask | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => unsaved.get(key)?.[0] ?? null,
  )
}
