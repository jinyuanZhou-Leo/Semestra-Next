import {
  defaultRangeExtractor,
  elementScroll,
  measureElement,
  observeElementOffset,
  observeElementRect,
  type Range,
  type ReactVirtualizerOptions,
} from '@tanstack/react-virtual'
import { useEffect, useState } from 'react'

/** Helpers for lists virtualized inside the app shell's scrolling column. */

/** The nearest ancestor that scrolls (the app shell's content column), else the page. */
export function scrollParent(node: Element | null): Element | null {
  if (!node) return null
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if (overflowY === 'auto' || overflowY === 'scroll') return el
  }
  return document.scrollingElement ?? document.documentElement
}

/** Where a list starts in the scrolled content (whatever sits above it in the scroller). */
export function listOffset(list: Element | null, scroller: Element | null): number {
  if (!list || !scroller) return 0
  return (
    list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  )
}

/**
 * The `useVirtualizer` options a list needs when the content column scrolls it, not the list
 * itself: offsets are taken from where the list starts, a row with no layout keeps its estimate,
 * and scrolling re-renders in the next frame. Spread them into `useVirtualizer` in the component
 * that renders the rows (a hook around it would let the React Compiler cache reads from the
 * virtualizer, which is one mutable object). `scroller` remembers the column once found;
 * `scrollFrom` gives the element to look for it from, when the list sits in something that
 * scrolls sideways. It is a function, called when the virtualizer first wants the scroller (in
 * the list's layout effect): start from the list's own element there, whose ref is set by then,
 * not from a parent's ref, which React sets only after its children's effects have run.
 */
export function columnScrolling({
  list,
  scroller,
  scrollFrom = () => list.current,
  estimate,
}: {
  list: { current: Element | null }
  scroller: { current: Element | null }
  scrollFrom?: () => Element | null
  estimate: (index: number) => number
}): Pick<
  ReactVirtualizerOptions<Element, Element>,
  | 'estimateSize'
  | 'measureElement'
  | 'useFlushSync'
  | 'getScrollElement'
  | 'observeElementRect'
  | 'observeElementOffset'
  | 'scrollToFn'
> {
  return {
    estimateSize: estimate,
    measureElement: (element, entry, instance) =>
      measureElement(element, entry, instance) ||
      estimate(Number(element.getAttribute('data-index'))),
    useFlushSync: false,
    getScrollElement: () => {
      if (!scroller.current) scroller.current = scrollParent(scrollFrom())
      return scroller.current
    },
    // A scroller with no height yet (or no layout at all, as in tests) counts as the window's.
    observeElementRect: (instance, onChange) =>
      observeElementRect(instance, (rect) =>
        onChange(rect.height > 0 ? rect : { width: rect.width, height: window.innerHeight }),
      ),
    observeElementOffset: (instance, onChange) =>
      observeElementOffset(instance, (offset, isScrolling) =>
        onChange(offset - listOffset(list.current, instance.scrollElement), isScrolling),
      ),
    scrollToFn: (offset, options, instance) =>
      elementScroll(offset + listOffset(list.current, instance.scrollElement), options, instance),
  }
}

/**
 * A `rangeExtractor` that renders the rows near the screen plus the rows at `kept` however far
 * they are scrolled away (the row holding focus, one being edited): a row that unmounts takes
 * the keyboard's focus, an open menu or an editor with it. Leave a spacer before a kept row that
 * is apart from the others (its `start` minus the previous row's `end`), not the rows between.
 */
export function keepingRows(kept: readonly number[]): (range: Range) => number[] {
  return (range) => {
    const indexes = new Set(defaultRangeExtractor(range))
    for (const index of kept) if (index >= 0 && index < range.count) indexes.add(index)
    return [...indexes].sort((a, b) => a - b)
  }
}

/**
 * The row of a virtual list holding focus, for `keepingRows`: the value of `attribute` (e.g.
 * `data-task-id`) on the row around the focused element, while focus is inside `list`.
 */
export function useFocusedRow(list: { current: Element | null }, attribute: string) {
  const [focused, setFocused] = useState<string | null>(null)
  useEffect(() => {
    const element = list.current
    if (!element) return
    const onFocusIn = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null
      setFocused(target?.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null)
    }
    const onFocusOut = (event: Event) => {
      const next = (event as FocusEvent).relatedTarget
      if (!(next instanceof Node && element.contains(next))) setFocused(null)
    }
    element.addEventListener('focusin', onFocusIn)
    element.addEventListener('focusout', onFocusOut)
    return () => {
      element.removeEventListener('focusin', onFocusIn)
      element.removeEventListener('focusout', onFocusOut)
    }
  }, [list, attribute])
  return focused
}
