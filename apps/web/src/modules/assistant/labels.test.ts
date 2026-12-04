import { expect, test } from 'vitest'
import { fieldLabel, fieldValueText, shownText } from './labels'

test('a fixed value reads in its words, one without words as is', () => {
  expect(fieldValueText('decision', 'accept')).toBe('Keep')
  expect(fieldValueText('priority', 'high')).toBe('!!!')
  expect(shownText({ k: 'word', key: 'assistant_value_type_unknown', v: 'unknown' })).toBe(
    'unknown',
  )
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
