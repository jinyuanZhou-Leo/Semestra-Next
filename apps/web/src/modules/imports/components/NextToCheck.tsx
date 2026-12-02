import type { ImportItem } from '@semestra/api-client'
import { ArrowDown } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { needsCheck } from '../labels'

/** How long a jump may scroll before the value opens anyway. */
const SCROLL_LIMIT_MS = 1000
/** No scroll starting within this long: the row was in view already. */
const NO_SCROLL_MS = 80

/**
 * Scrolls `row` into view, then calls `then` once it stopped, so what opens on the row (a
 * popover) opens where the row ends up, not on the way there.
 */
function scrollThen(row: HTMLElement, then: () => void) {
  let done = false
  const finish = () => {
    if (done) return
    done = true
    window.clearTimeout(idle)
    window.clearTimeout(limit)
    document.removeEventListener('scroll', scrolled, true)
    document.removeEventListener('scrollend', finish, true)
    then()
  }
  const scrolled = () => window.clearTimeout(idle)
  // `scrollend` does not bubble from an element; listening while capturing sees every scroller.
  document.addEventListener('scroll', scrolled, true)
  document.addEventListener('scrollend', finish, true)
  const idle = window.setTimeout(finish, NO_SCROLL_MS)
  const limit = window.setTimeout(finish, SCROLL_LIMIT_MS)
  row.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

/**
 * "N to check" under an import's review (the dialog and text pasted into the to-dos alike):
 * each click scrolls to the next item with a value to look at, after the one shown last, and
 * opens that value once there. The rows are the `[data-import-item]` ones inside the nearest
 * `[data-import-review]` around it.
 */
export function NextToCheck({
  items,
  onOpen,
  size = 'default',
  className,
}: {
  items: readonly ImportItem[]
  /** Opens the item's first value that needs a look. */
  onOpen: (itemId: string) => void
  size?: 'default' | 'sm'
  className?: string
}) {
  const [last, setLast] = useState<string | null>(null)
  const ids = new Set(items.filter(needsCheck).map((item) => item.id))
  if (ids.size === 0) return null
  const showNext = (event: React.MouseEvent<HTMLElement>) => {
    const review = event.currentTarget.closest('[data-import-review]') ?? document
    // In the order of all rows, so "after the last one" holds once that one was checked too.
    const rows = [...review.querySelectorAll<HTMLElement>('[data-import-item]')]
    const at = rows.findIndex((row) => row.dataset.importItem === last)
    const flagged = (row: HTMLElement) => ids.has(row.dataset.importItem ?? '')
    const row = rows.slice(at + 1).find(flagged) ?? rows.find(flagged)
    const id = row?.dataset.importItem
    if (!row || !id) return
    setLast(id)
    scrollThen(row, () => onOpen(id))
  }
  return (
    <Button
      variant="link"
      size={size}
      className={cn('px-1 text-warning', className)}
      onClick={showNext}
    >
      {m.imports_needs_check({ count: ids.size })}
      <ArrowDown aria-hidden />
    </Button>
  )
}
