import { useEffect, useRef } from 'react'
import { SCENE_SECONDS } from './display'
import type { HolidayId } from './holidays'
import { SCENES } from './scenes'
import { envelope, openStage, type Stage } from './scenes/stage'

/** The animation layer of `HolidayMoment`, loaded only when it is about to play. */
export default function MomentLayer({ id }: { id: HolidayId }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    let stage: Stage | null = null
    let draw: ((t: number) => void) | null = null
    let begun: number | null = null
    let frame = 0
    let resized = false

    const open = () => {
      stage = openStage(canvas)
      draw = stage && SCENES[id](stage)
    }
    const next = (now: number) => {
      if (begun === null) begun = now
      // Here, not in the observer: resizing empties the canvas, and the observer runs after the
      // frame was drawn, so the page would show it empty.
      if (resized) {
        resized = false
        open()
      }
      const t = (now - begun) / 1000
      if (stage && draw) {
        const { ctx, w, h } = stage
        ctx.clearRect(0, 0, w, h)
        canvas.style.opacity = String(envelope(t, SCENE_SECONDS, 0.4, 1))
        draw(t)
      }
      if (t < SCENE_SECONDS) frame = requestAnimationFrame(next)
    }

    // Also calls back once at the start. The sidebar or Sem opening beside it changes the width.
    const resize = new ResizeObserver(() => {
      resized = true
    })
    resize.observe(canvas)
    frame = requestAnimationFrame(next)
    return () => {
      resize.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [id])

  return (
    <canvas
      ref={ref}
      aria-hidden
      data-holiday-scene={id}
      className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[min(70%,34rem)] w-full mask-b-from-60% mask-b-to-100%"
    />
  )
}
