import { expect, test } from 'vitest'
import { PROGRESS_CREEP_BUDGET, smoothedProgressTarget } from './smoothed-progress'

test('holds the real value until progress stalls', () => {
  expect(smoothedProgressTarget(40, 0)).toBe(40)
  expect(smoothedProgressTarget(40, 2_000)).toBe(40)
  expect(smoothedProgressTarget(97, 60_000)).toBe(97)
  expect(smoothedProgressTarget(140, 0)).toBe(100)
})

test('keeps creeping through a minute-long model call, without a fixed stopping time', () => {
  const at = (seconds: number) => smoothedProgressTarget(40, seconds * 1_000)
  // Still moving at 60 s and at 120 s, which the old 20 s creep was not.
  expect(at(60)).toBeGreaterThan(at(50))
  expect(at(120)).toBeGreaterThan(at(60))
  // ... without getting past the budget.
  expect(at(600)).toBeLessThan(40 + PROGRESS_CREEP_BUDGET)
})

test('only ever goes forward as the stall lasts', () => {
  let last = 0
  for (let ms = 0; ms <= 300_000; ms += 500) {
    const now = smoothedProgressTarget(30, ms)
    expect(now).toBeGreaterThanOrEqual(last)
    last = now
  }
})

test('stays under 95', () => {
  expect(smoothedProgressTarget(90, 600_000)).toBeLessThan(95)
  expect(smoothedProgressTarget(95, 600_000)).toBe(95)
})
