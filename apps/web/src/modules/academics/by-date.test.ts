import type { CalendarInfo, Term } from '@semestra/api-client'
import { expect, test } from 'vitest'
import { termsOn, weeksOn } from './by-date'

const term = (id: string, start_date: string, end_date: string, more: Partial<Term> = {}) =>
  ({
    id,
    start_date,
    end_date,
    breaks: [],
    is_current: false,
    this_week: null,
    ...more,
  }) as unknown as Term

const week = (start_date: string, end_date: string, number: number | null) => ({
  start_date,
  end_date,
  number,
  break_info: null,
})

test('the current term is the one running, else the next to start, else the last to end', () => {
  const terms = [
    term('fall', '2025-09-01', '2025-12-20', { is_current: true }),
    term('winter', '2026-01-05', '2026-04-30'),
    term('next', '2026-09-01', '2026-12-20'),
  ]
  const current = (today: string) =>
    termsOn({ items: terms }, today)
      .items.filter((t) => t.is_current)
      .map((t) => t.id)
  expect(current('2025-12-20')).toEqual(['fall'])
  expect(current('2025-12-25')).toEqual(['winter'])
  expect(current('2026-02-01')).toEqual(['winter'])
  expect(current('2027-01-01')).toEqual(['next'])
  expect(termsOn({ items: [] }, '2026-01-01').items).toEqual([])
})

test("a term's week counts on from the copy's, and is left out when a break may not count", () => {
  const readingWeek = { id: 'b', name: 'Reading', start_date: '2026-02-16', end_date: '2026-02-20' }
  const winter = term('winter', '2026-01-05', '2026-04-30', {
    this_week: week('2026-01-19', '2026-01-25', 3),
    breaks: [readingWeek],
  })
  const on = (today: string) => termsOn({ items: [winter] }, today).items[0]!.this_week
  expect(on('2026-01-25')).toEqual(week('2026-01-19', '2026-01-25', 3))
  expect(on('2026-01-26')).toEqual(week('2026-01-26', '2026-02-01', 4))
  expect(on('2026-02-17')).toBeNull()
  expect(on('2026-02-23')).toBeNull()
  expect(on('2026-05-01')).toBeNull()
})

test("a term's weeks point at the one today is in", () => {
  const info = {
    weeks: [week('2026-01-05', '2026-01-11', 1), week('2026-01-12', '2026-01-18', 2)],
    today: '2026-01-11',
    today_week: 0,
  } as unknown as CalendarInfo
  expect(weeksOn(info, '2026-01-12')).toMatchObject({ today: '2026-01-12', today_week: 1 })
  expect(weeksOn(info, '2026-01-19')).toMatchObject({ today_week: null })
})
