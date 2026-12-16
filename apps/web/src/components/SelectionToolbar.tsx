import type { ReactNode } from 'react'
import { useSelector } from '@tanstack/react-store'
import { useHotkey } from '@/app/hotkeys'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Kbd } from '@/ui/kbd'
import { useSelection } from './row-selection'

/** Layers that take Esc for themselves: dialogs, menus, popovers, list boxes. */
const POPUP =
  '[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[data-slot=popover-content]'

/**
 * Esc belongs to whatever is open on top of the table: a dialog, a menu, a popover (closing it
 * must not also drop the selection). It is the selection's only when nothing else took it.
 */
function escTakenElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true
  const target = event.target
  if (target instanceof Element && target.closest(POPUP)) return true
  return document.querySelector(`:is(${POPUP})[data-open]`) !== null
}

const LAYER =
  'col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-2 transition-[opacity,translate] duration-150 ease-out motion-reduce:transition-none'

/**
 * The part of a table's toolbar that its batch actions replace while rows are checked (M00
 * §4.8): the filters and search (`children`) give way to the count, then the actions (one button
 * each, the destructive one last) and "Clear selection" after them. Both sit in one grid cell, so the row
 * keeps its height and the table never moves; they cross-fade, and the hidden one is `inert`.
 * Where the table is narrow either may wrap; the cell is then as tall as the taller one in both
 * states, and the filters stay at its bottom, by the table.
 * Esc clears the selection unless a dialog, menu or popover is open (Esc closes that instead).
 *
 * It reads the selection of the list around (`RowSelectionContext`) itself, the count only: the
 * list does not render again when a row is checked, and the actions read the checked rows when
 * they run (or subscribe a small component of their own, `useSelectedIds`).
 */
export function SelectionToolbar({
  countLabel,
  label,
  actions,
  children,
  className,
}: {
  /** "3 selected", in the table's words ("3 courses"). */
  countLabel: (count: number) => string
  /** What the actions act on, for screen readers ("Actions on the selected courses"). */
  label: string
  actions: ReactNode
  /** What the toolbar shows when nothing is checked: filters, search. */
  children: ReactNode
  className?: string
}) {
  const selection = useSelection()
  const count = useSelector(selection.ids, (ids) => ids.length)
  const selecting = count > 0
  const onClear = selection.clear
  useHotkey('escape', onClear, { enabled: selecting, ignoreEventWhen: escTakenElsewhere })
  return (
    <div className={cn('grid min-w-0', className)}>
      <div
        inert={selecting}
        className={cn(
          LAYER,
          'self-end',
          selecting && 'pointer-events-none -translate-y-1 opacity-0',
        )}
      >
        {children}
      </div>
      <div
        role="toolbar"
        aria-label={label}
        inert={!selecting}
        className={cn(
          LAYER,
          'text-sm',
          !selecting && 'pointer-events-none translate-y-1 opacity-0',
        )}
      >
        <span className="mr-2 font-medium whitespace-nowrap tabular-nums">{countLabel(count)}</span>
        {actions}
        <Button variant="secondary" size="sm" aria-keyshortcuts="Escape" onClick={onClear}>
          {m.common_clear_selection()}
          <Kbd aria-hidden>Esc</Kbd>
        </Button>
      </div>
    </div>
  )
}
