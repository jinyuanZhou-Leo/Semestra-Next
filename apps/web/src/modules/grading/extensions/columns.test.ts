import type { Course } from '@semestra/api-client'
import { expect, test } from 'vitest'
import { courseColumns } from './columns'

const gpa = courseColumns.find((c) => c.id === 'grading.gpa')
const course = { id: 'c1' } as Course
const data = (hide: boolean) => ({
  hide_grades: hide,
  max_points: 4,
  items: [{ course_id: 'c1', points: 4 }],
})

test('GPA ordering and threshold filters work on the numbers when GPA is shown', () => {
  expect(gpa?.sortValue?.(course, data(false))).toBe(4)
  expect(gpa?.filter?.every((f) => f.test(course, data(false)))).toBe(true)
})

test('hidden GPA is not sortable and matches no threshold filter', () => {
  expect(gpa?.canSort?.(data(false))).toBe(true)
  expect(gpa?.canSort?.(data(true))).toBe(false)
  expect(gpa?.filter?.some((f) => f.test(course, data(true)))).toBe(false)
})

test('the GPA filter buttons are not offered while GPA is hidden', () => {
  expect(gpa?.filter?.every((f) => f.available?.(data(false)))).toBe(true)
  expect(gpa?.filter?.some((f) => f.available?.(data(true)))).toBe(false)
})

test("the GPA filters are named in the Program's own scale", () => {
  const labels = (max: number) =>
    gpa?.filter?.map((f) => f.label({ ...data(false), max_points: max }))
  expect(labels(4)).toEqual(['Max 4.00', '3.50 or above', '3.00 or above'])
  expect(labels(5)).toEqual(['Max 5.00', '4.38 or above', '3.75 or above'])
})
