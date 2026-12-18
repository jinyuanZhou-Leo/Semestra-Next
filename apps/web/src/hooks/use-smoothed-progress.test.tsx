import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useSmoothedProgress } from './use-smoothed-progress'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('catches up with real progress and creeps while it stalls', () => {
  const { result, rerender } = renderHook(({ p, running }) => useSmoothedProgress(p, running), {
    initialProps: { p: 0, running: true },
  })
  rerender({ p: 50, running: true })
  act(() => vi.advanceTimersByTime(3_000))
  expect(result.current).toBeGreaterThan(49)
  expect(result.current).toBeLessThan(51)
  act(() => vi.advanceTimersByTime(30_000))
  const after33s = result.current
  expect(after33s).toBeGreaterThan(55)
  expect(after33s).toBeLessThan(60)
  // Still moving a minute later: a single long model call does not look frozen.
  act(() => vi.advanceTimersByTime(60_000))
  expect(result.current).toBeGreaterThan(after33s)
  expect(result.current).toBeLessThan(60)

  // The real value overtakes the bar without it ever going back.
  rerender({ p: 70, running: true })
  const seen: number[] = []
  for (let i = 0; i < 40; i++) {
    act(() => vi.advanceTimersByTime(100))
    seen.push(result.current)
  }
  expect(seen.every((value, i) => i === 0 || value >= seen[i - 1]!)).toBe(true)
  expect(seen[0]).toBeGreaterThanOrEqual(after33s)
  expect(seen.at(-1)).toBeGreaterThanOrEqual(70)

  rerender({ p: 10, running: true }) // a new task: no creeping down from 55
  expect(result.current).toBe(10)
  rerender({ p: 10, running: false })
  expect(result.current).toBe(10)
})

test('a new task restarts from its own value even when the old bar was only a little ahead', () => {
  const { result, rerender } = renderHook(({ p }) => useSmoothedProgress(p, true), {
    initialProps: { p: 12 },
  })
  act(() => vi.advanceTimersByTime(60_000))
  expect(result.current).toBeGreaterThan(12)
  // Real progress drops by less than the creep budget: still a new task, not a creep to keep.
  rerender({ p: 8 })
  expect(result.current).toBe(8)
})

test('a new task starting at the same real value as the last one does not keep the old bar ahead', () => {
  const { result, rerender } = renderHook(({ p, running }) => useSmoothedProgress(p, running), {
    initialProps: { p: 10, running: true },
  })
  act(() => vi.advanceTimersByTime(60_000))
  expect(result.current).toBeGreaterThan(10)
  rerender({ p: 10, running: false })
  rerender({ p: 10, running: true })
  expect(result.current).toBe(10)
})
