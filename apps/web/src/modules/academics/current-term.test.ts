import type { Term } from '@semestra/api-client'
import { expect, test } from 'vitest'
import { termByDate, termsByPhase } from './current-term'

const term = (id: string, start_date: string, is_current = false) =>
  ({ id, start_date, is_current }) as Term

test('the term the server marks current wins', () => {
  const terms = [term('a', '2025-09-01'), term('b', '2026-01-05', true), term('c', '2026-09-01')]
  expect(termByDate(terms, '2026-02-01')?.id).toBe('b')
})

test('between terms the next one to start is current, else the one that ended last', () => {
  const terms = [term('c', '2026-09-01'), term('a', '2025-09-01'), term('b', '2026-01-05')]
  expect(termByDate(terms, '2026-07-01')?.id).toBe('c')
  expect(termByDate(terms, '2026-12-31')?.id).toBe('c')
  expect(termByDate(terms.slice(1), '2026-07-01')?.id).toBe('b')
})

test('no terms, no current term', () => {
  expect(termByDate([], '2026-07-01')).toBeUndefined()
  expect(termByDate(undefined, '2026-07-01')).toBeUndefined()
})

test("terms are grouped on the Program's day, and the term marked current is always running", () => {
  const spring = { id: 'spring', start_date: '2026-01-06', end_date: '2026-04-30' } as Term
  const fall = { id: 'fall', start_date: '2025-09-04', end_date: '2025-12-20' } as Term
  const phases = (today: string, terms: Term[] = [spring, fall]) =>
    termsByPhase(terms, today).map((g) => [g.phase, g.terms.map((t) => t.id)])
  // The evening before in a browser west of the Program is already the first day there.
  expect(phases('2026-01-05')).toEqual([
    ['upcoming', ['spring']],
    ['ended', ['fall']],
  ])
  expect(phases('2026-01-06')).toEqual([
    ['ongoing', ['spring']],
    ['ended', ['fall']],
  ])
  // A term the server marks current is running, whatever its dates say.
  expect(phases('2026-01-05', [{ ...spring, is_current: true }, fall])).toEqual([
    ['ongoing', ['spring']],
    ['ended', ['fall']],
  ])
})
