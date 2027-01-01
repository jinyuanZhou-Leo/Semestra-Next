import type { Occurrence, Term } from '@semestra/api-client'
import { describe, expect, test } from 'vitest'
import { shownHours, toCalendarEvents } from './calendar-events'

const base = {
  show: true,
  hidden: { courses: [], typeCodes: [] },
  showCancelled: true,
  view: 'week' as const,
  timezone: 'UTC',
  timeFormat: new Intl.DateTimeFormat('en', { timeStyle: 'short', timeZone: 'UTC' }),
  breaks: [] as Term['breaks'],
  weekStart: 1,
  showWeekends: true,
  sources: [],
}
const item = (over: Partial<Occurrence>) =>
  ({
    id: 'o1',
    title: 'Item',
    kind: 'event',
    source: 'schedule.events',
    start_at: '2026-01-13T14:00:00Z',
    end_at: '2026-01-13T15:00:00Z',
    ...over,
  }) as Occurrence

describe('toCalendarEvents', () => {
  test("a to-do is a point in the week view's all-day row, with its time kept for display", () => {
    const [event] = toCalendarEvents([item({ kind: 'task', all_day: false })], base)
    expect(event).toMatchObject({ start: '2026-01-13', allDay: true, end: undefined })
    expect(event?.extendedProps?.dueTime).toBeTruthy()
  })

  test('cancelled items are struck through, or dropped when they are hidden', () => {
    const cancelled = item({ status: 'cancelled' })
    expect(toCalendarEvents([cancelled], base)[0]?.className).toContain('line-through')
    expect(toCalendarEvents([cancelled], { ...base, showCancelled: false })).toEqual([])
  })

  test('a break is one background event per day, named on the first day of each week', () => {
    const breaks = [
      { id: 'b', name: 'Reading week', start_date: '2026-02-12', end_date: '2026-02-17' },
    ] as Term['breaks']
    // Thu 12 – Tue 17, weeks starting on Monday: named on Thu 12 and Mon 16.
    const events = toCalendarEvents([], { ...base, breaks })
    expect(events.map((e) => [e.start, e.extendedProps?.named])).toEqual([
      ['2026-02-12', true],
      ['2026-02-13', false],
      ['2026-02-14', false],
      ['2026-02-15', false],
      ['2026-02-16', true],
      ['2026-02-17', false],
    ])
    expect(events[5]).toMatchObject({ display: 'background', end: '2026-02-18' })
  })

  test('with weekends hidden a week is named on its first shown day', () => {
    const breaks = [
      { id: 'b', name: 'Reading week', start_date: '2026-02-12', end_date: '2026-02-17' },
    ] as Term['breaks']
    const named = toCalendarEvents([], { ...base, weekStart: 0, showWeekends: false, breaks })
      .filter((e) => e.extendedProps?.named)
      .map((e) => e.start)
    // Weeks start on Sunday: Mon 16 is the first shown day of the second week.
    expect(named).toEqual(['2026-02-12', '2026-02-16'])
  })

  test('items are not shown until a source is wanted', () => {
    expect(toCalendarEvents([item({})], { ...base, show: false })).toEqual([])
  })
})

describe('shownHours', () => {
  const hours = (events: Parameters<typeof shownHours>[0], weekends = true) =>
    shownHours(events, '08:00', '22:00', weekends)

  test('items within the hours shown leave them as they are', () => {
    expect(hours([{ start: '2026-01-13T09:00:00', end: '2026-01-13T22:00:00' }])).toEqual({
      from: '08:00',
      to: '22:00',
    })
  })

  test('one running past midnight needs the end of its day and the start of the next', () => {
    expect(hours([{ start: '2026-01-13T23:00:00', end: '2026-01-14T00:30:00' }])).toEqual({
      from: '00:00',
      to: '24:00',
    })
    expect(hours([{ start: '2026-01-13T23:00:00', end: '2026-01-14T00:00:00' }]).from).toBe('08:00')
  })

  test('a day that is not drawn widens nothing', () => {
    // 2026-01-17 is a Saturday.
    const saturday = [{ start: '2026-01-17T06:00:00', end: '2026-01-17T07:00:00' }]
    expect(hours(saturday, false).from).toBe('08:00')
    expect(hours(saturday).from).toBe('06:00')
  })
})
