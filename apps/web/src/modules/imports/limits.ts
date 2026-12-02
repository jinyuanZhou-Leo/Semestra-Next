import {
  ImportAssessmentFieldsSchema,
  ImportCategoryFieldsSchema,
  ImportClassChangeFieldsSchema,
  ImportCourseFieldsSchema,
  ImportEventFieldsSchema,
  ImportMeetingFieldsSchema,
  ImportTaskFieldsSchema,
} from '@semestra/api-client/schemas'
import type { ItemType } from './types'

// The API's own limits for each item type's fields (its OpenAPI schema), so a field in the review
// never takes more than a save accepts.
const SCHEMAS: Partial<Record<ItemType, { properties: Record<string, object> }>> = {
  course: ImportCourseFieldsSchema,
  meeting: ImportMeetingFieldsSchema,
  event: ImportEventFieldsSchema,
  category: ImportCategoryFieldsSchema,
  assessment: ImportAssessmentFieldsSchema,
  task: ImportTaskFieldsSchema,
  class_change: ImportClassChangeFieldsSchema,
}

/** How long a text field of an item of this type can be, when the API says. */
export function maxLengthOf(type: ItemType, field: string): number | undefined {
  const property = SCHEMAS[type]?.properties[field]
  if (!property) return undefined
  const options = 'anyOf' in property && Array.isArray(property.anyOf) ? property.anyOf : [property]
  for (const option of options as object[]) {
    if ('maxLength' in option && typeof option.maxLength === 'number') return option.maxLength
  }
  return undefined
}
