import { expect, test } from 'vitest'
import { progressOf } from './status'

// M09 table 3b row 4: work handed in off the platform is still to do until its due date, so one
// with no due date (nothing ever ends it) stays to do, as the gradebook files it.
test('work handed in off the platform stays to do until its due date has passed', () => {
  expect(progressOf('offline', 'upcoming')).toBe('todo')
  expect(progressOf('offline', 'none')).toBe('todo')
  expect(progressOf('offline', 'past')).toBe('awaiting')
})
