import { useEffect, useState } from 'react'
import { useReducedMotion } from '@/app/theme'
import { clampProgress, smoothedProgressTarget } from '@/lib/smoothed-progress'

const PROGRESS_TICK_MS = 100
const PROGRESS_CATCH_UP_RATIO = 0.2
const PROGRESS_MIN_CATCH_UP_STEP = 0.2

/** The progress to display while `running`: catches up smoothly and creeps during stalls. */
export function useSmoothedProgress(actualProgress: number, running: boolean): number {
  const actual = clampProgress(actualProgress)
  const reduced = useReducedMotion()
  const animate = running && !reduced
  const [displayProgress, setDisplayProgress] = useState(actual)
  const [lastActual, setLastActual] = useState(actual)
  const [wasRunning, setWasRunning] = useState(running)

  // A new run starting (not running → running) starts from the real value, even when it equals the
  // last run's: the bar that crept ahead of the old task is not the new task's.
  if (running !== wasRunning) {
    setWasRunning(running)
    if (running) setDisplayProgress(actual)
  }

  // The real value going backwards means a new task (progress only ever grows within one), so the
  // bar restarts from it instead of creeping down. Compared with the last real value, not with
  // what is shown, so the creep budget does not decide when this happens.
  if (actual !== lastActual) {
    setLastActual(actual)
    if (actual < lastActual) setDisplayProgress(actual)
  }

  useEffect(() => {
    if (!animate) return
    const progressChangedAt = Date.now()
    const timer = window.setInterval(() => {
      setDisplayProgress((current) => {
        if (current < actual) {
          const step = Math.max(
            PROGRESS_MIN_CATCH_UP_STEP,
            (actual - current) * PROGRESS_CATCH_UP_RATIO,
          )
          return Math.min(actual, current + step)
        }
        return Math.max(current, smoothedProgressTarget(actual, Date.now() - progressChangedAt))
      })
    }, PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [actual, animate])

  if (!animate) return actual
  return actual < lastActual ? actual : displayProgress
}
