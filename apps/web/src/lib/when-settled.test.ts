import { afterEach, expect, test, vi } from 'vitest'
import { whenSettled } from './when-settled'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test.each([
  [false, 1],
  [true, 0],
])('with Save-Data %s a preload runs %i times', (saveData, runs) => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { connection: { saveData } })
  const task = vi.fn<() => void>()
  whenSettled(task)
  vi.advanceTimersByTime(60_000)
  expect(task).toHaveBeenCalledTimes(runs)
})
