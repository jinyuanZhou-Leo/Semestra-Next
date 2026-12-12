import { expect, test } from 'vitest'
import { progressOf } from './status'

test('work handed in off the platform is to do until its due date passes, and with no due date', () => {
  expect(progressOf('offline', 'upcoming')).toBe('todo')
  expect(progressOf('offline', 'none')).toBe('todo')
  expect(progressOf('offline', 'past')).toBe('awaiting')
  expect(progressOf('offline', 'overdue')).toBe('awaiting')
})
