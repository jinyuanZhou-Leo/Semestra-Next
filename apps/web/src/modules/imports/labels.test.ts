import { expect, test } from 'vitest'
import { meetingNames } from './labels'

test("a class time is named by its section, with its type only where the section doesn't say it", () => {
  expect(meetingNames({ type_code: 'LEC', section_code: 'LEC0101' })).toEqual(['section_code'])
  expect(meetingNames({ type_code: 'LEC', section_code: '0101' })).toEqual([
    'type_code',
    'section_code',
  ])
  expect(meetingNames({ type_code: 'OH', section_code: '' })).toEqual(['type_code'])
  expect(meetingNames({})).toEqual(['section_code'])
})
