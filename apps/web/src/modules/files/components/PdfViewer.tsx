import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { CircleAlert } from 'lucide-react'
import { useExternalLink } from '@/components/ExternalLink'
import { useHotkey } from '@/app/hotkeys'
import { useDebounced } from '@/hooks/use-debounced'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Alert, AlertTitle } from '@/ui/alert'
import { Progress } from '@/ui/progress'
import { markMatches, revealRange, textRanges } from '../highlight'
import type { PageTarget } from '../page-target'
import { PREVIEW_SCROLL, usePreviewFocus } from '../preview-focus'
import { clampZoom, PageControls, zoomStep } from './PageControls'
import { PdfLoading } from './PdfLoading'
import { PreviewError } from './PreviewStates'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

// Copied next to the app by vite.config.ts: CJK PDFs need the character maps, scanned PDFs the
// JBIG2 and JPEG 2000 decoders (wasm) and colour profiles.
const OPTIONS = {
  cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
  standardFontDataUrl: `${import.meta.env.BASE_URL}pdfjs/standard_fonts/`,
  wasmUrl: `${import.meta.env.BASE_URL}pdfjs/wasm/`,
  iccUrl: `${import.meta.env.BASE_URL}pdfjs/iccs/`,
  withCredentials: true,
  // The app's CSP has no 'unsafe-eval'; pdf.js has a slower path without it.
  isEvalSupported: false,
}

/** A read document and each page's height / width. */
export type PdfPages = { doc: PDFDocumentProxy; shapes: readonly number[] }

const MAX_WIDTH = 960
const PADDING = 16
// Room above the first page; a page gone to keeps as much above it.
const PADDING_TOP = 16
const GAP = 16
// Room for the floating page bar under the last page.
const PADDING_END = PADDING + 64
// A4 portrait until the pages say otherwise.
const DEFAULT_RATIO = 297 / 210
// Stable, so a page's text renderer keeps its identity across scroll renders.
const NO_TERMS: readonly string[] = []
// How long after the last step a zoom counts as stopped (pages that fit then glide to the middle).
const SETTLE_DELAY = 200
// How long a page's size must stay the same before it is drawn sharp at that size.
const REDRAW_DELAY = 150
// `::highlight(files-pdf-search)` in theme.css.
const HIGHLIGHT = 'files-pdf-search'

/** Where a point of the view falls in the document, so it can be found again at another size. */
type Spot = {
  /** The point, from the view's top left corner. */
  x: number
  y: number
  /** The page it falls on, and where: a share of the page's height, plus how far past its end
   * (in the gap below it, or the padding above the first page). */
  index: number
  down: number
  past: number
  /** A share of the page's width (outside the page below 0 or above 1). */
  across: number
}

/** The layout the view has, as of the last render. */
type Layout = {
  zoom: number
  pageWidth: number
  /** Where the pages start across the content (they are all centred on the same line). */
  left: number
  starts: readonly number[]
  heightOf: (index: number) => number
}

function spotAt(layout: Layout, element: HTMLElement, x: number, y: number): Spot | null {
  const { starts, heightOf, pageWidth, left } = layout
  if (starts.length === 0) return null
  const top = element.scrollTop + y
  const index = Math.max(
    starts.findLastIndex((start) => start <= top),
    0,
  )
  const into = top - (starts[index] ?? 0)
  const height = heightOf(index)
  const down = Math.min(Math.max(into / height, 0), 1)
  return {
    x,
    y,
    index,
    down,
    past: into - down * height,
    across: (element.scrollLeft + x - left) / pageWidth,
  }
}

/**
 * The whole document as one vertical scroll, fitted to the width and zoomable, with search terms
 * highlighted (M07 §6.1). Only the pages near the viewport are rendered; every page's size comes
 * from its shape (height / width: the first page's at once, each page's own once read in the
 * background), so the layout is known before pdf.js draws anything.
 *
 * Zooming changes the layout at once. Ctrl/⌘ + the wheel and a trackpad pinch keep the point under
 * the pointer where it is while the zoom goes on; once it stops, pages no wider than the view glide
 * back to the middle and wider ones stay where they are (as in Preview). The buttons and Ctrl/⌘ +
 * plus/minus keep what is at the top left of the view there. A new width (a panel opening beside
 * the file) keeps the reader on the same spot of the same page. A page is not redrawn at every step: it shows its last drawing
 * scaled to the new size until a sharp one, drawn once the size has settled, takes its place
 * (`PdfPage`). The page bar floats at the bottom; `target` scrolls to a page, `onPageChange`
 * reports the page being read.
 */
export function PdfViewer({
  url,
  target,
  terms = NO_TERMS,
  onPageChange,
  onFail,
  onRetry,
  onPages,
  tools,
  download,
  currentHit = null,
}: {
  url: string
  target?: PageTarget
  /** The find field's current match (one of the targets): marked apart from the others. */
  currentHit?: PageTarget | null
  terms?: readonly string[]
  onPageChange?: (page: number) => void
  /** The file could not be read (say its source cannot be reached). */
  onFail?: () => void
  /** Read the file again after it failed. */
  onRetry?: () => void
  /** The document and its pages' shapes (height / width), for thumbnails beside it. */
  onPages?: (pages: PdfPages | null) => void
  /** More controls at the end of the page bar. */
  tools?: ReactNode
  /** Where the file downloads from, offered when it can't be shown. */
  download?: string
}) {
  // The file was read but is not a PDF pdf.js can open: trying again would fail the same way.
  const [broken, setBroken] = useState(false)
  // Each page's height / width.
  const [shapes, setShapes] = useState<readonly number[]>([])
  const pageCount = shapes.length
  const [width, setWidth] = useState<number>()
  const [zoom, setZoom] = useState(1)
  // How much of the file has arrived, while it loads.
  const [progress, setProgress] = useState<number | null>(null)
  const scroller = useRef<HTMLElement>(null)
  // The document, once read: thumbnails beside the viewer draw from it.
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  useEffect(() => {
    if (!doc || shapes.length === 0) return
    onPages?.({ doc, shapes })
    return () => onPages?.(null)
  }, [onPages, doc, shapes])
  const link = useExternalLink()
  usePreviewFocus(scroller)
  const fit = Math.min(Math.max((width ?? 0) - 2 * PADDING, 240), MAX_WIDTH)
  const pageWidth = Math.round(fit * zoom)
  // Where a zoom put the pages: how far from the content's left edge, and how wide the content
  // must be for the view to scroll to where the zoom left it. None: centred, where pages that fit
  // the view go back to once the zoom stops (`settle`).
  const [place, setPlace] = useState<{ left: number; minWidth: number } | null>(null)
  const left = place?.left ?? Math.max(PADDING, ((width ?? 0) - pageWidth) / 2)
  const contentWidth = Math.max(left + pageWidth + PADDING, place?.minWidth ?? 0, width ?? 0)
  const heightOf = (index: number) => Math.round(pageWidth * (shapes[index] ?? DEFAULT_RATIO))
  // Where each page starts in the scroll.
  const starts: number[] = []
  let totalSize = PADDING_TOP
  for (let index = 0; index < pageCount; index++) {
    starts.push(totalSize)
    totalSize += heightOf(index) + GAP
  }
  totalSize += PADDING_END

  const latest = useRef<Layout>({ zoom, pageWidth, left, starts, heightOf })
  useLayoutEffect(() => {
    latest.current = { zoom, pageWidth, left, starts, heightOf }
  })
  // The spot at the top of the view, as of the last scroll: kept in place when the width changes.
  const anchor = useRef<Spot | null>(null)
  // The spot a zoom keeps in place (under the pointer, or at the top of the view), and the zoom
  // asked for, until the new layout is in.
  const pending = useRef<{ spot: Spot | null; zoom: number; pointer: boolean } | null>(null)

  /**
   * Zoom to `next`. With a pointer (x, y) the point under it stays in place; without one (the
   * buttons, the keys) what is at the top left of the view stays there, as the page bar always
   * did. `recentre` puts the pages back in the middle.
   */
  const zoomTo = (next: number, x?: number, y?: number, recentre = false) => {
    const element = scroller.current
    if (!element) return
    const to = clampZoom(next)
    if (pending.current) {
      // The layout has not caught up with the last step yet (same frame): the spot found then,
      // and whether it was under a pointer, still holds.
      pending.current.zoom = to
    } else {
      const pointer = x !== undefined && y !== undefined
      const spot = spotAt(latest.current, element, x ?? 0, y ?? 0)
      pending.current = { spot, zoom: to, pointer }
    }
    const { spot, pointer } = pending.current
    if (recentre || !pointer || !spot) setPlace(null)
    else {
      // Where the pages' left edge must be in the view for the spot to stay put: the pages move
      // there, and what is left of the view's edge is scrolled past (below, once laid out).
      const at = spot.x - spot.across * Math.round(fit * to)
      const pagesLeft = Math.max(PADDING, at)
      setPlace({ left: pagesLeft, minWidth: pagesLeft - at + element.clientWidth })
    }
    setZoom(to)
    window.clearTimeout(settling.current)
    settling.current = window.setTimeout(() => zoomer.current.settle(), SETTLE_DELAY)
  }
  // Once a zoom has stopped, pages no wider than the view glide back to the middle, as in
  // Preview; wider ones stay where the zoom left them. The pages are laid out in the middle at
  // once and then animated from where they were (`slide`), so the scroll never jumps.
  const settling = useRef<number>(undefined)
  const slide = useRef<number | null>(null)
  const settle = () => {
    const element = scroller.current
    if (!element || !place || pageWidth + 2 * PADDING > element.clientWidth) return
    const centred = Math.max(PADDING, (element.clientWidth - pageWidth) / 2)
    slide.current = left - element.scrollLeft - centred
    setPlace(null)
  }
  useEffect(() => () => window.clearTimeout(settling.current), [])
  const zoomBy = (factor: number, x?: number, y?: number) =>
    zoomTo((pending.current?.zoom ?? latest.current.zoom) * factor, x, y)

  // Ctrl/⌘ + the wheel (Chrome, Firefox and Edge send a trackpad pinch the same way) and Safari's
  // pinch (its own gesture events) zoom around the pointer.
  const zoomer = useRef({ zoomBy, zoomTo, settle })
  useLayoutEffect(() => {
    zoomer.current = { zoomBy, zoomTo, settle }
  })
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const pointer = (event: { clientX: number; clientY: number }) => {
      const box = element.getBoundingClientRect()
      return [event.clientX - box.left, event.clientY - box.top] as const
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // One notch of a mouse wheel (deltaY ≈ 100) is about 10%; a pinch sends small deltas.
      const delta = Math.max(Math.min(event.deltaY, 10), -10)
      zoomer.current.zoomBy(Math.exp(-delta * 0.01), ...pointer(event))
    }
    let pinchFrom = 1
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      pinchFrom = latest.current.zoom
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      const gesture = event as Event & { scale: number; clientX: number; clientY: number }
      zoomer.current.zoomTo(pinchFrom * gesture.scale, ...pointer(gesture))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    element.addEventListener('gesturestart', onGestureStart)
    element.addEventListener('gesturechange', onGestureChange)
    return () => {
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('gesturestart', onGestureStart)
      element.removeEventListener('gesturechange', onGestureChange)
    }
  }, [])

  // Ctrl/⌘ + plus, minus and 0 zoom the file, not the whole app.
  const step = (direction: 1 | -1) => {
    const from = pending.current?.zoom ?? zoom
    zoomTo(zoomStep(from, direction) ?? from)
  }
  useHotkey('mod+equal, mod+shift+equal', () => step(1), { allowInInputs: true })
  useHotkey('mod+minus', () => step(-1), { allowInInputs: true })
  useHotkey('mod+0', () => zoomTo(1, undefined, undefined, true), { allowInInputs: true })

  // The React Compiler leaves this component uncompiled: the virtualizer is one mutable object
  // that re-renders it on scroll, and cached reads from it would go stale.
  // oxlint-disable-next-line react/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: pageCount,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => heightOf(index) + GAP,
    overscan: 2,
    paddingStart: PADDING_TOP,
    paddingEnd: PADDING_END,
    // A page opened from the contents or a search hit keeps a gap above it, as when scrolled to.
    scrollPaddingStart: PADDING_TOP,
    // A scroller with no height yet (or no layout at all, as in tests) counts as the window's.
    observeElementRect: (instance, onChange) =>
      observeElementRect(instance, (rect) => {
        setWidth(Math.floor(rect.width))
        onChange(rect.height > 0 ? rect : { width: rect.width, height: window.innerHeight })
      }),
    useFlushSync: false,
  })

  const items = virtualizer.getVirtualItems()
  // The page under the top third of the viewport.
  const probe = (virtualizer.scrollOffset ?? 0) + (virtualizer.scrollRect?.height ?? 0) / 3
  const current = (items.find((item) => item.end > probe) ?? items.at(-1))?.index ?? 0

  const show = (page: number) => {
    if (pageCount === 0) return
    virtualizer.scrollToIndex(Math.min(Math.max(page, 1), pageCount) - 1, { align: 'start' })
  }

  // A new size (zoom, a panel opening beside the file) or the pages' shapes move every page; the
  // spot that should stay (under the pointer for a zoom, at the top of the view otherwise) is put
  // back where it was. Before paint, so nothing jumps.
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const dx = slide.current
    slide.current = null
    if (!dx || !content.current) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    content.current.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], {
      duration: 250,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
    })
  }, [place])
  useLayoutEffect(() => {
    virtualizer.measure()
    const element = scroller.current
    const zoomed = pending.current
    pending.current = null
    const spot = zoomed?.spot ?? anchor.current
    if (!element || !spot || spot.index >= pageCount) return
    const height = heightOf(spot.index)
    element.scrollTop =
      (starts[spot.index] ?? 0) + spot.down * height + spot.past - (zoomed ? spot.y : 0)
    // A zoom keeps its spot across too: the one under the pointer, or (buttons, keys) what is at the
    // view's left edge, so a page wider than the view grows to the right from what was being read.
    // The browser clamps a page that fits (or a left margin in view) to the start.
    if (zoomed) element.scrollLeft = left + spot.across * pageWidth - spot.x
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `starts` and `heightOf` follow these
  }, [virtualizer, pageWidth, left, shapes])

  // Go to the requested page (the one the preview opened on, a contents entry, a search hit)
  // once the pages are laid out.
  useEffect(() => {
    if (!target || pageCount === 0) return
    const index = Math.min(Math.max(target.page, 1), pageCount) - 1
    virtualizer.scrollToIndex(index, { align: 'start' })
  }, [virtualizer, pageCount, target])

  useEffect(() => {
    if (pageCount > 0) onPageChange?.(current + 1)
  }, [onPageChange, pageCount, current])

  return (
    <>
      {/* Links in the document (pdf.js's link layer) open after the usual question about leaving
      for another site; links within the document are left to pdf.js. */}
      {/* A scrolling region the keyboard can reach (and scroll) is focusable. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
      <section
        ref={scroller}
        aria-label={m.files_preview_content()}
        {...{ [PREVIEW_SCROLL]: '' }}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        className="relative flex min-h-0 flex-1 flex-col overflow-auto outline-none"
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0) return
          const clicked = (event.target as Element).closest('a[href]')
          const href = clicked?.getAttribute('href') ?? ''
          if (!/^https?:\/\//i.test(href)) return
          event.preventDefault()
          link.open(href)
        }}
        onScroll={(event) => {
          anchor.current = spotAt(latest.current, event.currentTarget, 0, 0)
        }}
      >
        <Document
          file={url}
          onLoadError={(error) => {
            setBroken(error?.name === 'InvalidPDFException')
            onFail?.()
          }}
          onLoadProgress={({ loaded, total }) => {
            if (total > 0) setProgress(Math.min(loaded / total, 1))
          }}
          options={OPTIONS}
          externalLinkTarget="_blank"
          externalLinkRel="noopener noreferrer"
          suspense={false}
          onLoadSuccess={(pdf) => {
            setDoc(pdf)
            // Lay every page out in the first page's shape at once, so the document shows (and
            // opens on a later page) without reading the rest; their own shapes follow in the
            // background, and the reader keeps their place when they arrive. A page that can't be
            // read keeps the first page's shape (and shows its error).
            const shapeOf = (n: number, fallback: number) =>
              pdf.getPage(n).then(
                (page) => {
                  const { width: w, height: h } = page.getViewport({ scale: 1 })
                  return w > 0 && h > 0 ? h / w : fallback
                },
                () => fallback,
              )
            void shapeOf(1, DEFAULT_RATIO).then((first) => {
              setShapes(Array.from({ length: pdf.numPages }, () => first))
              if (pdf.numPages === 1) return
              void Promise.all(
                Array.from({ length: pdf.numPages }, (_, n) => shapeOf(n + 1, first)),
              ).then((all) => {
                if (all.some((shape) => shape !== first)) setShapes(all)
              })
            })
          }}
          loading={
            <PdfLoading>
              {progress === null ? null : (
                <Progress
                  value={progress * 100}
                  aria-label={m.files_preview_loading()}
                  className="absolute inset-x-0 top-0 animate-in delay-300 duration-300 fill-mode-backwards fade-in-0 *:h-0.5 *:rounded-none *:bg-transparent"
                />
              )}
            </PdfLoading>
          }
          error={
            // Over the whole view (react-pdf wraps it in a box of its own), like other files'.
            <div className="absolute inset-0 flex flex-col">
              <PreviewError broken={broken} onRetry={onRetry} download={download} />
            </div>
          }
        >
          {pageCount === 0 ? (
            // Read, but the first page's shape is still on its way.
            <PdfLoading />
          ) : (
            <div
              ref={content}
              className="relative shrink-0"
              style={{
                height: totalSize,
                // Zoomed past the window, the pages scroll sideways too.
                width: contentWidth,
              }}
            >
              {items.map((item) => (
                <div
                  key={item.key}
                  data-index={item.index}
                  className="absolute top-0 left-0 flex w-full"
                  style={{
                    transform: `translateY(${item.start}px)`,
                    paddingLeft: left,
                    height: item.size,
                    paddingBottom: GAP,
                  }}
                >
                  <PdfPage
                    pageNumber={item.index + 1}
                    width={pageWidth}
                    height={heightOf(item.index)}
                    terms={terms}
                    reveal={
                      target?.page === item.index + 1 && target.match !== undefined ? target : null
                    }
                    current={target !== undefined && target === currentHit}
                  />
                </div>
              ))}
            </div>
          )}
        </Document>
      </section>
      {pageCount > 0 ? (
        <PageControls
          page={current + 1}
          total={pageCount}
          onPage={show}
          zoom={zoom}
          onZoom={(next) => zoomTo(next, undefined, undefined, next === 1)}
        >
          {tools}
        </PageControls>
      ) : null}
      {link.dialog}
    </>
  )
}

/**
 * One page, as a sheet of paper of its final size from the start: blank until pdf.js has drawn
 * it, then the drawing fades in. When its size changes (a zoom, a panel beside the file) the
 * drawing it has is scaled to the new size at once, and a sharp one is drawn once the size has
 * stayed the same for a moment, behind it; it replaces the old one when done, so the page never
 * goes blank. Its own (compiled) component so the text renderer keeps its identity while the
 * viewer re-renders on every scroll: react-pdf rebuilds a page's text layer when it changes.
 */
function PdfPage({
  pageNumber,
  width,
  height,
  terms,
  reveal,
  current,
}: {
  pageNumber: number
  width: number
  height: number
  terms: readonly string[]
  /** A request to go to one of the matches on this page. */
  reveal: PageTarget | null
  /** `reveal` is the find field's current match: marked apart from the others. */
  current: boolean
}) {
  const page = useRef<HTMLDivElement | null>(null)
  // The width to draw at: the page's, once it has settled.
  const wanted = useDebounced(width, REDRAW_DELAY)
  // The width of the drawing on show (none yet: blank paper).
  const [drawn, setDrawn] = useState<number | null>(null)
  // The drawings on the page: the one on show and, while it is drawn, the sharper one.
  const layers = drawn === null || drawn === wanted ? [wanted] : [drawn, wanted]
  // How many times a text layer has been drawn: a redraw replaces its elements, so the marks are
  // made again.
  const [texts, setTexts] = useState(0)
  // The text layer is invisible text over the page image, so a match is marked on that text with
  // the highlight API (as in the text view) and not by wrapping it in an element, whose own
  // default style would draw the letters a second time. Where the mark falls follows the layer's
  // letters, so it can sit slightly off the printed ones when the layer's font is a stand-in for
  // the PDF's (as in pdf.js's own find).
  useEffect(() => {
    const layer = page.current?.querySelector('[data-shown] .textLayer')
    if (!layer || texts === 0) return
    const ranges = textRanges(layer, terms, { joined: true })
    if (reveal?.match !== undefined) revealRange(reveal, ranges, reveal.match)
    return markMatches(HIGHLIGHT, ranges, current ? reveal?.match : undefined)
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a sharper drawing on show brings its own text layer
  }, [terms, texts, drawn, reveal, current])
  return (
    <div
      ref={page}
      className="relative shrink-0 overflow-hidden bg-paper shadow-sm ring-1 ring-foreground/10"
      style={{ width, height }}
    >
      <span className="sr-only">{m.files_preview_page_label({ page: pageNumber })}</span>
      {layers.map((at) => {
        const shown = at === drawn
        return (
          <div
            key={at}
            data-shown={shown ? '' : undefined}
            aria-hidden={!shown}
            className={cn(
              'absolute top-0 left-0 origin-top-left',
              shown ? 'opacity-100' : 'pointer-events-none opacity-0',
              // The first drawing fades in; a sharper one simply replaces it.
              layers.length === 1 && 'transition-opacity duration-200',
            )}
            style={{ transform: at === width ? undefined : `scale(${width / at})` }}
          >
            <Page
              pageNumber={pageNumber}
              width={at}
              onRenderSuccess={() => setDrawn(at)}
              onRenderTextLayerSuccess={() => setTexts((n) => n + 1)}
              loading={null}
              error={
                <Alert variant="destructive" className="m-4 w-auto">
                  <CircleAlert aria-hidden />
                  <AlertTitle>{m.files_preview_failed()}</AlertTitle>
                </Alert>
              }
            />
          </div>
        )
      })}
    </div>
  )
}
