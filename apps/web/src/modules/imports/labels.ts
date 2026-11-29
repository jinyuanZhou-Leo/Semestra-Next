import type { ImportItem, ImportSession, Issue } from '@semestra/api-client'
import { errorMessage } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { weekdayName } from '@/modules/schedule/time'
import { m } from '@/paraglide/messages'
import { FIELDS, PATCH_LABELS } from './fields'
import type {
  AssessmentData,
  CategoryData,
  ClassChangeData,
  CourseData,
  EventData,
  ItemType,
  MeetingData,
  PatchData,
  TaskData,
} from './types'

/**
 * Changes to one thing the user has that a review of changes (an announcement's, M09 §4.3) shows
 * as old → new values.
 */
export const CHANGE_TYPES: ReadonlySet<string> = new Set([
  'assessment_patch',
  'task_patch',
  'event_patch',
  'class_change',
])

export const TYPE_LABELS: Record<ItemType, () => string> = {
  course: m.imports_type_course,
  course_patch: m.imports_type_course_patch,
  meeting: m.imports_type_meeting,
  event: m.imports_type_event,
  category: m.imports_type_category,
  assessment: m.imports_type_assessment,
  task: m.imports_type_task,
  task_patch: m.imports_type_task_patch,
  event_patch: m.imports_type_event_patch,
  assessment_patch: m.imports_type_assessment_patch,
  class_change: m.imports_type_class_change,
}

export function issueText(issue: Issue): string {
  return errorMessage({ error: { code: issue.code, params: issue.params ?? {} } })
}

function hm(value: string | undefined): string {
  return value ? value.slice(0, 5) : ''
}

/** One line naming the item in the review list. */
export function itemTitle(item: ImportItem): string {
  const data = item.data as Record<string, unknown>
  switch (item.type) {
    case 'course': {
      const c = data as CourseData
      return c.code ? `${c.code} · ${c.title}` : c.title
    }
    case 'course_patch':
      return m.imports_patch_title({ count: Object.keys((data.changes as object) ?? {}).length })
    case 'task_patch':
    case 'event_patch':
    case 'assessment_patch':
      return (data as PatchData).label ?? ''
    case 'class_change':
      return (data as ClassChangeData).label
    case 'meeting': {
      const mt = data as MeetingData
      return [mt.section_code || mt.type_code, mt.instructor, weekdayName(mt.weekday, 'short')]
        .filter(Boolean)
        .join(' · ')
    }
    case 'category':
      return (data as CategoryData).name
    default:
      return String((data as AssessmentData | EventData | TaskData).title ?? '')
  }
}

function dateTime(date: string | undefined, time: string | undefined): string {
  return date ? [formatDate(date), hm(time)].filter(Boolean).join(' ') : ''
}

/** The review's "when" cell: a due date, a meeting's hours, an event's day. */
export function itemWhen(item: ImportItem): string {
  const data = item.data as Record<string, unknown>
  switch (item.type) {
    case 'meeting': {
      const mt = data as MeetingData
      const cancelled = mt.exceptions?.length
        ? m.imports_meeting_cancelled({ count: mt.exceptions.length })
        : null
      return [`${hm(mt.start_time)}–${hm(mt.end_time)}`, cancelled].filter(Boolean).join(' · ')
    }
    case 'assessment':
    case 'task': {
      const a = data as AssessmentData | TaskData
      return dateTime(a.due_date, a.due_time)
    }
    case 'event': {
      const e = data as EventData
      return dateTime(e.date, e.all_day ? undefined : e.start_time)
    }
    case 'course': {
      const c = data as CourseData
      return (c.planned_terms ?? 1) > 1 ? m.imports_year_long() : ''
    }
    case 'course_patch':
    case 'task_patch':
    case 'event_patch':
    case 'assessment_patch':
      return m.imports_patch_title({ count: Object.keys((data.changes as object) ?? {}).length })
    default:
      return ''
  }
}

/**
 * One changed value: what it was (empty when nothing is replaced, e.g. a class cancelled) and
 * what it becomes; `field` names it when it is not a time.
 */
export type Change = { field?: string; from: string; to: string }

const DATE_FIELDS = new Set(['date', 'due_date'])
const TIME_FIELDS = new Set(['start_time', 'end_time', 'due_time'])

/** A changed field's value as the review shows it. */
export function changeValue(field: string, value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string' && DATE_FIELDS.has(field)) return formatDate(value)
  if (typeof value === 'string' && TIME_FIELDS.has(field)) return hm(value)
  if (Array.isArray(value)) {
    return value
      .map((v) =>
        typeof v === 'object' && v ? String((v as { name?: unknown }).name ?? '') : String(v),
      )
      .join(', ')
  }
  return String(value)
}

/**
 * What a change item changes (M09 §4.3), as the review's cell shows it: each field the user
 * keeps, old → new; a class cancelled, or its new day, time and place.
 */
export function itemChanges(item: ImportItem): Change[] {
  if (item.type === 'class_change') {
    const d = item.data as ClassChangeData
    const day = formatDate(d.original_date)
    const cancelled = `${day} · ${m.imports_change_cancelled()}`
    // The day as it was read: held as usual, or a change already on it.
    const old = d.before.day
    const span = (start?: string | null, end?: string | null) =>
      [hm(start ?? undefined), hm(end ?? undefined)].filter(Boolean).join('–')
    const at = (date: string | null | undefined, start?: string | null, end?: string | null) =>
      [date ? formatDate(date) : day, span(start, end)].filter(Boolean).join(' ')
    const was =
      old?.kind === 'cancelled'
        ? cancelled
        : old?.kind === 'moved'
          ? at(old.new_date, old.new_start_time, old.new_end_time)
          : at(null, d.before.start_time, d.before.end_time)
    const wasPlace = (old?.kind === 'moved' ? old.new_location : null) ?? d.before.location ?? ''
    if (d.cancelled) return [{ from: old ? was : '', to: cancelled }]
    const now = at(d.new_date, d.start_time, d.end_time)
    const out: Change[] = []
    if (was !== now) out.push({ from: was, to: now })
    if ((d.location ?? '') !== wasPlace) {
      out.push({ field: m.imports_field_location(), from: wasPlace, to: d.location ?? '' })
    }
    return out
  }
  const { changes } = item.data as PatchData
  return Object.entries(changes ?? {})
    .filter(([, change]) => change.apply !== false)
    .map(([field, change]) => ({
      field: PATCH_LABELS[field]?.() ?? field,
      from: changeValue(field, change.old),
      to: changeValue(field, change.new),
    }))
}

/** The review's weight cell: an assessment's share of the grade, a category's total. */
export function itemWeight(item: ImportItem): number | null {
  if (item.type === 'assessment') return (item.data as AssessmentData).weight ?? null
  if (item.type === 'category') return (item.data as CategoryData).weight_total ?? null
  return null
}

/**
 * Issues that record a choice already made (an assignment bound to the gradebook's assessment of
 * its title): they keep the import in review, where the row shows the choice, not a problem.
 */
export const SETTLED = new Set(['import.binds_assessment'])

/** What the review shows of an item: its editor's fields, or the fields a change sets. */
function shownFields(item: ImportItem): readonly string[] {
  if (item.type.endsWith('_patch')) {
    return Object.keys((item.data as { changes?: Record<string, unknown> }).changes ?? {})
  }
  return (FIELDS[item.type as keyof typeof FIELDS] ?? []).map((spec) => spec.key)
}

/**
 * The values to check (M08 §6.2): fields the review shows that were read with less than high
 * confidence, of those given (all shown when omitted). The one rule behind the footer's count,
 * the marks in the table and the editor, and "Looks right", so checking them all ends at zero.
 */
export function unsureFields(item: ImportItem, among?: readonly string[]): string[] {
  const shown = shownFields(item)
  return Object.entries(item.confidence)
    .filter(
      ([field, level]) =>
        level !== 'high' && shown.includes(field) && (!among || among.includes(field)),
    )
    .map(([field]) => field)
}

/**
 * An item to look at before importing: one of its values was read uncertainly, or it has an open
 * issue (a date to pick, a duplicate). Unticked items are not imported, so they need nothing.
 */
export function needsCheck(item: ImportItem): boolean {
  if (item.decision !== 'accept' || item.result) return false
  return unsureFields(item).length > 0 || item.issues.some((issue) => !SETTLED.has(issue.code))
}

export const SOURCE_KIND_LABELS: Record<ImportSession['source_kind'], () => string> = {
  ics: m.imports_source_ics,
  syllabus: m.imports_source_syllabus,
  timetable_image: m.imports_source_timetable,
  text: m.imports_source_text,
  lms: m.imports_source_lms,
  agent: m.imports_source_agent,
  lms_announcement: m.imports_source_lms_announcement,
}

export const STATUS_LABELS: Record<ImportSession['status'], () => string> = {
  extracting: m.imports_status_extracting,
  waiting_files: m.imports_status_waiting_files,
  ready: m.imports_status_ready,
  committing: m.imports_status_committing,
  committed: m.imports_status_committed,
  up_to_date: m.imports_status_up_to_date,
  failed: m.imports_status_failed,
  discarded: m.imports_status_discarded,
}
