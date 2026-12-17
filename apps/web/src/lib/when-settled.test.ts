import { afterEach, expect, test, vi } from 'vitest'
import { whenIdle, whenIdleToRender, whenSettled } from './when-settled'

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

test.each([false, true])('whenIdleToRender runs rendering with Save-Data %s', (saveData) => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { connection: { saveData } })
  const task = vi.fn<() => void>()
  whenIdleToRender(task)
  vi.advanceTimersByTime(60_000)
  expect(task).toHaveBeenCalledTimes(1)
})

test('whenIdleToRender without requestIdleCallback runs later, not at once, and can be cancelled', () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestIdleCallback', undefined)
  const task = vi.fn<() => void>()
  whenIdleToRender(task)
  expect(task).not.toHaveBeenCalled()
  vi.advanceTimersByTime(100)
  expect(task).toHaveBeenCalledTimes(1)
  const cancelled = vi.fn<() => void>()
  whenIdleToRender(cancelled)()
  vi.advanceTimersByTime(100)
  expect(cancelled).not.toHaveBeenCalled()
})
