import { expect, test } from 'vitest'
import { todayIn, wall, wallNow } from './time'

// 2026-03-01T23:30Z is already the next morning in Tokyo and still the evening in Los Angeles.
const INSTANT = Date.UTC(2026, 2, 1, 23, 30, 0)

test('the Program wall clock is read in its own zone whatever the browser zone is', () => {
  expect(wall(wallNow('Asia/Tokyo', INSTANT))).toBe('2026-03-02T08:30:00')
  expect(wall(wallNow('America/Los_Angeles', INSTANT))).toBe('2026-03-01T15:30:00')
})

test("today is the Program's day, not the browser's", () => {
  expect(todayIn('Asia/Tokyo', INSTANT)).toBe('2026-03-02')
  expect(todayIn('America/Los_Angeles', INSTANT)).toBe('2026-03-01')
})
