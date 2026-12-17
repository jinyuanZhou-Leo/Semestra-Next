import { afterEach, expect, test, vi } from 'vitest'
import { whenIdle, whenSettled } from './when-settled'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// Both ways into an idle preload skip it with Save-Data on (the settings dialog preloads its
// other groups through `whenIdle` directly).
test.each([
  ['whenSettled', false, 1, whenSettled],
  ['whenSettled', true, 0, whenSettled],
  ['whenIdle', false, 1, whenIdle],
  ['whenIdle', true, 0, whenIdle],
])('%s with Save-Data %s runs a preload %i times', (_name, saveData, runs, schedule) => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { connection: { saveData } })
  const task = vi.fn<() => void>()
  schedule(task)
  vi.advanceTimersByTime(60_000)
  expect(task).toHaveBeenCalledTimes(runs)
})
