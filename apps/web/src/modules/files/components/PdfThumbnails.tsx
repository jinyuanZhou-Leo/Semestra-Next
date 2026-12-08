import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { type KeyboardEvent, useEffect, useRef } from 'react'
import { Thumbnail } from 'react-pdf'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import type { PdfPages } from './PdfViewer'

const WIDTH = 112
// The page number under each thumbnail, and the space between them.
const LABEL = 24
const GAP = 12

/**
 * The pages of a PDF as thumbnails (react-pdf's `Thumbnail`), down the sidebar of a preview, like
 * Preview's: the page being read is outlined and kept in view, pages with a search match carry a
 * dot, and a click goes to the page. Only the thumbnails near the view are drawn.
 */
export function PdfThumbnails({
  pages,
  page,
  marks,
  onGo,
}: {
  pages: PdfPages
  /** The page being read. */
  page: number
  /** Pages with a search match. */
  marks: ReadonlySet<number>
  onGo: (page: number) => void
}) {
  const scroller = useRef<HTMLElement>(null)
  const heightOf = (index: number) => Math.round(WIDTH * (pages.shapes[index] ?? 1.414))
  // The React Compiler leaves this component uncompiled: the virtualizer is one mutable object
  // that re-renders it on scroll, and cached reads from it would go stale.
  // oxlint-disable-next-line react/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: pages.shapes.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => heightOf(index) + LABEL + GAP,
    overscan: 4,
    paddingStart: 4,
    paddingEnd: 12,
    // A list with no height yet (or no layout at all, as in tests) counts as the window's.
    observeElementRect: (instance, onChange) =>
      observeElementRect(instance, (rect) =>
        onChange(rect.height > 0 ? rect : { width: rect.width, height: window.innerHeight }),
      ),
    useFlushSync: false,
  })
  // The page being read stays in view, and keeps the focus while ↑/↓ move through the pages.
  useEffect(() => {
    virtualizer.scrollToIndex(page - 1, { align: 'auto' })
    const list = scroller.current
    if (list?.contains(document.activeElement)) {
      list.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true })
    }
  }, [virtualizer, page])
  const count = pages.shapes.length
  // One stop for Tab (the page being read); ↑/↓, Home and End move between pages.
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const to =
      event.key === 'ArrowDown'
        ? page + 1
        : event.key === 'ArrowUp'
          ? page - 1
          : event.key === 'Home'
            ? 1
            : event.key === 'End'
              ? count
              : null
    if (to === null) return
    event.preventDefault()
    onGo(Math.min(Math.max(to, 1), count))
  }
  return (
    <nav
      ref={scroller}
      aria-label={m.files_preview_thumbnails()}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const n = item.index + 1
          const current = n === page
          return (
            <button
              key={item.key}
              type="button"
              aria-label={
                marks.has(n)
                  ? m.files_preview_page_with_hits({ page: n })
                  : m.files_preview_page_label({ page: n })
              }
              aria-current={current ? 'page' : undefined}
              tabIndex={current ? 0 : -1}
              className="group absolute inset-x-0 top-0 flex flex-col items-center gap-1.5 outline-none"
              style={{ transform: `translateY(${item.start}px)`, height: item.size - GAP }}
              onClick={() => onGo(n)}
              onKeyDown={onKeyDown}
            >
              <div
                className={cn(
                  'relative overflow-hidden rounded-sm bg-paper shadow-sm ring-1 ring-foreground/10 transition-shadow group-hover:ring-foreground/25 group-focus-visible:ring-2 group-focus-visible:ring-ring',
                  current && 'ring-2 ring-primary group-hover:ring-primary',
                )}
                style={{ width: WIDTH, height: heightOf(item.index) }}
              >
                <Thumbnail
                  pdf={pages.doc}
                  pageNumber={n}
                  width={WIDTH}
                  loading={null}
                  className="pointer-events-none animate-in duration-200 fade-in-0"
                />
                {marks.has(n) ? (
                  <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-primary ring-2 ring-paper" />
                ) : null}
              </div>
              <span
                className={cn(
                  'text-xs tabular-nums',
                  current ? 'font-medium text-primary' : 'text-muted-foreground',
                )}
              >
                {n}
              </span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
