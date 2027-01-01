import { useEffect, type FocusEvent, type RefObject } from 'react'
import { isComposing } from '@/lib/composing'

/** Marks the file area of a preview, which takes the focus when the preview opens. */
export const PREVIEW_BODY = 'data-preview-body'
/** Marks a field whose own Esc ends in closing the preview (the find field). */
export const ESC_CLOSES = 'data-esc-closes'

/** Marks the scrolling view of the file inside it. */
export const PREVIEW_SCROLL = 'data-preview-scroll'

/**
 * The file area passes the focus it gets (when the preview opens) on to the view of the file, so
 * the arrow keys, Page Up/Down and the space bar scroll it at once, as in Preview.
 */
export function passFocusToFile(event: FocusEvent<HTMLElement>) {
  if (event.target !== event.currentTarget) return
  event.currentTarget
    .querySelector<HTMLElement>(`[${PREVIEW_SCROLL}]`)
    ?.focus({ preventScroll: true })
}

/**
 * A view of the file (the PDF, the recognized text) that appears after the preview opened takes
 * the focus from the file area; focus anywhere else (a panel's input, the search box) is left
 * alone.
 */
export function usePreviewFocus(scroller: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = scroller.current
    const active = document.activeElement
    if (element && active?.hasAttribute(PREVIEW_BODY) && active.contains(element)) {
      element.focus({ preventScroll: true })
    }
  }, [scroller])
}

/**
 * What Esc does in the preview, decided here once for every field in it (M07 §6.1): Esc closes
 * the preview, except
 * - while an input method is composing (Esc cancels the candidates),
 * - when the focused control already used it (closed its menu, cleared its text),
 * - in a field you type in: the focus goes back to the file instead, and the next Esc closes. The
 *   find field is the exception; its own Esc clears it first and then closes.
 * Returns whether the preview should close.
 */
export function escapeCloses(event: KeyboardEvent, file: HTMLElement | null): boolean {
  if (isComposing(event) || event.defaultPrevented) return false
  const active = document.activeElement
  const typing =
    active instanceof HTMLElement &&
    active.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])') &&
    !active.closest(`[${ESC_CLOSES}]`)
  if (!typing) return true
  file?.focus({ preventScroll: true })
  return false
}
