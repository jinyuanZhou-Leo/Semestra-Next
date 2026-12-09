import { useLayoutEffect, useRef, useState } from 'react'
import { useHotkey } from '@/app/hotkeys'
import { useZoomGestures } from '../zoom-gestures'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Spinner } from '@/ui/spinner'
import { PREVIEW_SCROLL, usePreviewFocus } from '../preview-focus'
import { PageControls, clampZoom, zoomStep } from './PageControls'
import { PreviewError } from './PreviewStates'

// Room around the picture.
const PADDING = 24
// A picture whose whole would be narrower than this share of the view (a long screenshot) is
// fitted to the width instead and scrolls.
const NARROW = 0.4

type Size = { width: number; height: number }

/**
 * How wide a picture is at 100% (M07 §6.1): all of it in the view, never larger than it is; a
 * tall one, which would shrink to a sliver, fits the view's width and scrolls down instead.
 */
export function fitWidth(picture: Size, view: Size): number {
  const width = Math.max(view.width - 2 * PADDING, 1)
  const height = Math.max(view.height - 2 * PADDING, 1)
  const whole = Math.min(width / picture.width, height / picture.height, 1) * picture.width
  return whole < width * NARROW ? Math.min(width, picture.width) : whole
}

/**
 * A picture, with the same page bar zoom as a PDF (buttons, the percentage, Ctrl/⌘ + plus, minus
 * and 0), a spinner until it has arrived, and the preview's error state when it can't be shown.
 */
export function ImageViewer({
  src,
  alt,
  onFail,
  onRetry,
  download,
}: {
  src: string
  alt: string
  /** It could not be loaded (the caller may show something else, say its source is offline). */
  onFail?: () => void
  onRetry?: () => void
  download?: string
}) {
  const scroller = useRef<HTMLElement>(null)
  usePreviewFocus(scroller)
  const [picture, setPicture] = useState<Size | null>(null)
  const [failed, setFailed] = useState(false)
  const [view, setView] = useState<Size | null>(null)
  const [zoom, setZoom] = useState(1)
  // A ref callback, not an effect: the view's size decides the picture's.
  const watch = (element: HTMLElement | null) => {
    scroller.current = element
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setView({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }
  // Like the PDF's buttons, a zoom keeps what is at the top left of the view there: where that is
  // on the picture (a share of its size) is noted before, and scrolled back to once laid out. The
  // browser clamps a picture that fits (or a margin in view) to the start.
  const img = useRef<HTMLImageElement>(null)
  const spot = useRef<{ x: number; y: number } | null>(null)
  const zoomTo = (next: number) => {
    const to = clampZoom(next)
    // At either end nothing changes size, so nothing would scroll back to the spot.
    if (to === zoom) return
    const element = scroller.current
    const picture = img.current
    if (element && picture && picture.offsetWidth > 0 && !spot.current) {
      spot.current = {
        x: (element.scrollLeft - picture.offsetLeft) / picture.offsetWidth,
        y: (element.scrollTop - picture.offsetTop) / picture.offsetHeight,
      }
    }
    setZoom(to)
  }
  const step = (direction: 1 | -1) => zoomTo(zoomStep(zoom, direction) ?? zoom)
  useHotkey('mod+equal, mod+shift+equal', () => step(1), { allowInInputs: true })
  useHotkey('mod+minus', () => step(-1), { allowInInputs: true })
  useHotkey('mod+0', () => zoomTo(1), { allowInInputs: true })
  // Ctrl/⌘ + the wheel and a pinch zoom the picture, as they do a PDF.
  useZoomGestures(scroller, {
    zoom: () => zoom,
    zoomBy: (factor) => zoomTo(zoom * factor),
    zoomTo: (next) => zoomTo(next),
  })

  const width = picture && view ? Math.round(fitWidth(picture, view) * zoom) : undefined
  useLayoutEffect(() => {
    const element = scroller.current
    const picture = img.current
    const at = spot.current
    spot.current = null
    if (!element || !picture || !at) return
    element.scrollLeft = picture.offsetLeft + at.x * picture.offsetWidth
    element.scrollTop = picture.offsetTop + at.y * picture.offsetHeight
  }, [width])
  if (failed) return <PreviewError onRetry={onRetry} download={download} />
  return (
    <>
      {/* A scrolling region the keyboard can reach (and scroll) is focusable. */}
      <section
        ref={watch}
        aria-label={m.files_preview_content()}
        {...{ [PREVIEW_SCROLL]: '' }}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0}
        className="relative min-h-0 flex-1 overflow-auto outline-none"
      >
        <div className="flex min-h-full w-max min-w-full items-center justify-center p-6">
          <img
            ref={img}
            src={src}
            alt={alt}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              setPicture({ width: naturalWidth || 1, height: naturalHeight || 1 })
            }}
            onError={() => {
              setFailed(true)
              onFail?.()
            }}
            className={cn(
              'max-w-none shadow-sm transition-opacity duration-200',
              width === undefined ? 'opacity-0' : 'opacity-100',
            )}
            style={{ width: width ?? 0 }}
          />
        </div>
        {picture ? null : (
          <output
            aria-label={m.files_preview_loading()}
            className="absolute inset-0 flex items-center justify-center"
          >
            <Spinner aria-hidden className="size-6 text-muted-foreground" />
          </output>
        )}
      </section>
      {picture ? <PageControls zoom={zoom} onZoom={zoomTo} /> : null}
    </>
  )
}
