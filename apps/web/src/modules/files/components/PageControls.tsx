import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { flushSync } from 'react-dom'
import { formatHotkey } from '@/app/hotkeys'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Separator } from '@/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'

// Between the page, zoom and view groups of the bar.
const SEPARATOR = 'mx-1 data-vertical:h-5 data-vertical:self-center'

/** Zoom steps of the PDF viewer's buttons, as a share of the width that fits the window. */
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const
/** The range the zoom can be set to: typed, or by Ctrl/⌘ + the mouse wheel. */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 5

export function clampZoom(zoom: number) {
  return Math.min(Math.max(zoom, MIN_ZOOM), MAX_ZOOM)
}

/** The next step above or below `zoom`; none when it is already at the end. */
export function zoomStep(zoom: number, direction: 1 | -1) {
  const eps = 0.001
  return direction > 0
    ? ZOOM_STEPS.find((z) => z > zoom + eps)
    : ZOOM_STEPS.findLast((z) => z < zoom - eps)
}

// In a narrow file area (a small window with Sem open) the zoom buttons step aside so the bar
// never runs under the panel; the keys still zoom. The file area is the `file` container
// (`PreviewShell`).
const NARROW_HIDES = '@max-[32rem]/file:hidden'

/**
 * The floating bar at the bottom of a preview: one pill with previous / page box / next, for PDFs
 * the zoom, and what the viewer adds at the end (the original / text switch), split by thin lines.
 */
export function PageControls({
  page = 1,
  total = 0,
  onPage,
  zoom,
  onZoom,
  children,
}: {
  page?: number
  /** 0 while the page count is not known yet. */
  total?: number
  /** Turning pages; without it (a picture) the bar only zooms. */
  onPage?: (page: number) => void
  zoom?: number
  onZoom?: (zoom: number) => void
  /** More controls at the end (the original / text switch). */
  children?: ReactNode
}) {
  // What the page box shows while it is being edited; otherwise it follows the page.
  const [draft, setDraft] = useState<string | null>(null)
  // What the zoom box shows while it is being edited; otherwise it follows the zoom.
  const [zoomDraft, setZoomDraft] = useState<string | null>(null)
  const applyZoom = () => {
    const n = Number(zoomDraft?.replace('%', ''))
    if (onZoom && Number.isFinite(n) && n > 0) onZoom(clampZoom(n / 100))
    setZoomDraft(null)
  }
  const smaller = zoom === undefined ? undefined : zoomStep(zoom, -1)
  const larger = zoom === undefined ? undefined : zoomStep(zoom, 1)
  const submitPage = () => {
    const n = Number(draft)
    if (onPage && draft !== null && Number.isInteger(n) && total > 0)
      onPage(Math.min(Math.max(n, 1), total))
    setDraft(null)
  }
  return (
    <div className="absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full whitespace-nowrap bg-popover p-1 shadow-lg ring-1 ring-foreground/10 animate-in duration-200 fade-in-0 slide-in-from-bottom-2">
      {onPage ? (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={m.files_preview_previous_page()}
            disabled={page <= 1}
            onClick={() => onPage(page - 1)}
          >
            <ChevronLeft aria-hidden />
          </Button>
          <input
            aria-label={m.files_preview_page()}
            inputMode="numeric"
            className="h-7 w-10 rounded-md bg-muted text-center text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            value={draft ?? String(page)}
            onFocus={(event) => {
              setDraft(event.target.value)
              event.target.select()
            }}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submitPage()
              if (event.key === 'Escape') cancel(setDraft)
            }}
            onBlur={submitPage}
          />
          <span className="pr-1 text-sm text-muted-foreground tabular-nums">
            {m.files_preview_page_of({ total: total || '…' })}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={m.files_preview_next_page()}
            disabled={total === 0 || page >= total}
            onClick={() => onPage(page + 1)}
          >
            <ChevronRight aria-hidden />
          </Button>
        </>
      ) : null}
      {zoom !== undefined && onZoom ? (
        <span className={cn('flex items-center gap-1', onPage && NARROW_HIDES)}>
          {onPage ? <Separator orientation="vertical" className={SEPARATOR} /> : null}
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={m.files_preview_zoom_out()}
            disabled={smaller === undefined}
            onClick={() => onZoom(smaller ?? zoom)}
          >
            <Minus aria-hidden />
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <input
                  aria-label={m.files_preview_zoom()}
                  inputMode="numeric"
                  className="h-7 w-14 rounded-md bg-transparent text-center text-sm text-muted-foreground tabular-nums outline-none hover:bg-muted hover:text-foreground focus:bg-muted focus:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                  value={zoomDraft ?? `${Math.round(zoom * 100)}%`}
                  onFocus={(event) => {
                    setZoomDraft(event.target.value)
                    event.target.select()
                  }}
                  onChange={(event) => setZoomDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyZoom()
                    if (event.key === 'Escape') cancel(setZoomDraft)
                  }}
                  onBlur={applyZoom}
                />
              }
            />
            <TooltipContent>
              {m.files_preview_zoom_hint({ key: formatHotkey('mod') })}
            </TooltipContent>
          </Tooltip>
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={m.files_preview_zoom_in()}
            disabled={larger === undefined}
            onClick={() => onZoom(larger ?? zoom)}
          >
            <Plus aria-hidden />
          </Button>
        </span>
      ) : null}
      {children ? (
        <>
          <Separator orientation="vertical" className={SEPARATOR} />
          {children}
        </>
      ) : null}
    </div>
  )
}

/**
 * Esc in a box drops what was typed. The box shows the current value again at once, so when the
 * preview then moves the focus out of the box (`PreviewShell`), leaving it changes nothing.
 */
function cancel(reset: (value: null) => void) {
  flushSync(() => reset(null))
}
