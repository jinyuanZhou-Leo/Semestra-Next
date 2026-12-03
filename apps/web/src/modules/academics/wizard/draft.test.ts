import { expect, test } from 'vitest'
import { course, term } from '../test-data'
import { continuationCandidates, suggestTermName } from './draft'
import { editRow } from './edit-row'

test('term names are suggested from the start date', () => {
  expect(suggestTermName('2026-09-08')).toBe('Fall 2026')
  expect(suggestTermName('2027-01-06')).toBe('Winter 2027')
  expect(suggestTermName('2027-02-20')).toBe('Spring 2027')
  expect(suggestTermName('2027-05-10')).toBe('Summer 2027')
  expect(suggestTermName('')).toBe('')
})

const fall = term({ id: 'fall', start_date: '2025-09-04', end_date: '2025-12-20' })
const winter = term({ id: 'winter', start_date: '2026-01-06', end_date: '2026-04-30' })

test('year-long courses wait to be continued in any later term', () => {
  const waiting = course({ id: 'y', term_ids: ['fall'], end_term_id: 'fall', planned_terms: 2 })
  const finished = course({ id: 'f', term_ids: ['fall'], end_term_id: 'fall' })
  const later = course({ id: 'w', term_ids: ['winter'], end_term_id: 'winter', planned_terms: 2 })
  // A January term between Fall and Winter does not stop Fall's courses from continuing.
  expect(continuationCandidates([fall, winter], [waiting, finished, later], '2026-05-10')).toEqual([
    waiting,
    later,
  ])
  expect(continuationCandidates([fall, winter], [waiting, later], '2026-01-06')).toEqual([waiting])
  expect(continuationCandidates([], [waiting], '2026-01-06')).toEqual([])
})

test('a full-year code makes a typed course year-long until the user chooses', () => {
  const blank = { key: 'r', code: '', title: '', credits: '', yearLong: false }
  expect(editRow(blank, { code: 'mat137y1' }).yearLong).toBe(true)
  expect(editRow(blank, { code: 'MAT137H1' }).yearLong).toBe(false)
  const chosen = editRow(blank, { yearLong: false })
  expect(editRow(chosen, { code: 'MAT137Y1' }).yearLong).toBe(false)
})
