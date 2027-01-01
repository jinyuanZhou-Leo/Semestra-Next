import { type RefObject, type SyntheticEvent, useEffect, useEffectEvent } from 'react'
import { isComposing } from '@/lib/composing'

/**
 * The row each press and focus passed through in React's tree. A layer a row opens (a menu, the
 * calendar, the custom repeat dialog and its backdrop) is portaled out of the row in the page, but
 * its events still pass through the row in React's tree, so ownership, not the kind of layer,
 * decides what is "inside" a row: a layer opened elsewhere (the command palette) is outside.
 */
const passedRow = new WeakMap<Event, Element>()

function markRow(event: SyntheticEvent<HTMLElement>) {
  passedRow.set(event.nativeEvent, event.currentTarget)
}

/** Spread on the row element that `useEditorExit` watches. */
export const editorRowProps = { onPointerDownCapture: markRow, onFocusCapture: markRow }

/** Closes each row open for editing. */
const openRows = new Set<() => void>()

/**
 * Leaves what is being edited, which saves it, as a click elsewhere on the page does: for a command
 * from outside the page (the desktop app's menus and notifications), which neither clicks nor moves the focus in it.
 */
export function leaveEditing() {
  for (const leave of [...openRows]) leave()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
}

/**
 * How a row open for editing closes (M05 §5.1): a click outside it (not in a layer it opened) or
 * moving focus away calls `onLeave`; Esc anywhere in the row calls `onEscape`. A popup takes its
 * own Esc first, and a time field uses Esc to undo just the time. The row element carries
 * `editorRowProps`.
 */
export function useEditorExit(
  rowRef: RefObject<HTMLElement | null>,
  { onLeave, onEscape }: { onLeave: () => void; onEscape: () => void },
) {
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || isComposing(event) || event.defaultPrevented) return
    if (event.target instanceof HTMLInputElement && event.target.type === 'time') return
    event.preventDefault()
    onEscape()
  })
  const leave = useEffectEvent(() => onLeave())
  useEffect(() => {
    const row = rowRef.current
    if (!row) return
    // Closing on the click, not the press: closing on the press would shift the rows below
    // under the pointer, and the click meant for another row's title would miss it. The press
    // has been through React's tree by the time of the click, so it tells where the click began.
    // The press a click comes from; dropped when it is cancelled (a touch that scrolled) or a key
    // goes down, so a later click from the keyboard is not taken for it.
    let press: PointerEvent | null = null
    // Held down: focus it moves is left to its click.
    let pressing = false
    let popupWasOpen = false
    const onPointerDown = (event: PointerEvent) => {
      press = event
      pressing = true
      popupWasOpen = row.querySelector('[aria-expanded="true"]') !== null
    }
    const onPointerUp = () => {
      pressing = false
    }
    const onPointerCancel = () => {
      press = null
      pressing = false
    }
    const onKeyDown = () => {
      press = null
    }
    const onClick = (event: MouseEvent) => {
      const began = press
      press = null
      // A click from the keyboard moved no pointer: focus already told whether it left.
      if (began === null) return
      const inside =
        passedRow.get(began) === row || (event.target instanceof Node && row.contains(event.target))
      // The first click outside an open menu or calendar only closes that popup.
      if (!inside && !popupWasOpen) leave()
      popupWasOpen = false
    }
    // Focus moved by the keyboard (or a layer opened elsewhere). Listened to after React's tree
    // has seen the focus, so its owner is known.
    const onFocusIn = (event: FocusEvent) => {
      if (!pressing && passedRow.get(event) !== row) leave()
    }
    const listeners = [
      ['pointerdown', onPointerDown, true],
      ['pointerup', onPointerUp, true],
      ['pointercancel', onPointerCancel, true],
      ['keydown', onKeyDown, true],
      ['click', onClick, true],
      ['focusin', onFocusIn, false],
    ] as const
    for (const [type, listener, capture] of listeners) {
      document.addEventListener(type, listener as EventListener, capture)
    }
    row.addEventListener('keydown', escape)
    openRows.add(leave)
    return () => {
      row.removeEventListener('keydown', escape)
      openRows.delete(leave)
      for (const [type, listener, capture] of listeners) {
        document.removeEventListener(type, listener as EventListener, capture)
      }
    }
  }, [rowRef])
}

/** Focuses a field with the caret at `caret` (the end when unset). */
export function focusAt(el: HTMLInputElement | HTMLTextAreaElement | null, caret?: number) {
  if (!el) return
  el.focus()
  const at = Math.min(caret ?? el.value.length, el.value.length)
  el.setSelectionRange(at, at)
}
