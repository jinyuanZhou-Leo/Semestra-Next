import { useVirtualizer } from '@tanstack/react-virtual'
import { type ReactNode, useRef } from 'react'
import { columnScrolling } from '@/lib/scroll'
import { TableBody } from '@/ui/table'

const ROW_HEIGHT = 45
const OVERSCAN = 12

/**
 * The file rows of a long list as their own table body, with spacer rows standing in for those
 * off screen. The page's scrolling column scrolls them (the table's wrapper only scrolls sideways).
 */
export function VirtualBody({
  count,
  renderRow,
}: {
  count: number
  renderRow: (index: number, measure: (node: Element | null) => void) => ReactNode
}) {
  const body = useRef<HTMLTableSectionElement>(null)
  const scroller = useRef<Element | null>(null)
  // The React Compiler leaves this component uncompiled: the virtualizer is one mutable object
  // that re-renders it on scroll, and cached reads from it would go stale.
  // oxlint-disable-next-line react/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count,
    overscan: OVERSCAN,
    // The nearest scroller above the table's container, which only scrolls sideways (its
    // overflow-y computes to `auto`, so starting from the body would take it for the column).
    ...columnScrolling({
      list: body,
      scroller,
      scrollFrom: () => body.current?.closest('[data-slot=table-container]') ?? null,
      estimate: () => ROW_HEIGHT,
    }),
  })
  const items = virtualizer.getVirtualItems()
  const before = items[0]?.start ?? 0
  const after = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0)
  return (
    <TableBody ref={body}>
      {before > 0 ? <tr aria-hidden style={{ height: before }} /> : null}
      {items.map((item) => renderRow(item.index, virtualizer.measureElement))}
      {after > 0 ? <tr aria-hidden style={{ height: after }} /> : null}
    </TableBody>
  )
}
