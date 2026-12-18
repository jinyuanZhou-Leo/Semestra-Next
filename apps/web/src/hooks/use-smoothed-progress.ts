import { useEffect, useState } from 'react'
import { useReducedMotion } from '@/app/theme'
import { clampProgress, creepBudget, smoothedProgressTarget } from '@/lib/smoothed-progress'

const PROGRESS_TICK_MS = 100
const PROGRESS_CATCH_UP_RATIO = 0.2
const PROGRESS_MIN_CATCH_UP_STEP = 0.2

/** The progress to display while `running`: catches up smoothly and creeps during stalls. */
export function useSmoothedProgress(
  actualProgress: number,
  running: boolean,
  /** Where the running stage ends, when known; else the bar creeps a fixed amount. */
  stageEnd?: number,
): number {
  const actual = clampProgress(actualProgress)
  const reduced = useReducedMotion()
  const animate = running && !reduced
  const budget = creepBudget(actual, stageEnd)
  const [displayProgress, setDisplayProgress] = useState(actual)

  useEffect(() => {
    if (!animate) return
    const progressChangedAt = Date.now()
    const timer = window.setInterval(() => {
      setDisplayProgress((current) => {
        // A large backwards jump means a new task, not a progress update.
        if (current - actual > budget) return actual
        if (current < actual) {
          const step = Math.max(
            PROGRESS_MIN_CATCH_UP_STEP,
            (actual - current) * PROGRESS_CATCH_UP_RATIO,
          )
          return Math.min(actual, current + step)
        }
        return Math.max(
          current,
          smoothedProgressTarget(actual, Date.now() - progressChangedAt, stageEnd),
        )
      })
    }, PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [actual, animate, stageEnd, budget])

  if (!animate || displayProgress - actual > budget) return actual
  return displayProgress
}
