import { expect, test } from 'vitest'
import { fieldLabel, shownText } from './labels'

test('a fixed value reads in the words the server names, one without words as is', () => {
  expect(shownText({ k: 'word', key: 'tasks_priority_mark_high', v: 'high' })).toBe('!!!')
  expect(shownText({ k: 'word', key: 'imports_type_unknown', v: 'unknown' })).toBe('unknown')
})

test('a repeat reads as the tasks page words it', () => {
  expect(
    shownText({
      k: 'repeat',
      key: 'tasks_repeat_every_weeks',
      count: 2,
      on: 'tasks_repeat_on',
      weekdays: [1, 3],
      until: '2026-12-31',
    }),
  ).toBe('Every 2 weeks on Mon, Wed, until Dec 31, 2026')
})

test('dates read in the UI format, ranges as one range', () => {
  expect(shownText({ k: 'date', v: '2026-09-07' })).toBe('Sep 7, 2026')
  // Intl puts thin spaces around the dash.
  expect(
    shownText({
      k: 'record',
      name: 'Fall 2026',
      parts: [{ v: { k: 'dates', from: '2026-09-07', to: '2026-12-31' } }],
      lists: [],
    }),
  ).toMatch(/^Fall 2026 · Sep 7\s–\sDec 31, 2026$/u)
})

test('common arguments have names', () => {
  expect(fieldLabel('query')).toBe('Search')
})
