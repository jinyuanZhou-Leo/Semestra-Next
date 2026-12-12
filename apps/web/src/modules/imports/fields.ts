import type {
  AssessmentPatchDataSchema,
  CoursePatchDataSchema,
  EventPatchDataSchema,
  TaskPatchDataSchema,
} from '@semestra/api-client/schemas'
import { m } from '@/paraglide/messages'
import type { ItemData, ItemType } from './types'

type FieldKind = 'text' | 'number' | 'date' | 'time' | 'weekday' | 'recurrence' | 'switch'

/** One editable field of an item's draft (`ImportItem.data[key]`). */
export type FieldSpec<K extends string = string> = {
  key: K
  label: () => string
  kind: FieldKind
  /** A `switch` over a stored value that is not a boolean: how it reads as on, and what on/off store. */
  stored?: { isOn: (value: unknown) => boolean; of: (on: boolean) => unknown }
}

/** The fields a `*_patch` item can change: the server's lists (`changes` keys of each schema). */
type ChangeableField<S> = S extends {
  properties: { changes: { propertyNames: { enum: infer E } } }
}
  ? E extends readonly (infer F)[]
    ? F
    : never
  : never
export type PatchField = ChangeableField<
  | typeof CoursePatchDataSchema
  | typeof TaskPatchDataSchema
  | typeof EventPatchDataSchema
  | typeof AssessmentPatchDataSchema
>

/**
 * Each item type (M08 §2), one row each, so a new type cannot be missed: what it is called, the
 * fields its name is (edited in place on its row), and the fields the review editor shows, in
 * order. Fields are named as in the type's draft, so a renamed one fails the type check. A change
 * of something the user has (`*_patch`) shows the fields it changes instead.
 */
export const ITEM_TYPES: {
  [T in ItemType]: {
    label: () => string
    name: readonly (keyof ItemData<T> & string)[]
    fields: readonly FieldSpec<keyof ItemData<T> & string>[] | 'changes'
  }
} = {
  course: {
    label: m.imports_type_course,
    name: ['code', 'title'],
    fields: [
      { key: 'code', label: m.imports_field_code, kind: 'text' },
      { key: 'title', label: m.imports_field_title, kind: 'text' },
      { key: 'credits', label: m.imports_field_credits, kind: 'number' },
      {
        key: 'planned_terms',
        label: m.imports_field_year_long,
        kind: 'switch',
        // Year-long is shown as a switch: more than one planned term is on.
        stored: { isOn: (value) => Number(value ?? 1) > 1, of: (on) => (on ? 2 : 1) },
      },
    ],
  },
  meeting: {
    label: m.imports_type_meeting,
    // Its section (which usually starts with its type, "LEC0101"); see `meetingNames`.
    name: ['section_code'],
    fields: [
      { key: 'section_code', label: m.imports_field_section, kind: 'text' },
      { key: 'type_code', label: m.imports_field_type, kind: 'text' },
      { key: 'weekday', label: m.imports_field_weekday, kind: 'weekday' },
      { key: 'recurrence', label: m.imports_field_recurrence, kind: 'recurrence' },
      { key: 'start_time', label: m.imports_field_start_time, kind: 'time' },
      { key: 'end_time', label: m.imports_field_end_time, kind: 'time' },
      { key: 'first_date', label: m.imports_field_first_date, kind: 'date' },
      { key: 'last_date', label: m.imports_field_last_date, kind: 'date' },
      { key: 'location', label: m.imports_field_location, kind: 'text' },
      { key: 'instructor', label: m.imports_field_instructor, kind: 'text' },
    ],
  },
  event: {
    label: m.imports_type_event,
    name: ['title'],
    fields: [
      { key: 'title', label: m.imports_field_title, kind: 'text' },
      { key: 'date', label: m.imports_field_date, kind: 'date' },
      { key: 'all_day', label: m.imports_field_all_day, kind: 'switch' },
      { key: 'start_time', label: m.imports_field_start_time, kind: 'time' },
      { key: 'end_time', label: m.imports_field_end_time, kind: 'time' },
      { key: 'location', label: m.imports_field_location, kind: 'text' },
    ],
  },
  category: {
    label: m.imports_type_category,
    name: ['name'],
    fields: [
      { key: 'name', label: m.imports_field_name, kind: 'text' },
      { key: 'weight_total', label: m.imports_field_weight_total, kind: 'number' },
    ],
  },
  assessment: {
    label: m.imports_type_assessment,
    name: ['title'],
    fields: [
      { key: 'title', label: m.imports_field_title, kind: 'text' },
      { key: 'weight', label: m.imports_field_weight, kind: 'number' },
      { key: 'due_date', label: m.imports_field_due_date, kind: 'date' },
      { key: 'due_time', label: m.imports_field_due_time, kind: 'time' },
    ],
  },
  task: {
    label: m.imports_type_task,
    name: ['title'],
    fields: [
      { key: 'title', label: m.imports_field_title, kind: 'text' },
      { key: 'due_date', label: m.imports_field_due_date, kind: 'date' },
      { key: 'due_time', label: m.imports_field_due_time, kind: 'time' },
      { key: 'location', label: m.imports_field_location, kind: 'text' },
    ],
  },
  class_change: {
    label: m.imports_type_class_change,
    name: [],
    fields: [
      { key: 'original_date', label: m.imports_field_original_date, kind: 'date' },
      { key: 'cancelled', label: m.imports_field_cancelled, kind: 'switch' },
      { key: 'new_date', label: m.imports_field_new_date, kind: 'date' },
      { key: 'start_time', label: m.imports_field_start_time, kind: 'time' },
      { key: 'end_time', label: m.imports_field_end_time, kind: 'time' },
      { key: 'location', label: m.imports_field_location, kind: 'text' },
    ],
  },
  course_patch: { label: m.imports_type_course_patch, name: [], fields: 'changes' },
  task_patch: { label: m.imports_type_task_patch, name: [], fields: 'changes' },
  event_patch: { label: m.imports_type_event_patch, name: [], fields: 'changes' },
  assessment_patch: { label: m.imports_type_assessment_patch, name: [], fields: 'changes' },
}

/** Labels of the fields a `*_patch` item can change (a course's, or an assessment's or task's). */
export const PATCH_LABELS: Record<PatchField, () => string> = {
  code: m.imports_field_code,
  title: m.imports_field_title,
  credits: m.imports_field_credits,
  planned_terms: m.imports_field_year_long,
  instructors: m.imports_field_instructors,
  description: m.imports_field_description,
  website_url: m.imports_field_website,
  due_date: m.imports_field_due_date,
  due_time: m.imports_field_due_time,
  date: m.imports_field_date,
  start_time: m.imports_field_start_time,
  end_time: m.imports_field_end_time,
  location: m.imports_field_location,
}

/** A changed field's name, as a change shows it. */
export function patchLabel(field: string): string {
  return field in PATCH_LABELS ? PATCH_LABELS[field as PatchField]() : field
}

/** The fields the editor shows for a type (none for a change, which shows what it changes). */
export function typeFields(type: ItemType): readonly FieldSpec[] {
  const { fields } = ITEM_TYPES[type]
  return fields === 'changes' ? [] : fields
}

/** The switch field called `key` (the same field in a draft and in a change), if there is one. */
function switchSpec(key: string): FieldSpec | undefined {
  for (const { fields } of Object.values(ITEM_TYPES)) {
    const spec = fields === 'changes' ? undefined : fields.find((f) => f.key === key)
    if (spec?.kind === 'switch') return spec
  }
  return undefined
}

/** Whether the switch field `key` is on for a stored `value`; `undefined` if it is no switch. */
export function switchIsOn(key: string, value: unknown): boolean | undefined {
  const spec = switchSpec(key)
  return spec && (spec.stored ? spec.stored.isOn(value) : Boolean(value))
}

/** What a switch stores when turned on or off. */
export function switchStored(spec: FieldSpec, on: boolean): unknown {
  return spec.stored ? spec.stored.of(on) : on
}
