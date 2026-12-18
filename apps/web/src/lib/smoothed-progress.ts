/**
 * Displayed progress for long tasks (M00 §4.7.1, migrated from bid-analysis-agent). When the
 * backend has not reported for a while the bar keeps creeping so it never looks frozen: a single
 * model call can take a minute with no report in between. The creep slows down but never stops
 * (it approaches its budget the way a charging capacitor approaches its voltage), never goes past
 * the ceiling, never past the end of the stage when that is known, and the real value takes over
 * as soon as it is ahead.
 */

const PROGRESS_STALL_DELAY_MS = 2_000
/** Time constant of the creep: about 63% of the budget after this long. */
const PROGRESS_CREEP_TAU_MS = 30_000
/** How far ahead of the real value the bar may get when the stage's end is not known. */
export const PROGRESS_CREEP_BUDGET = 15
const PROGRESS_CREEP_CEILING = 95

export function clampProgress(progress: number) {
  return Math.max(0, Math.min(100, progress))
}

/**
 * How far past `actualProgress` the bar may creep: the room left in the stage that is running
 * (`stageEnd`, the progress where it ends) when that is known, else a fixed budget; never past the
 * ceiling.
 */
export function creepBudget(actualProgress: number, stageEnd?: number): number {
  const actual = clampProgress(actualProgress)
  const end = Math.min(PROGRESS_CREEP_CEILING, stageEnd ?? actual + PROGRESS_CREEP_BUDGET)
  return Math.max(0, end - actual)
}

export function smoothedProgressTarget(
  actualProgress: number,
  stalledForMs: number,
  stageEnd?: number,
) {
  const actual = clampProgress(actualProgress)
  if (stalledForMs <= PROGRESS_STALL_DELAY_MS) return actual
  const budget = creepBudget(actual, stageEnd)
  const creep =
    budget * (1 - Math.exp(-(stalledForMs - PROGRESS_STALL_DELAY_MS) / PROGRESS_CREEP_TAU_MS))
  return actual + creep
}
