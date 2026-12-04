import type { TermUsage } from '@semestra/api-client'
import { assistantFieldMessages } from '@/lib/message-groups/assistant-fields.gen'
import { assistantValueMessages } from '@/lib/message-groups/assistant-values.gen'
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
import { termUsageText } from '@/modules/academics/term-usage'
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

/**
 * A value of a write's confirmation as the server gives it (`agent/shown.py`, M12 §3.5): the
 * server decides what a value is and which values read together, the same for Sem's card and the
 * MCP form; the card only words it in the UI's language.
 */
export type Shown =
  | { k: 'text'; v: string }
  | { k: 'word'; key: string; v?: string }
  | { k: 'none' }
  | { k: 'date' | 'time' | 'moment' | 'color'; v: string }
  | { k: 'day_time'; date: string; time: string }
  | { k: 'dates' | 'moments'; from: string; to: string | null }
  | { k: 'weekday'; v: number }
  | { k: 'weekly'; weekday: number | null; from: string | null; to: string | null }
  | { k: 'weeks'; from: number; to: number | null }
  | { k: 'repeat'; v: Parameters<typeof fullRepeat>[0] }
  | { k: 'error'; code: string }
  | { k: 'usage'; items: TermUsage[] }
  | { k: 'list'; items: Shown[]; more?: number }
  | ShownRecord
  | { k: 'records'; records: ShownRecord[]; count: number }

/** A record: its name, then its details (a field's name and value, or either alone), then its
 * own lists of records (a section's times). */
export type ShownRecord = {
  k: 'record'
  name: string
  parts: { label?: string; v?: Shown }[]
  lists: { field: string; records: ShownRecord[] }[]
}

function clock(value: string): string {
  const [h, min] = value.split(':').map(Number)
  return formatTime(new Date(2000, 0, 1, h, min))
}

/** Calendar days: formatted in UTC so they keep their own day (as `formatDate` does). */
function days(from: string, to: string | null): string {
  if (!to) return formatDate(from)
  return intl(Intl.DateTimeFormat, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
    new Date(from),
    new Date(to),
  )
}

/** A message the server names by its key (`assistant_value_<field>_<value>`), else the value. */
function valueWord(key: string, value?: string): string {
  return assistantValueMessages[key]?.() ?? value ?? key
}

/** A fixed value of a field (a priority in the edit form's choices) in the UI's words. */
export function fieldValueText(field: string, value: string): string {
  return valueWord(`assistant_value_${field}_${value}`, value)
}

/** A record's details, one part each ("Tue 17:00–18:00", "Location SF 2001"). */
export function recordParts(record: ShownRecord): string[] {
  return record.parts.map((part) =>
    [part.label ? fieldLabel(part.label) : null, part.v ? shownText(part.v) : null]
      .filter(Boolean)
      .join(' '),
  )
}

/** A value in the UI's words. */
export function shownText(value: Shown): string {
  switch (value.k) {
    case 'text':
      return value.v
    case 'word':
      return valueWord(value.key, value.v)
    case 'none':
      return '—'
    case 'date':
      return formatDate(value.v)
    case 'time':
      return clock(value.v)
    case 'moment':
      return formatDateTime(value.v)
    case 'color':
      return value.v.startsWith('subject-') ? paletteName(value.v) : value.v
    case 'day_time':
      return `${formatDate(value.date)} ${clock(value.time)}`
    case 'dates':
      return days(value.from, value.to)
    case 'moments':
      return value.to ? formatDateTimeRange(value.from, value.to) : formatDateTime(value.from)
    case 'weekday':
      return weekdayName(value.v)
    case 'weekly': {
      const day = value.weekday === null ? null : weekdayName(value.weekday, 'short')
      const times =
        value.from === null
          ? null
          : value.to === null
            ? clock(value.from)
            : `${clock(value.from)}–${clock(value.to)}`
      return [day, times].filter(Boolean).join(' ')
    }
    case 'weeks':
      return value.to !== null && value.to !== value.from
        ? m.assistant_value_weeks({ from: value.from, to: value.to })
        : m.assistant_value_from_week({ week: value.from })
    case 'repeat':
      return repeatText(fullRepeat(value.v))
    case 'error':
      return errorMessages[`error_${value.code.replaceAll('.', '_')}`]?.() ?? value.code
    case 'usage':
      return termUsageText(value.items)
    case 'list': {
      const parts = value.items.map(shownText)
      // Chinese "unit" lists have no separator at all ("Lab 1Lab 2").
      const text = getLocale().startsWith('zh')
        ? parts.join('、')
        : intl(Intl.ListFormat, { type: 'unit' }).format(parts)
      return value.more ? m.assistant_value_more({ items: text, more: value.more }) : text
    }
    case 'record':
      return [value.name, ...recordParts(value)].filter(Boolean).join(' · ')
    case 'records':
      return value.records.map(shownText).join('; ')
  }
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
