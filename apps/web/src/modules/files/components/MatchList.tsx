import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { type ReactNode, useRef, useState } from 'react'
import { LIST_FRAME, LIST_SEPARATOR } from '@/lib/list-row'
import { columnScrolling } from '@/lib/scroll'
import { ItemGroup, ItemSeparator } from '@/ui/item'
import type { NameMatch } from '../search-names'

/** A row (title over where it is) before it is measured. */
const ROW_HEIGHT = 70
const OVERSCAN = 12

/**
 * Folders or files whose name matched a search, rendering only the rows near the screen: a
 * broad word can match hundreds of files, and rendering them all made each keystroke slow. The
 * page's column scrolls them, as it does `VirtualBody`. The row holding focus stays rendered
 * when scrolled away, so the keyboard does not lose its place.
 */
export function MatchList<T extends { id: string }>({
  matches,
  children,
}: {
  matches: readonly NameMatch<T>[]
  children: (match: NameMatch<T>) => ReactNode
}) {
  const list = useRef<HTMLDivElement>(null)
  const scroller = useRef<Element | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const focused = focusedId ? matches.findIndex((match) => match.entry.id === focusedId) : -1
  // The React Compiler leaves this component uncompiled: the virtualizer is one mutable object
  // that re-renders it on scroll, and cached reads from it would go stale.
  // oxlint-disable-next-line react/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: matches.length,
    getItemKey: (index) => matches[index]?.entry.id ?? index,
    overscan: OVERSCAN,
    ...columnScrolling({ list, scroller, estimate: () => ROW_HEIGHT }),
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range)
      return focused < 0 || indexes.includes(focused)
        ? indexes
        : [...indexes, focused].sort((a, b) => a - b)
    },
  })
  const items = virtualizer.getVirtualItems()
  const last = items.at(-1)
  return (
    <ItemGroup
      ref={list}
      className={LIST_FRAME}
      style={{
        paddingTop: items[0]?.start ?? 0,
        paddingBottom: last ? virtualizer.getTotalSize() - last.end : 0,
      }}
      onFocus={(event) => {
        const row = event.target.closest<HTMLElement>('[data-index]')
        setFocusedId(matches[Number(row?.dataset.index)]?.entry.id ?? null)
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null)
      }}
    >
      {items.flatMap((item, i) => {
        const match = matches[item.index]
        if (!match) return []
        // The focused row far from the others gets a spacer before it, not the rows in between.
        const previous = items[i - 1]
        const gap = previous ? item.start - previous.end : 0
        const row = (
          <div key={item.key} ref={virtualizer.measureElement} data-index={item.index}>
            {item.index > 0 ? <ItemSeparator className={LIST_SEPARATOR} /> : null}
            {children(match)}
          </div>
        )
        return gap > 0
          ? [<div key={`gap-${item.key}`} aria-hidden style={{ height: gap }} />, row]
          : [row]
      })}
    </ItemGroup>
  )
}
