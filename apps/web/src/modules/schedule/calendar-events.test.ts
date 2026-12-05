import type { Occurrence, Term } from '@semestra/api-client'
import { describe, expect, test } from 'vitest'
import { toCalendarEvents } from './calendar-events'

const base = {
  show: true,
  hidden: { courses: [], typeCodes: [] },
  showCancelled: true,
  view: 'week' as const,
  timezone: 'UTC',
  timeFormat: new Intl.DateTimeFormat('en', { timeStyle: 'short', timeZone: 'UTC' }),
  breaks: [] as Term['breaks'],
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

  test('breaks become background events that include their last day', () => {
    const breaks = [
      { id: 'b', name: 'Reading week', start_date: '2026-02-16', end_date: '2026-02-20' },
    ] as Term['breaks']
    expect(toCalendarEvents([], { ...base, breaks })).toMatchObject([
      { display: 'background', start: '2026-02-16', end: '2026-02-21' },
    ])
  })

  test('items are not shown until a source is wanted', () => {
    expect(toCalendarEvents([item({})], { ...base, show: false })).toEqual([])
  })
})
