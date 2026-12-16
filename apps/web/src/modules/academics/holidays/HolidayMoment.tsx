import { Suspense, useEffect, useState } from 'react'
import { preload, preloadable } from '@/app/extensions'
import { useReducedMotion } from '@/app/theme'
import { useUiPref } from '@/app/ui-pref'
import { SCENE_SECONDS } from './display'
import { useHoliday } from './use-holiday'

/** Lets the page under it render first, so the animation isn't spent on a loading screen. */
const START_DELAY_MS = 600

/** The scenes and motion load only once an animation is due. */
const Layer = preloadable(() => import('./moment-layer'))

/**
 * The short animation over the top of the content area the first time the app is opened on a
 * holiday, once per Program and day (M02 §5.8). It never takes clicks; with reduced motion it
 * doesn't play. The parent must be `relative`.
 */
export function HolidayMoment({ programId }: { programId: string }) {
  const holiday = useHoliday(programId)
  const skip = useReducedMotion()
  const key = holiday ? `${holiday.date}:${holiday.id}` : ''
  const [seen, setSeen, loaded] = useUiPref('academics.holiday_seen', '', {
    scope: programId,
    confirmed: true,
  })
  const due = holiday !== null && !skip && loaded && seen !== key
  const [playing, setPlaying] = useState<string | null>(null)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    if (!due) return
    let cancelled = false
    const start = setTimeout(() => {
      // Wait for the layer's code, so the animation starts from its first frame.
      void preload(Layer).then(() => {
        if (cancelled) return
        setStarted(true)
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

  if (!started || !holiday) return null
  return (
    <Suspense fallback={null}>
      <Layer playing={playing} id={holiday.id} />
    </Suspense>
  )
}
