import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

export type ZoomGestures = {
  /** The zoom now (a pinch scales from it). */
  zoom: () => number
  /** Zoom by a factor around a point in the element (a wheel notch). */
  zoomBy: (factor: number, x: number, y: number) => void
  /** Zoom to a value around a point in the element (a pinch). */
  zoomTo: (zoom: number, x: number, y: number) => void
}

/**
 * Ctrl/⌘ + the wheel (Chrome, Firefox and Edge send a trackpad pinch the same way) and Safari's
 * pinch (its own gesture events) zoom what the element shows, not the whole app, around the
 * pointer. Every view in the preview that zooms uses it, so the gesture means the same everywhere.
 */
export function useZoomGestures(element: RefObject<HTMLElement | null>, gestures: ZoomGestures) {
  const latest = useRef(gestures)
  useLayoutEffect(() => {
    latest.current = gestures
  })
  useEffect(() => {
    const target = element.current
    if (!target) return
    const pointer = (event: { clientX: number; clientY: number }) => {
      const box = target.getBoundingClientRect()
      return [event.clientX - box.left, event.clientY - box.top] as const
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      // One notch of a mouse wheel (deltaY ≈ 100) is about 10%; a pinch sends small deltas.
      const delta = Math.max(Math.min(event.deltaY, 10), -10)
      latest.current.zoomBy(Math.exp(-delta * 0.01), ...pointer(event))
    }
    let pinchFrom = 1
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      pinchFrom = latest.current.zoom()
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      const gesture = event as Event & { scale: number; clientX: number; clientY: number }
      latest.current.zoomTo(pinchFrom * gesture.scale, ...pointer(gesture))
    }
    target.addEventListener('wheel', onWheel, { passive: false })
    target.addEventListener('gesturestart', onGestureStart)
    target.addEventListener('gesturechange', onGestureChange)
    return () => {
      target.removeEventListener('wheel', onWheel)
      target.removeEventListener('gesturestart', onGestureStart)
      target.removeEventListener('gesturechange', onGestureChange)
    }
  }, [element])
}
