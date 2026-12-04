import { YearLongCourseCodeSchema } from '@semestra/api-client/schemas'

// The API's own full-year course code rule (MAT137Y1), so a course typed here is year-long by the
// same rule as one read from the LMS, a calendar file or a syllabus (M02 §2).
const YEAR_LONG_CODE = new RegExp(YearLongCourseCodeSchema.properties.code.pattern)

/** Whether a course code is a full-year one; spaces, hyphens and case do not matter. */
export function isYearLongCode(code: string): boolean {
  return YEAR_LONG_CODE.test(code.toUpperCase().replace(/[\s-]/g, ''))
}
