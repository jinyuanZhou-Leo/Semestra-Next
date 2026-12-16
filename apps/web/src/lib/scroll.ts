import {
  elementScroll,
  measureElement,
  observeElementOffset,
  observeElementRect,
  type ReactVirtualizerOptions,
} from '@tanstack/react-virtual'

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
 * `scrollFrom` is where to look for it from when the list sits in something that scrolls sideways.
 */
export function columnScrolling({
  list,
  scroller,
  scrollFrom = list,
  estimate,
}: {
  list: { current: Element | null }
  scroller: { current: Element | null }
  scrollFrom?: { current: Element | null }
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
      if (!scroller.current) scroller.current = scrollParent(scrollFrom.current)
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
