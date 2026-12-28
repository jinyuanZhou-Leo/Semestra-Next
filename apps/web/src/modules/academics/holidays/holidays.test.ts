import { describe, expect, it } from 'vitest'
import { holidayOn } from './holidays'

const term = { start_date: '2027-01-11', end_date: '2027-04-30' }

describe('holidayOn', () => {
  it('finds the lunar festivals around the Spring Festival', () => {
    expect(holidayOn('2027-02-05', [])).toBe('spring_eve')
    expect(holidayOn('2027-02-06', [])).toBe('spring')
    expect(holidayOn('2027-02-20', [])).toBe('lantern')
    expect(holidayOn('2027-09-15', [])).toBe('mid_autumn')
  })

  it('puts Thanksgiving on the second Monday of October', () => {
    expect(holidayOn('2027-10-11', [])).toBe('thanksgiving')
    expect(holidayOn('2026-10-12', [])).toBe('thanksgiving')
    expect(holidayOn('2026-10-05', [])).toBeNull()
  })

  it('keeps Christmas up from its eve until New Year takes over', () => {
    expect(holidayOn('2026-12-23', [])).toBeNull()
    expect(holidayOn('2026-12-24', [])).toBe('christmas_eve')
    for (const day of [25, 26, 27, 28, 29, 30]) {
      expect(holidayOn(`2026-12-${day}`, [])).toBe('christmas')
    }
    expect(holidayOn('2026-12-31', [])).toBe('new_year_eve')
  })

  it('marks the first and last day of a term, after holidays', () => {
    expect(holidayOn('2027-01-11', [term])).toBe('term_start')
    expect(holidayOn('2027-04-30', [term])).toBe('term_end')
    expect(holidayOn('2027-01-01', [{ start_date: '2027-01-01', end_date: '2027-04-30' }])).toBe(
      'new_year',
    )
    expect(holidayOn('2027-03-03', [term])).toBeNull()
  })
})
