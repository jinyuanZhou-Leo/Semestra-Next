import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useTodayIn } from './time'

afterEach(() => vi.useRealTimers())

test('every reader of the day moves on at midnight, from one shared interval', () => {
  // 23:59:50 on 11 January in Toronto.
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval'],
    now: Date.parse('2026-01-12T04:59:50Z'),
  })
  const setInterval = vi.spyOn(window, 'setInterval')
  const clearInterval = vi.spyOn(window, 'clearInterval')
  const first = renderHook(() => useTodayIn('America/Toronto'))
  const second = renderHook(() => useTodayIn('America/Toronto'))
  const tokyo = renderHook(() => useTodayIn('Asia/Tokyo'))
  const unknown = renderHook(() => useTodayIn(undefined))
  expect(setInterval).toHaveBeenCalledTimes(1)
  expect([first, second, tokyo, unknown].map((h) => h.result.current)).toEqual([
    '2026-01-11',
    '2026-01-11',
    '2026-01-12',
    '',
  ])

  act(() => {
    vi.advanceTimersByTime(30_000)
  })
  expect([first, second, tokyo].map((h) => h.result.current)).toEqual([
    '2026-01-12',
    '2026-01-12',
    '2026-01-12',
  ])

  for (const hook of [first, second, tokyo, unknown]) hook.unmount()
  expect(clearInterval).toHaveBeenCalledTimes(1)
})
