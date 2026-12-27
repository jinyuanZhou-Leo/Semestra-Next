import type { SettingsSearchRow } from '@/app/extensions'
import { m } from '@/paraglide/messages'

// The rows settings search finds in this module's sections (M11 §5.2); each is the `searchId` of
// the row with the same name in the section.

export const programBasics: readonly SettingsSearchRow[] = [
  { id: 'name', label: m.academics_program_name },
  { id: 'institution', label: m.academics_program_institution },
  {
    id: 'timezone',
    label: m.academics_program_timezone,
  },
  {
    id: 'default-credits',
    label: m.academics_program_default_credits,
  },
  {
    id: 'credit-requirement',
    label: m.academics_program_credit_requirement,
  },
]

export const termBasics: readonly SettingsSearchRow[] = [
  { id: 'name', label: m.academics_term_name },
  { id: 'dates', label: m.academics_term_dates },
  {
    id: 'count-break-weeks',
    label: m.academics_term_count_break_weeks,
    description: m.academics_term_count_break_weeks_hint,
  },
  { id: 'breaks', label: m.academics_term_breaks },
]

export const courseBasics: readonly SettingsSearchRow[] = [
  { id: 'code', label: m.academics_course_code },
  { id: 'title', label: m.academics_course_title },
  { id: 'alias', label: m.academics_course_alias, description: m.academics_course_alias_hint },
  {
    id: 'subject',
    label: m.academics_course_subject,
  },
  { id: 'credits', label: m.academics_course_credits },
  { id: 'color', label: m.academics_course_color },
  { id: 'website', label: m.academics_course_website },
  { id: 'description', label: m.academics_course_description },
  { id: 'instructors', label: m.academics_course_instructors },
  { id: 'terms', label: m.academics_course_terms },
]

export const programDanger: readonly SettingsSearchRow[] = [
  { id: 'delete', label: m.academics_program_delete },
]

export const termDanger: readonly SettingsSearchRow[] = [
  {
    id: 'delete',
    label: m.academics_term_delete,
  },
]

export const courseDanger: readonly SettingsSearchRow[] = [
  {
    id: 'delete',
    label: m.academics_course_delete,
  },
]
