import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { m } from '@/paraglide/messages'
import { ButtonGroup, ButtonGroupText } from '@/ui/button-group'
import { Input } from '@/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { IconAction } from '@/components/IconAction'
import { FLOATING_GROUP } from '../preview-ui'

/** Zoom steps of the PDF viewer's buttons, as a share of the width that fits the window. */
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const
/** The range the zoom can be set to: typed, or by Ctrl/⌘ + the mouse wheel. */
export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 5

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

/**
 * The floating bar at the bottom of a preview: previous / page box / next, and for PDFs the zoom
 * (the percentage resets it to the window's width).
 */
export function PageControls({
  page,
  total,
  onPage,
  zoom,
  onZoom,
  children,
}: {
  page: number
  /** 0 while the page count is not known yet. */
  total: number
  onPage: (page: number) => void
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
    if (draft !== null && Number.isInteger(n) && total > 0) onPage(Math.min(Math.max(n, 1), total))
    setDraft(null)
  }
  return (
    <div className="absolute bottom-5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 animate-in duration-200 fade-in-0 slide-in-from-bottom-2">
      <ButtonGroup className={FLOATING_GROUP}>
        <IconAction
          variant="outline"
          size="icon"
          label={m.files_preview_previous_page()}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft aria-hidden />
        </IconAction>
        <Input
          aria-label={m.files_preview_page()}
          inputMode="numeric"
          className="w-12 shrink-0 bg-background text-center tabular-nums dark:bg-background"
          value={draft ?? String(page)}
          onFocus={(event) => {
            setDraft(event.target.value)
            event.target.select()
          }}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submitPage()
          }}
          onBlur={submitPage}
        />
        <ButtonGroupText className="bg-background font-normal text-muted-foreground tabular-nums">
          {m.files_preview_page_of({ total: total || '…' })}
        </ButtonGroupText>
        <IconAction
          variant="outline"
          size="icon"
          label={m.files_preview_next_page()}
          disabled={total === 0 || page >= total}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight aria-hidden />
        </IconAction>
      </ButtonGroup>
      {zoom !== undefined && onZoom ? (
        <ButtonGroup className={FLOATING_GROUP}>
          <IconAction
            variant="outline"
            size="icon"
            label={m.files_preview_zoom_out()}
            disabled={smaller === undefined}
            onClick={() => onZoom(smaller ?? zoom)}
          >
            <Minus aria-hidden />
          </IconAction>
          <Tooltip>
            <TooltipTrigger
              render={
                <Input
                  aria-label={m.files_preview_zoom()}
                  inputMode="numeric"
                  className="w-16 shrink-0 bg-background text-center tabular-nums dark:bg-background"
                  value={zoomDraft ?? `${Math.round(zoom * 100)}%`}
                  onFocus={(event) => {
                    setZoomDraft(event.target.value)
                    event.target.select()
                  }}
                  onChange={(event) => setZoomDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyZoom()
                  }}
                  onBlur={applyZoom}
                />
              }
            />
            <TooltipContent>{m.files_preview_zoom_hint()}</TooltipContent>
          </Tooltip>
          <IconAction
            variant="outline"
            size="icon"
            label={m.files_preview_zoom_in()}
            disabled={larger === undefined}
            onClick={() => onZoom(larger ?? zoom)}
          >
            <Plus aria-hidden />
          </IconAction>
        </ButtonGroup>
      ) : null}
      {children}
    </div>
  )
}
