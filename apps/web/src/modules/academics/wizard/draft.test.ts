import { expect, test } from 'vitest'
import { course, term } from '../test-data'
import {
  continuationCandidates,
  nextTermMonth,
  previousTerm,
  rowsProblems,
  suggestTermName,
} from './draft'
import { editRow } from './edit-row'

test('term names are suggested from the start date', () => {
  expect(suggestTermName('2026-09-08')).toBe('Fall 2026')
  expect(suggestTermName('2027-01-06')).toBe('Winter 2027')
  expect(suggestTermName('2027-02-20')).toBe('Spring 2027')
  expect(suggestTermName('2027-05-10')).toBe('Summer 2027')
  expect(suggestTermName('')).toBe('')
})

test('a suggested name follows how the term before it was named', () => {
  expect(suggestTermName('2027-01-06', { name: 'Fall term' })).toBe('Winter term')
  expect(suggestTermName('2026-09-08', { name: 'Winter 2026' })).toBe('Fall 2026')
  expect(suggestTermName('2027-01-06', { name: '2026 秋季' })).toBe('2027 冬季')
  expect(suggestTermName('2027-01-06', { name: '2026 秋季学期' })).toBe('2027 冬季学期')
  expect(suggestTermName('2026-09-08', { name: 'Autumn 2025' })).toBe('Autumn 2026')
  expect(suggestTermName('2026-09-08', { name: 'SPRING 2026' })).toBe('FALL 2026')
  // No season in it: the app's own name.
  expect(suggestTermName('2026-09-08', { name: 'Term A' })).toBe('Fall 2026')
})

test('a suggested name another term already has gets the year', () => {
  expect(suggestTermName('2027-01-06', { name: 'Fall term' }, ['Winter term', 'Fall term'])).toBe(
    'Winter term 2027',
  )
})

test('the term a new one follows, and the month its calendar opens on', () => {
  const terms = [
    { start_date: '2026-01-06', end_date: '2026-04-30', name: 'a' },
    { start_date: '2025-09-04', end_date: '2025-12-20', name: 'b' },
  ]
  expect(previousTerm(terms, '2026-09-08')?.name).toBe('a')
  expect(previousTerm(terms, '2025-01-01')?.name).toBe('a')
  expect(nextTermMonth(terms)).toBe('2026-05-01')
  expect(nextTermMonth([{ end_date: '2026-12-20' }])).toBe('2027-01-01')
  expect(nextTermMonth([])).toBeUndefined()
})

test('row problems name the rows: by code, else by position', () => {
  const row = (code: string, title: string, credits = '') => ({
    key: code + title,
    code,
    title,
    credits,
    yearLong: false,
  })
  expect(
    rowsProblems(
      [row('ECE302', ''), row('', '', ''), row('', '', '7'), row('MAT1', 'Calc', '200')],
      1,
    ),
  ).toEqual(['Course title missing: ECE302, row 4', 'Credits must be between 0 and 100: MAT1'])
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
