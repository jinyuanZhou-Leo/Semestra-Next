import { useEffect, type FocusEvent, type RefObject } from 'react'

/** Marks the file area of a preview, which takes the focus when the preview opens. */
export const PREVIEW_BODY = 'data-preview-body'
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
