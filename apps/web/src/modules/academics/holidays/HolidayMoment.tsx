import { useQueryClient } from '@tanstack/react-query'
import { type ComponentType, useEffect, useState, useSyncExternalStore } from 'react'
import { PluginBoundary } from '@/app/host/PluginBoundary'
import { useReducedMotion } from '@/app/theme'
import { cachedUiPref, refreshUiPrefs, useUiPref } from '@/app/ui-pref'
import { useWelcomed } from '@/modules/settings/welcomed'
import { SCENE_SECONDS } from './display'
import type { HolidayId } from './holidays'
import './snow/snow.css'
import { useHoliday } from './use-holiday'

/** Lets the page under it render first, so the animation isn't spent on a loading screen. */
const START_DELAY_MS = 600

const SEEN_KEY = 'academics.holiday_seen'

/** The scenes load only once an animation is due. */
const loadLayer = () => import('./moment-layer').then((layer) => layer.default)

/** An animation under way, with the code that draws it: there before it starts. */
type Playing = { id: HolidayId; Layer: ComponentType<{ id: HolidayId }> }

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/** Whether the tab or window can be seen: a hidden one draws no frames. */
const useVisible = () =>
  useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible')

/**
 * What a holiday does to the content area (M02 §5.8). `playing`: the short animation of the first
 * time the app is seen that day, once per Program and day, never with reduced motion. It waits
 * for the window to be visible and for the tour and "What's new" to be closed. If its code can't
 * be loaded nothing plays that day, unless the app is opened again. `snow`: over Christmas the board's
 * cards carry snow (`snow/snow.css`), piling up during that animation and lying there the rest of
 * the day.
 */
export function useHolidayMoment(programId: string): {
  playing: Playing | null
  snow: 'falling' | 'lying' | undefined
} {
  const queryClient = useQueryClient()
  const holiday = useHoliday(programId)
  const skip = useReducedMotion()
  const visible = useVisible()
  const welcomed = useWelcomed()
  const id = holiday?.id
  const key = holiday ? `${holiday.date}:${holiday.id}` : ''
  const [seen, setSeen, loaded] = useUiPref(SEEN_KEY, '', { scope: programId })
  const [playing, setPlaying] = useState<Playing | null>(null)
  /** The day whose animation could not be loaded: only that one is given up. */
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const failed = failedKey === key
  const due = !skip && !failed && seen !== key
  const start = due && loaded && visible && welcomed

  useEffect(() => {
    if (!start || !id) return
    let cancelled = false
    const timer = setTimeout(() => {
      const seenKey = `${SEEN_KEY}.${programId}`
      // Another window or device may have played it since this one read the value.
      Promise.all([loadLayer(), refreshUiPrefs(queryClient, [seenKey])]).then(
        ([Layer]) => {
          if (cancelled || cachedUiPref(queryClient, seenKey) === key) return
          setPlaying({ id, Layer })
          setSeen(key)
        },
        () => {
          if (!cancelled) setFailedKey(key)
        },
      )
    }, START_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [start, id, key, programId, queryClient, setSeen])

  useEffect(() => {
    if (!playing) return
    const stop = setTimeout(() => setPlaying(null), SCENE_SECONDS * 1000)
    return () => clearTimeout(stop)
  }, [playing])

  const shown = holiday && !skip ? playing : null
  const christmas = id === 'christmas' || id === 'christmas_eve'
  // None while it still has to fall, or may have to: it would be there, vanish and pile up.
  const settled = skip || failed || (loaded && !due)
  return {
    playing: shown,
    snow: !christmas ? undefined : shown ? 'falling' : settled ? 'lying' : undefined,
  }
}

/** The animation over the top of the content area; never takes clicks. The parent is `relative`. */
export function HolidayMoment({ playing }: { playing: Playing | null }) {
  if (!playing) return null
  const { id, Layer } = playing
  return (
    <PluginBoundary silent>
      <Layer id={id} />
    </PluginBoundary>
  )
}
