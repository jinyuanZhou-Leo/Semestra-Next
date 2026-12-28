import { Suspense, useEffect, useState } from 'react'
import { preload, preloadable } from '@/app/extensions'
import { useReducedMotion } from '@/app/theme'
import { useUiPref } from '@/app/ui-pref'
import { SCENE_SECONDS } from './display'
import type { HolidayId } from './holidays'
import './snow/snow.css'
import { useHoliday } from './use-holiday'

/** Lets the page under it render first, so the animation isn't spent on a loading screen. */
const START_DELAY_MS = 600

/** The scenes load only once an animation is due. */
const Layer = preloadable(() => import('./moment-layer'))

/**
 * What a holiday does to the content area (M02 §5.8). `playing`: the short animation of the first
 * time the app is opened that day, once per Program and day, never with reduced motion. `snow`:
 * over Christmas the board's cards carry snow (`snow/snow.css`), piling up during that animation and
 * lying there the rest of the day.
 */
export function useHolidayMoment(programId: string): {
  playing: HolidayId | null
  snow: 'falling' | 'lying' | undefined
} {
  const holiday = useHoliday(programId)
  const skip = useReducedMotion()
  const key = holiday ? `${holiday.date}:${holiday.id}` : ''
  const [seen, setSeen, loaded] = useUiPref('academics.holiday_seen', '', {
    scope: programId,
  })
  const due = holiday !== null && !skip && loaded && seen !== key
  const [playing, setPlaying] = useState<string | null>(null)

  useEffect(() => {
    if (!due) return
    let cancelled = false
    const start = setTimeout(() => {
      // Wait for the layer's code, so the animation starts from its first frame.
      void preload(Layer).then(() => {
        if (cancelled) return
        setPlaying(key)
        setSeen(key)
      })
    }, START_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(start)
    }
  }, [due, key, setSeen])

  useEffect(() => {
    if (!playing) return
    const stop = setTimeout(() => setPlaying(null), SCENE_SECONDS * 1000)
    return () => clearTimeout(stop)
  }, [playing])

  const christmas = holiday?.id === 'christmas' || holiday?.id === 'christmas_eve'
  return {
    playing: playing && holiday ? holiday.id : null,
    // Not before it is known whether it still has to fall: it would be there, vanish and pile up.
    snow: christmas && (loaded || skip) ? (due || playing ? 'falling' : 'lying') : undefined,
  }
}

/** The animation over the top of the content area; never takes clicks. The parent is `relative`. */
export function HolidayMoment({ id }: { id: HolidayId | null }) {
  if (!id) return null
  return (
    <Suspense fallback={null}>
      <Layer id={id} />
    </Suspense>
  )
}
