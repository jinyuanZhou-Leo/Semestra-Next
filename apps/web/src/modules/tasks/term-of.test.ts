import { expect, test } from 'vitest'
import { termsOfTask } from './term-of'

// The same cases as the backend's TermPlan.of (tasks/tests, rules.py).
const terms = [
  { id: 'fall', start_date: '2025-09-04', end_date: '2025-12-20' },
  { id: 'winter', start_date: '2026-01-06', end_date: '2026-04-30' },
]
const courses = [
  { id: 'a', term_ids: ['winter'] },
  { id: 'year', term_ids: ['fall', 'winter'] },
  { id: 'none', term_ids: [] },
]
const of = (course_id: string | null, due_date: string | null) =>
  termsOfTask({ course_id, due_date }, terms, courses)

test('a task without a course belongs to the term its due date falls in', () => {
  expect(of(null, '2026-01-10')).toEqual(['winter'])
  expect(of(null, '2025-12-20')).toEqual(['fall'])
})

test('without a course, undated, in a gap or outside every term, it belongs to none', () => {
  expect(of(null, null)).toEqual([])
  expect(of(null, '2025-12-25')).toEqual([])
  expect(of(null, '2025-01-01')).toEqual([])
  expect(of(null, '2027-01-01')).toEqual([])
})

test('a task of a course belongs to the course term whatever the due date', () => {
  expect(of('a', '2025-10-01')).toEqual(['winter'])
  expect(of('a', null)).toEqual(['winter'])
  expect(of('none', '2026-01-10')).toEqual([])
})

test('a full-year course: the latest term started by the due date, the first when earlier, all when undated', () => {
  expect(of('year', '2025-10-01')).toEqual(['fall'])
  expect(of('year', '2025-12-25')).toEqual(['fall'])
  expect(of('year', '2026-02-01')).toEqual(['winter'])
  expect(of('year', '2025-01-01')).toEqual(['fall'])
  expect(of('year', null)).toEqual(['fall', 'winter'])
})
