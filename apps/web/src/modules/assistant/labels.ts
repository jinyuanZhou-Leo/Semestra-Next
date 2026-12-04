import { assistantFieldMessages } from '@/lib/message-groups/assistant-fields.gen'
import { capabilityMessages } from '@/lib/message-groups/capabilities.gen'
import { errorMessages } from '@/lib/message-groups/errors.gen'
import { m } from '@/paraglide/messages'
import { getLocale } from '@/paraglide/runtime'
import {
  formatDate,
  formatDateTime,
  formatDateTimeRange,
  formatTime,
  intl,
  weekdayName,
} from '@/lib/format'
import { paletteName } from '@/lib/subject-color'
import { TYPE_LABELS } from '@/modules/imports/labels'
import type { ItemType } from '@/modules/imports/types'
import { fullRepeat, repeatText } from '@/modules/tasks/repeat'
import type { Step } from './transcript'

/** Pydantic AI's built-in tools and the loop's own (not capabilities). */
const META_TITLES: Record<string, () => string> = {
  search_tools: m.assistant_step_search_tools,
  load_capability: m.assistant_step_load_capability,
  read_tool_result: m.assistant_step_read_tool_result,
  compact_conversation: m.assistant_step_compact_conversation,
  view_pages: m.assistant_step_view_pages,
}

/** The localized name of a capability (`capability_<name>_title`, M12 §7), else the name. */
export function capabilityTitle(name: string): string {
  const meta = META_TITLES[name]
  if (meta) return meta()
  return (
    capabilityMessages[`capability_${name.replaceAll('.', '_').replaceAll('-', '_')}_title`]?.() ??
    name
  )
}

/** A skill's title in the UI language (skill files carry `en` and `zh-CN`). */
export function skillTitle(
  title: Record<string, string> | null | undefined,
  fallback = '',
): string {
  if (!title) return fallback
  return title[getLocale()] ?? title.en ?? Object.values(title)[0] ?? fallback
}

/** A field's name for people: a shared translation when there is one, else its words. */
export function fieldLabel(field: string, schemaTitle?: string): string {
  return (
    assistantFieldMessages[`assistant_field_${field}`]?.() ??
    schemaTitle ??
    field.replaceAll('_', ' ')
  )
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const CLOCK = /^(\d{2}):(\d{2})(:\d{2})?$/

/** Words for the fixed values of a few fields (an import decision, a class's change). */
const VALUE_TEXT: Record<string, Record<string, () => string>> = {
  decision: {
    accept: m.assistant_value_accept,
    reject: m.assistant_value_reject,
    pending: m.assistant_value_pending,
  },
  exception: { cancelled: m.assistant_value_cancelled, moved: m.assistant_value_moved },
  type: TYPE_LABELS,
  // Like the task list and quick add: `!` low, `!!` medium, `!!!` high (M05 §5.1).
  priority: {
    none: m.tasks_priority_none_short,
    low: () => '!',
    medium: () => '!!',
    high: () => '!!!',
    urgent: () => '!!!',
  },
  recurrence: { weekly: m.schedule_recurrence_weekly, biweekly: m.schedule_recurrence_biweekly },
}

/**
 * A string value in words: a fixed value of its field (an import decision), a date or a
 * moment in the UI's format, an error or issue code (`import.outside_term`), else the value
 * itself.
 */
function stringText(value: string, field?: string): string {
  const fixed = field ? VALUE_TEXT[field]?.[value] : undefined
  if (fixed) return fixed()
  if (DAY.test(value)) return formatDate(value)
  const clock = CLOCK.exec(value)
  if (clock) return formatTime(new Date(2000, 0, 1, Number(clock[1]), Number(clock[2])))
  if (MOMENT.test(value) && !Number.isNaN(Date.parse(value))) return formatDateTime(value)
  if (!/^[a-z]+(\.[a-z_]+)+$/.test(value)) return value
  return errorMessages[`error_${value.replaceAll('.', '_')}`]?.() ?? value
}

function dateRange(record: Record<string, unknown>): string | null {
  const start = record.start_date ?? record.first_date
  const end = record.end_date ?? record.last_date
  if (typeof start !== 'string' || !DAY.test(start)) return null
  if (typeof end !== 'string' || !DAY.test(end) || end === start) return formatDate(start)
  // Calendar days: formatted in UTC so they keep their own day (as `formatDate` does).
  return intl(Intl.DateTimeFormat, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
    new Date(start),
    new Date(end),
  )
}

/** A weekly time: "Tue 17:00–18:00". */
function weeklyTime(record: Record<string, unknown>): string | null {
  const { weekday, start_time: start, end_time: end } = record
  const day = typeof weekday === 'number' ? weekdayName(weekday, 'short') : null
  const times =
    typeof start === 'string' && typeof end === 'string'
      ? `${stringText(start)}–${stringText(end)}`
      : typeof start === 'string'
        ? stringText(start)
        : null
  return day && times ? `${day} ${times}` : (day ?? times)
}

/** An event's time: one range from its start to its end. */
function momentRange(record: Record<string, unknown>): string | null {
  const { start_at: start, end_at: end } = record
  if (typeof start !== 'string' || !MOMENT.test(start)) return null
  return typeof end === 'string' && MOMENT.test(end)
    ? formatDateTimeRange(start, end)
    : formatDateTime(start)
}

/** Term weeks: "Weeks 3–12". */
function weekRange(record: Record<string, unknown>): string | null {
  const { start_week: from, end_week: to } = record
  if (typeof from !== 'number') return null
  return typeof to === 'number' && to !== from
    ? m.assistant_value_weeks({ from, to })
    : m.assistant_value_from_week({ week: from })
}

/** The fields that name a record (its title, name or code): what a row of a list leads with. */
function isName(key: string): boolean {
  return key === 'name' || key === 'title' || key === 'code' || key.endsWith('_code')
}

/** Fields read together as one value (a time, a date range, term weeks). */
const SHAPED = new Set([
  'weekday',
  'start_time',
  'end_time',
  'start_date',
  'end_date',
  'first_date',
  'last_date',
  'start_week',
  'end_week',
  'start_at',
  'end_at',
])

/** Fields whose value says what it is, shown without their name. */
const SELF_EVIDENT = new Set(['location', 'recurrence', 'color', 'repeat', 'weeks'])

/** A record's name: its name fields, without one that another already contains ("LEC" in
 * "LEC0101"). */
export function recordName(record: Record<string, unknown>): string {
  const names = Object.entries(record)
    .filter(([key, value]) => isName(key) && typeof value === 'string' && value.trim())
    .map(([key, value]) => stringText(value as string, key))
  const distinct = [...new Set(names)]
  return distinct
    .filter((name) => !distinct.some((other) => other !== name && other.includes(name)))
    .join(' · ')
}

/** What a record says besides its name, one part each: a time, then its other fields. Lists
 * of records are left to `recordLists`. */
export function recordDetails(record: Record<string, unknown>): string[] {
  const parts = [
    weeklyTime(record),
    momentRange(record),
    dateRange(record),
    weekRange(record),
  ].filter((part): part is string => part !== null)
  // A day and its time ("due_date" and "due_time"): one moment, under the moment's name.
  const paired = new Set(
    Object.keys(record)
      .filter((key) => key.endsWith('_date') && typeof record[key] === 'string')
      .map((key) => `${key.slice(0, -5)}_time`)
      .filter((key) => typeof record[key] === 'string'),
  )
  for (const [key, value] of Object.entries(record)) {
    if (paired.has(key)) continue
    const time = record[`${key.slice(0, -5)}_time`]
    if (key.endsWith('_date') && typeof value === 'string' && typeof time === 'string') {
      parts.push(`${fieldLabel(`${key.slice(0, -5)}_at`)} ${stringText(value)} ${stringText(time)}`)
      continue
    }
    if (isName(key) || SHAPED.has(key) || isRecordList(value)) continue
    if (value === null || value === undefined || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    const text = formatValue(value, key)
    if (typeof value === 'boolean') {
      parts.push(value ? fieldLabel(key) : `${fieldLabel(key)} ${text}`)
    } else {
      parts.push(SELF_EVIDENT.has(key) ? text : `${fieldLabel(key)} ${text}`)
    }
  }
  return parts
}

/** A record's lists of records (a section's times): field, then the records. */
export function recordLists(
  record: Record<string, unknown>,
): [string, Record<string, unknown>[]][] {
  return Object.entries(record).filter((entry): entry is [string, Record<string, unknown>[]] =>
    isRecordList(entry[1]),
  )
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A non-empty list of records (sections, tasks to create): shown as rows, not one line. */
export function isRecordList(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every(isRecord)
}

/** A color the way the app stores it in arguments: a palette slot or a custom hex. */
function colorText(record: Record<string, unknown>): string | null {
  if (typeof record.palette === 'number') return paletteName(`subject-${record.palette}`)
  if (typeof record.hex === 'string') return record.hex
  return null
}

/**
 * A value on a card or step: lists as lists, named things by their name, dates, times and codes
 * in words. `field` is the name of the field the value is in.
 */
export function formatValue(value: unknown, field?: string): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? m.assistant_value_yes() : m.assistant_value_no()
  if (typeof value === 'number') {
    return field === 'weekday' && value >= 1 && value <= 7 ? weekdayName(value) : String(value)
  }
  if (typeof value === 'string') {
    if (field === 'color' && value.startsWith('subject-')) return paletteName(value)
    return stringText(value, field)
  }
  if (Array.isArray(value)) {
    const parts = value.map((each) => formatValue(each, field))
    // Chinese "unit" lists have no separator at all ("Lab 1Lab 2").
    if (getLocale().startsWith('zh')) return parts.join('、')
    return intl(Intl.ListFormat, { type: 'unit' }).format(parts)
  }
  if (isRecord(value)) {
    const color = colorText(value)
    if (color) return color
    if (field === 'repeat' && typeof value.frequency === 'string') {
      return repeatText(fullRepeat(value as unknown as Parameters<typeof fullRepeat>[0]))
    }
    const name = recordName(value)
    const details = recordDetails(value)
    return [name, ...details].filter(Boolean).join(' · ')
  }
  return String(value)
}

/** What a step's line says after its title: names, then short facts, then what needs a look. */
export type StepLine = { target: string; details: string[]; issues: number }

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function stepLine(step: Step, skillTitles: ReadonlyMap<string, string>): StepLine {
  const shown = step.display ?? {}
  const args = step.args
  let target = (shown.target ?? []).join(' · ')
  if (step.name === 'load_capability' && typeof args.id === 'string') {
    target = skillTitles.get(args.id) ?? ''
  }
  if (!target) {
    const preview = step.proposal?.preview as { target?: unknown } | null | undefined
    if (typeof preview?.target === 'string') target = preview.target
  }
  const details: string[] = []
  // What a search looked for: the one argument of a read worth seeing on its line.
  const query = [args.query, args.search].find((v) => typeof v === 'string' && v.trim())
  if (typeof query === 'string' && query !== target) details.push(`“${query.trim()}”`)
  const from = num(args.page_from)
  const to = num(args.page_to)
  if (from !== null) {
    details.push(
      to !== null && to !== from
        ? m.assistant_step_pages({ from, to })
        : m.assistant_step_page({ page: from }),
    )
  }
  const accepted = Object.entries(shown.accepted ?? {}).filter(([, n]) => n > 0)
  for (const [type, count] of accepted) {
    const label = type in TYPE_LABELS ? TYPE_LABELS[type as ItemType]() : type
    details.push(`${label} ${count}`)
  }
  if (shown.changed !== undefined) {
    details.push(
      args.decision === 'accept'
        ? m.assistant_step_accepted_items({ count: shown.changed })
        : m.assistant_step_rejected_items({ count: shown.changed }),
    )
  }
  if (shown.created) details.push(m.assistant_step_created({ count: shown.created }))
  if (shown.updated) details.push(m.assistant_step_updated({ count: shown.updated }))
  if (shown.failed) details.push(m.assistant_step_failed_items({ count: shown.failed }))
  const counted =
    accepted.length === 0 && shown.changed === undefined && shown.created === undefined
  if (counted && shown.count !== undefined && from === null) {
    details.push(
      shown.count === 0 ? m.assistant_step_none() : m.assistant_step_count({ count: shown.count }),
    )
  }
  return { target, details, issues: shown.issues ?? 0 }
}
