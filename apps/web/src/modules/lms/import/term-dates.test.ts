import { expect, test } from 'vitest'
import { platformTermDates } from './term-dates'

const TORONTO = 'America/Toronto'
/** Midnight in Toronto in September (UTC−4), and the end of a day in December (UTC−5). */
const fall = { start_at: '2026-09-08T04:00:00Z', end_at: '2026-12-23T04:59:00Z' }
const winter = { start_at: '2027-01-11T05:00:00Z', end_at: '2027-05-01T03:59:00Z' }

test("the term running today, in the days of the Program's time zone", () => {
  expect(platformTermDates([winter, winter, fall], TORONTO, '2026-10-01')).toEqual({
    start: '2026-09-08',
    end: '2026-12-22',
  })
})

test('between terms, the next one', () => {
  const summer = { start_at: '2027-05-10T04:00:00Z', end_at: '2027-08-20T04:00:00Z' }
  expect(platformTermDates([fall, summer, summer, winter], TORONTO, '2026-12-28')).toEqual({
    start: '2027-01-11',
    end: '2027-04-30',
  })
})

test('the dates most courses share, not one that opened early', () => {
  const early = { ...fall, start_at: '2026-08-20T04:00:00Z' }
  expect(platformTermDates([early, fall, fall], TORONTO, '2026-10-01')?.start).toBe('2026-09-08')
})

test('no dates from courses without them, over already, or much longer than a term', () => {
  const none = { start_at: null, end_at: null }
  const open = { start_at: fall.start_at, end_at: null }
  const years = { start_at: '2024-09-01T04:00:00Z', end_at: '2030-06-30T04:00:00Z' }
  expect(platformTermDates([none, open, years], TORONTO, '2026-10-01')).toBeNull()
  expect(platformTermDates([fall], TORONTO, '2027-01-02')).toBeNull()
})
