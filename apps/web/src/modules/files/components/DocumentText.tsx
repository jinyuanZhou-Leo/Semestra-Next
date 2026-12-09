import type { DocumentPage } from '@semestra/api-client'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { useQueries, useQuery } from '@tanstack/react-query'
import { CircleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Skeleton } from '@/ui/skeleton'
import { CHUNK, chunkOptions } from '../document-pages'
import { markMatches, revealRange, textRanges } from '../highlight'
import type { PageTarget } from '../page-target'
import { type Unit, unitLabel } from '../viewer'
import { PREVIEW_SCROLL, usePreviewFocus } from '../preview-focus'
import { Markdown } from './Markdown'
import { PageControls, clampZoom, zoomStep } from './PageControls'
import { useHotkey } from '@/app/hotkeys'
import { useZoomGestures } from '../zoom-gestures'
import { PagesLoading, PreviewEmpty, PreviewError } from './PreviewStates'

const HIGHLIGHT = 'files-preview-search'
// Height of a page that has not been read yet (and so not measured), and the space around pages.
const ESTIMATE = 360
const GAP = 24
// Room above the first page.
const PADDING_START = 24
// Room for the floating page bar under the last page.
const PADDING_END = 96
// How much of a page may show at the top of the view before it stops being the one being read.
const SLIVER = 48
// Pages beyond the viewport that are rendered (and so read) ahead of the reader.
const OVERSCAN = 2

const chunkOf = (page: number) => Math.floor((page - 1) / CHUNK)
/** Where a page starts while no page has been measured. */
const offsetOf = (page: number) => PADDING_START + (page - 1) * (ESTIMATE + GAP)

/**
 * The text the pipeline read from a file, page by page (M07 §6.1): Word, PowerPoint, Excel and
 * HTML files, and the "Recognized text" view of a PDF. All pages are laid out as one scroll (the
 * page count comes with the first read); only the pages near the viewport are rendered, and the
 * thirty-page run each belongs to is read when the first of them comes near, so reading on in
 * either direction, or jumping to a page, needs no button. Search terms are highlighted and the
 * page bar floats at the bottom.
 */
export function DocumentText({
  itemId,
  target,
  terms,
  onNavigate,
  onPageChange,
  tools,
  unit = 'page',
  plain = false,
  download,
  currentHit = null,
}: {
  itemId: string
  /** The find field's current match (one of the targets): marked apart from the others. */
  currentHit?: PageTarget | null
  /** What one page is called (a PDF's page, a slide, a part). */
  unit?: Unit
  /** The pages are plain text: shown as written, not as Markdown. */
  plain?: boolean
  /** Where the file downloads from, offered when it can't be shown. */
  download?: string
  target?: PageTarget
  terms: readonly string[]
  /** The page bar asks for a page; it comes back as `target`. */
  onNavigate: (page: number) => void
  onPageChange?: (page: number) => void
  /** More controls at the end of the page bar. */
  tools?: ReactNode
}) {
  // The run the document opens on: it tells the page count, the rest is read as it is reached.
  const [first] = useState(() => chunkOf(target?.page ?? 1))
  const query = useQuery(chunkOptions(itemId, first))
  // The same states as every other file (M07 §6.1): its pages' shapes while it is read, and the
  // preview's own empty and error states.
  if (query.isPending) return <PagesLoading />
  if (query.isError) {
    return <PreviewError onRetry={() => void query.refetch()} download={download} />
  }
  const doc = query.data
  if (doc.page_count === 0) return <PreviewEmpty />
  return (
    <TextPages
      itemId={itemId}
      pageCount={doc.page_count}
      target={target}
      terms={terms}
      onNavigate={onNavigate}
      onPageChange={onPageChange}
      tools={tools}
      unit={unit}
      plain={plain}
      currentHit={currentHit}
    />
  )
}

function TextPages({
  itemId,
  pageCount,
  target,
  terms,
  onNavigate,
  onPageChange,
  tools,
  unit,
  plain,
  currentHit,
}: {
  itemId: string
  pageCount: number
  unit: Unit
  plain: boolean
  currentHit: PageTarget | null
  target?: PageTarget
  terms: readonly string[]
  onNavigate: (page: number) => void
  onPageChange?: (page: number) => void
  /** More controls at the end of the page bar. */
  tools?: ReactNode
}) {
  const scroller = useRef<HTMLElement>(null)
  // Ctrl/⌘ + the wheel and a pinch change the text's size, as they zoom a PDF.
  useZoomGestures(scroller, {
    zoom: () => zoom,
    zoomBy: (factor) => setZoom((z) => clampZoom(z * factor)),
    zoomTo: (next) => setZoom(clampZoom(next)),
  })
  usePreviewFocus(scroller)
  // The text's size, like a reader's Aa: the page bar zooms it the way it zooms a PDF, so the
  // bar keeps its controls (and the view switch its place) between the two views.
  const [zoom, setZoom] = useState(1)
  const step = (direction: 1 | -1) => setZoom(zoomStep(zoom, direction) ?? zoom)
  useHotkey('mod+equal, mod+shift+equal', () => step(1), { allowInInputs: true })
  useHotkey('mod+minus', () => step(-1), { allowInInputs: true })
  useHotkey('mod+0', () => setZoom(1), { allowInInputs: true })
  // The React Compiler leaves this component uncompiled: the virtualizer is one mutable object
  // that re-renders it on scroll, and cached reads from it would go stale.
  // oxlint-disable-next-line react/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: pageCount,
    // Opens at the requested page's place, not at page 1 first (which would read it and report it).
    initialOffset: () => offsetOf(target?.page ?? 1),
    getScrollElement: () => scroller.current,
    estimateSize: () => ESTIMATE,
    gap: GAP,
    overscan: OVERSCAN,
    paddingStart: PADDING_START,
    paddingEnd: PADDING_END,
    // A requested page lands with the same space above it as the first page has.
    scrollPaddingStart: PADDING_START,
    // A scroller with no height yet (or no layout at all, as in tests) counts as the window's.
    observeElementRect: (instance, onChange) =>
      observeElementRect(instance, (rect) =>
        onChange(rect.height > 0 ? rect : { width: rect.width, height: window.innerHeight }),
      ),
    useFlushSync: false,
  })
  // A page above the viewport that grows to its real height (its text arrived) pushes the view down
  // by as much (the virtualizer's default), so the pages in view stay where they are.
  const items = virtualizer.getVirtualItems()

  // The runs the rendered pages belong to; a page's own read failing shows on that page only.
  const chunks = [...new Set(items.map((item) => chunkOf(item.index + 1)))]
  const reads = useQueries({
    queries: chunks.map((chunk) => chunkOptions(itemId, chunk)),
  })
  const pageAt = new Map<number, DocumentPage>()
  const readOf = new Map<number, (typeof reads)[number]>()
  chunks.forEach((chunk, i) => {
    const read = reads[i]
    if (!read) return
    readOf.set(chunk, read)
    for (const page of read.data?.pages ?? []) pageAt.set(page.page_no, page)
  })

  // The page being read is the first one still in view (a sliver at the top doesn't count), so a
  // short page at the top is the current one; scrolled to the end, the last page is.
  const offset = virtualizer.scrollOffset ?? 0
  const height = virtualizer.scrollRect?.height ?? 0
  // Only a scroll that has somewhere to go can be at its end: pages that all fit start at the first.
  const scrolls = height > 0 && virtualizer.getTotalSize() > height + 2
  const atEnd = scrolls && offset + height >= virtualizer.getTotalSize() - 2
  const current = atEnd
    ? pageCount - 1
    : ((items.find((item) => item.end > offset + SLIVER) ?? items.at(-1))?.index ?? 0)
  useEffect(() => {
    onPageChange?.(current + 1)
  }, [onPageChange, current])

  // Go to each requested page (the one the preview opened on, a contents entry, a search hit, the
  // page box) once; the pages above it settle to their real heights without moving it.
  useEffect(() => {
    if (!target) return
    virtualizer.scrollToIndex(Math.min(Math.max(target.page, 1), pageCount) - 1, {
      align: 'start',
    })
  }, [virtualizer, pageCount, target])

  return (
    <>
      {/* A scrolling region the keyboard can reach (and scroll) is focusable. */}
      <section
        ref={scroller}
        aria-label={m.files_preview_content()}
        {...{ [PREVIEW_SCROLL]: '' }}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        <div
          className="relative mx-auto w-full max-w-3xl px-6"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {items.map((item) => {
            const page = pageAt.get(item.index + 1)
            const read = readOf.get(chunkOf(item.index + 1))
            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                className="absolute top-0 left-6 w-[calc(100%-3rem)]"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <TextPage
                  number={item.index + 1}
                  page={page}
                  state={read?.isError ? 'failed' : read?.isSuccess ? 'read' : 'reading'}
                  onRetry={() => void read?.refetch()}
                  terms={terms}
                  unit={unit}
                  plain={plain}
                  zoom={zoom}
                  reveal={
                    target?.page === item.index + 1 && target.match !== undefined ? target : null
                  }
                  current={target !== undefined && target === currentHit}
                />
              </div>
            )
          })}
        </div>
      </section>
      <PageControls
        page={current + 1}
        total={pageCount}
        onPage={onNavigate}
        zoom={zoom}
        onZoom={(next) => setZoom(clampZoom(next))}
      >
        {tools}
      </PageControls>
    </>
  )
}

/** One page: its text, a placeholder while it is being read, or the failure to read it. */
function TextPage({
  number,
  page,
  state,
  onRetry,
  terms,
  unit,
  plain,
  zoom,
  reveal,
  current,
}: {
  number: number
  zoom: number
  unit: Unit
  plain: boolean
  page?: DocumentPage
  state: 'reading' | 'read' | 'failed'
  onRetry: () => void
  terms: readonly string[]
  /** A request to go to one of the matches on this page. */
  reveal: PageTarget | null
  /** `reveal` is the find field's current match: marked apart from the others. */
  current: boolean
}) {
  const text = useRef<HTMLDivElement>(null)
  // Search terms are marked with the CSS Custom Highlight API (`::highlight(files-preview-search)`
  // in theme.css), so the rendered Markdown is left as it is; a page marks only its own text, not
  // its label, as the find field counts it (`renderedText`).
  useEffect(() => {
    const element = text.current
    if (!element || !page) return
    const ranges = textRanges(element, terms)
    if (reveal?.match !== undefined) revealRange(reveal, ranges, reveal.match)
    return markMatches(HIGHLIGHT, ranges, current ? reveal?.match : undefined)
  }, [terms, page, reveal, current])

  return (
    <section
      data-page={number}
      className="space-y-2 rounded-xl bg-background p-8 shadow-sm ring-1 ring-border"
      style={page || state === 'read' ? undefined : { minHeight: ESTIMATE }}
    >
      <p className="text-xs text-muted-foreground">{unitLabel(unit, number)}</p>
      {page ? (
        <div ref={text} style={zoom === 1 ? undefined : { zoom }}>
          {plain ? (
            <pre className="font-sans text-sm whitespace-pre-wrap break-words">{page.markdown}</pre>
          ) : (
            <Markdown math={page.latex}>{page.markdown}</Markdown>
          )}
        </div>
      ) : state === 'read' ? null : state === 'failed' ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <CircleAlert aria-hidden className="size-4" />
          <span>{m.common_load_failed()}</span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            {m.common_retry()}
          </Button>
        </div>
      ) : (
        <div aria-hidden className="space-y-3 pt-1">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}
    </section>
  )
}
