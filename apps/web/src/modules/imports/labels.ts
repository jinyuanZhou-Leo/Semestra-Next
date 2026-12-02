import type { ImportItem, ImportSession, Issue } from '@semestra/api-client'
import { errorMessage } from '@/lib/errors'
import { formatDate } from '@/lib/format'
import { weekdayName } from '@/lib/format'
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
      // The day, time and teacher are its chips.
      return meetingNames(mt)
        .map((field) => mt[field])
        .filter(Boolean)
        .join(' · ')
    }
    case 'category':
      return (data as CategoryData).name
    default:
      return String((data as AssessmentData | EventData | TaskData).title ?? '')
  }
}

function hours(start: string | undefined, end: string | undefined): string {
  return [hm(start), hm(end)].filter(Boolean).join('–')
}

/** What a chip of a review row shows; `fields` are the values it is made of (to mark them). */
export type ChipKind = 'date' | 'time' | 'place' | 'person' | 'weight' | 'credits' | 'note'
/**
 * One value under a row's title; `fields` are what clicking it edits. `text` is null for a value
 * an item of its kind should have but this one lacks (a date, a weight): the chip names it.
 */
export type ValueChip = { kind: ChipKind; text: string | null; fields: readonly string[] }

const PLACEHOLDERS: Partial<Record<ChipKind, () => string>> = {
  date: m.imports_chip_date,
  time: m.imports_chip_time,
  weight: m.imports_chip_weight,
}

/** What an empty chip says: the value it is for. */
export function chipPlaceholder(kind: ChipKind): string {
  return PLACEHOLDERS[kind]?.() ?? ''
}

/**
 * The values of an item as chips under its title, like a task's (M08 §6.2): a date, a time, a
 * place, a share of the grade. Each opens the fields it is made of; what no chip shows is edited
 * from the title (`titleFields`). Changes (`*_patch`, a class change) show old → new instead.
 */
export function itemChips(item: ImportItem): ValueChip[] {
  const data = item.data as Record<string, unknown>
  const chips: ValueChip[] = []
  // `always`: shown empty when unset; otherwise only a value that is there.
  const add = (
    kind: ChipKind,
    text: string | false | null | undefined,
    fields: string[],
    always = false,
  ) => {
    if (text || always) chips.push({ kind, text: text || null, fields })
  }
  const percent = (value: number | undefined) => (value == null ? null : `${value}%`)
  switch (item.type) {
    case 'course': {
      const c = data as CourseData
      add('credits', c.credits != null && m.imports_chip_credits({ credits: c.credits }), [
        'credits',
      ])
      if ((c.planned_terms ?? 1) > 1) add('date', m.imports_year_long(), ['planned_terms'])
      break
    }
    case 'meeting': {
      const mt = data as MeetingData
      add('date', weekdayName(mt.weekday), ['weekday', 'recurrence', 'first_date', 'last_date'])
      add('time', hours(mt.start_time, mt.end_time), ['start_time', 'end_time'], true)
      add('place', mt.location, ['location'])
      add('person', mt.instructor, ['instructor'])
      if (mt.exceptions?.length) {
        add('note', m.imports_meeting_cancelled({ count: mt.exceptions.length }), [])
      }
      break
    }
    case 'category':
      add('weight', percent((data as CategoryData).weight_total), ['weight_total'], true)
      break
    case 'assessment':
    case 'task': {
      const a = data as AssessmentData
      const time = hm(a.due_time)
      // Without a time, the date's popover sets one too.
      add(
        'date',
        a.due_date && formatDate(a.due_date, { short: true }),
        time ? ['due_date'] : ['due_date', 'due_time'],
        true,
      )
      add('time', time, ['due_time'])
      if (item.type === 'assessment') add('weight', percent(a.weight), ['weight'], true)
      else add('place', (data as TaskData).location, ['location'])
      break
    }
    case 'event': {
      const e = data as EventData
      const time = e.all_day ? null : hours(e.start_time, e.end_time)
      add(
        'date',
        e.date && formatDate(e.date, { short: true }),
        time ? ['date'] : ['date', 'all_day', 'start_time', 'end_time'],
        true,
      )
      add('time', time, ['all_day', 'start_time', 'end_time'])
      add('place', e.location, ['location'])
      break
    }
  }
  return chips
}

/** The fields edited from an item's title: the ones none of its chips edits. */
export function titleFields(item: ImportItem): string[] {
  const chips = new Set(itemChips(item).flatMap((chip) => chip.fields))
  return shownFields(item).filter((field) => !chips.has(field))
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

/**
 * What each kind of import is, one row per `source_kind` (the server's `sources.SOURCES`), so a
 * new kind cannot be missed: its name, and whether discarding it throws away work done by AI
 * (a reading, or what Sem built; an announcement's changes are not read again at all, M09 §4.3),
 * which `useWorthKeeping` asks to confirm.
 */
export const SOURCE_KINDS: Record<
  ImportSession['source_kind'],
  { label: () => string; readByAi: boolean }
> = {
  ics: { label: m.imports_source_ics, readByAi: false },
  syllabus: { label: m.imports_source_syllabus, readByAi: true },
  timetable_image: { label: m.imports_source_timetable, readByAi: true },
  text: { label: m.imports_source_text, readByAi: true },
  paste: { label: m.imports_dates_title, readByAi: true },
  lms: { label: m.imports_source_lms, readByAi: false },
  agent: { label: m.imports_source_agent, readByAi: true },
  lms_announcement: { label: m.imports_source_lms_announcement, readByAi: true },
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

/**
 * A class time's name, as fields: its section, which usually starts with its type ("LEC0101");
 * its type and section when the section doesn't say the type ("LEC · 0101"); its type when it has
 * no section, so a lecture, a tutorial and office hours read apart.
 */
export function meetingNames(
  data: Pick<MeetingData, 'type_code' | 'section_code'>,
): ('type_code' | 'section_code')[] {
  const type = (data.type_code ?? '').trim()
  const section = (data.section_code ?? '').trim()
  if (!section) return type ? ['type_code'] : ['section_code']
  if (type && !section.toUpperCase().startsWith(type.toUpperCase())) {
    return ['type_code', 'section_code']
  }
  return ['section_code']
}
