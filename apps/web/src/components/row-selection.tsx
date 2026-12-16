import {
  type Atom,
  type ReadonlyAtom,
  createAtom,
  shallow,
  useSelector,
} from '@tanstack/react-store'
import { createContext, use, useLayoutEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/ui/checkbox'

/**
 * The rows of a list checked for a batch action (M00 §4.8). Only rows on screen count: a row
 * that a filter or a collapsed group hides stays out of the batch, and comes back checked when it
 * shows again.
 *
 * It is a store (TanStack Store atoms, what TanStack Table keeps its own state in), not React
 * state, so checking a row does not render the list that owns it again: each checkbox, each row's
 * highlight (`useRowSelected`) and the toolbar's count (`useSelectedCount`) read only their own
 * part of it. The owner reads the checked rows when a batch action runs (`selection.selected()`),
 * or gives the actions that show something about them a small component of their own
 * (`useSelectedIds`). The atoms stay inside this file: read the selection through these hooks.
 */
export type RowSelection = {
  /** The checked rows on screen, in the order they are shown, as they are now (for a click). */
  selected: () => readonly string[]
  /** Checks them all, or unchecks them all when they already are. */
  toggle: (ids: readonly string[]) => void
  clear: () => void
}

type Atoms = {
  /** Every checked row, on screen or not. */
  checked: ReadonlyAtom<ReadonlySet<string>>
  /** The ids of every row on screen, in order: the header checkbox's rows. */
  shown: ReadonlyAtom<readonly string[]>
  /** The checked rows on screen, in the order they are shown. */
  ids: ReadonlyAtom<readonly string[]>
}

/** The atoms behind each selection, for the hooks below; the type callers see has none. */
const atomsOf = new WeakMap<RowSelection, Atoms>()

function createRowSelection(initial: readonly string[], initialList: unknown) {
  const checked: Atom<ReadonlySet<string>> = createAtom<ReadonlySet<string>>(new Set<string>())
  const shown = createAtom<readonly string[]>(initial, { compare: shallow })
  const ids = createAtom(() => shown.get().filter((id) => checked.get().has(id)), {
    compare: shallow,
  })
  const selection: RowSelection = {
    selected: () => ids.get(),
    toggle: (rows) =>
      checked.set((prev) => {
        const next = new Set(prev)
        const all = rows.every((id) => prev.has(id))
        for (const id of rows) {
          if (all) next.delete(id)
          else next.add(id)
        }
        return next
      }),
    clear: () => checked.set((prev) => (prev.size === 0 ? prev : new Set<string>())),
  }
  atomsOf.set(selection, { checked, shown, ids })
  let list = initialList
  const show = (rows: readonly string[], of: unknown) => {
    if (of !== list) {
      list = of
      selection.clear()
    }
    shown.set(rows)
  }
  return { selection, show }
}

/**
 * The selection of a list whose rows on screen are `shown`. The store stays the same object for
 * the life of the component; put it in `RowSelectionContext` for the checkboxes and rows. When
 * `list` (what the rows are of, e.g. the folder shown) changes, nothing is checked any more.
 */
export function useRowSelection(shown: readonly string[], list: unknown = null): RowSelection {
  const [store] = useState(() => createRowSelection(shown, list))
  // Before paint, so the header checkbox and the count never show the rows of the previous
  // filter. The atom ignores a list equal to the last one.
  useLayoutEffect(() => store.show(shown, list), [store, shown, list])
  return store.selection
}

/** The selection of the list around: checkboxes, rows and toolbars read it from here. */
export const RowSelectionContext = createContext<RowSelection | null>(null)

export function useSelection(): RowSelection {
  const selection = use(RowSelectionContext)
  if (!selection) throw new Error('Render inside RowSelectionContext')
  return selection
}

function useAtoms(): Atoms & { selection: RowSelection } {
  const selection = useSelection()
  return { ...atomsOf.get(selection)!, selection }
}

/** Whether one row is checked, for its highlight: only that row renders again when it changes. */
export function useRowSelected(id: string): boolean {
  const { checked } = useAtoms()
  return useSelector(checked, (set) => set.has(id))
}

/** The checked rows on screen, for actions that show something about them. */
export function useSelectedIds(): readonly string[] {
  const { ids } = useAtoms()
  return useSelector(ids, undefined, { compare: shallow })
}

/** How many rows on screen are checked: what renders again is only what shows the number. */
export function useSelectedCount(): number {
  const { ids } = useAtoms()
  return useSelector(ids, (list) => list.length)
}

/**
 * Whether any row on screen is checked (a grid shows every checkbox then, not only on hover):
 * `useSelectedCount() > 0`, but what reads it renders again only when that flips.
 */
export function useAnySelected(): boolean {
  const { ids } = useAtoms()
  return useSelector(ids, (list) => list.length > 0)
}

function stateOf(checked: ReadonlySet<string>, ids: readonly string[]): boolean | 'some' {
  const count = ids.filter((id) => checked.has(id)).length
  return count === 0 ? false : count === ids.length ? true : 'some'
}

/** A checkbox for a set of rows: one row, a group's rows, or every row shown. */
export function SelectCheckbox({
  ids,
  label,
  id,
  disabled = false,
  className,
}: {
  ids: readonly string[]
  /** Its name for screen readers; leave it out when a visible label names it (`id`). */
  label?: string
  id?: string
  /** It cannot be checked (a row already imported); it is also disabled when `ids` is empty. */
  disabled?: boolean
  className?: string
}) {
  const { checked, selection } = useAtoms()
  const state = useSelector(checked, (set) => stateOf(set, ids))
  return (
    <Checkbox
      id={id}
      aria-label={label}
      className={cn('align-middle', className)}
      checked={state === true}
      indeterminate={state === 'some'}
      disabled={disabled || ids.length === 0}
      onCheckedChange={() => selection.toggle(ids)}
    />
  )
}

/** The header's checkbox: every row on screen. */
export function SelectAllCheckbox({ label }: { label: string }) {
  const { shown } = useAtoms()
  const rows = useSelector(shown)
  return <SelectCheckbox ids={rows} label={label} />
}
