import type { EventTrigger, Schedule, TriggerItem } from '@semestra/api-client'
import { m } from '@/paraglide/messages'
import { scheduleText } from './schedule'

export type EventKind = EventTrigger['kind']
export type Lead = NonNullable<EventTrigger['lead']>

/** The events a routine can run on (M12 自动任务), in the order the dialog lists them. */
export const EVENT_KINDS: readonly EventKind[] = [
  'announcement',
  'assignment',
  'grade',
  'due_changed',
  'file',
  'due_soon',
]

export const LEADS: readonly Lead[] = ['1h', '3h', '1d', '2d', '7d']

/** "New announcement": the event's name. */
export function eventLabel(kind: EventKind): string {
  switch (kind) {
    case 'announcement':
      return m.routines_event_announcement()
    case 'assignment':
      return m.routines_event_assignment()
    case 'grade':
      return m.routines_event_grade()
    case 'due_changed':
      return m.routines_event_due_changed()
    case 'file':
      return m.routines_event_file()
    case 'due_soon':
      return m.routines_event_due_soon()
  }
}

/** One line on what counts as the event, under its name in the dialog's list. */
export function eventHint(kind: EventKind): string {
  switch (kind) {
    case 'announcement':
      return m.routines_event_announcement_hint()
    case 'assignment':
      return m.routines_event_assignment_hint()
    case 'grade':
      return m.routines_event_grade_hint()
    case 'due_changed':
      return m.routines_event_due_changed_hint()
    case 'file':
      return m.routines_event_file_hint()
    case 'due_soon':
      return m.routines_event_due_soon_hint()
  }
}

export function leadLabel(lead: Lead): string {
  switch (lead) {
    case '1h':
      return m.routines_lead_1h()
    case '3h':
      return m.routines_lead_3h()
    case '1d':
      return m.routines_lead_1d()
    case '2d':
      return m.routines_lead_2d()
    case '7d':
      return m.routines_lead_7d()
  }
}

/** "CSC343, MAT137", with the to-dos of no course when they count; null for every course. */
export function coursesText(
  event: Pick<EventTrigger, 'course_ids' | 'inbox'>,
  names: ReadonlyMap<string, string>,
): string | null {
  if (!event.course_ids) return null
  const listed = event.course_ids.map((id) => names.get(id)).filter((n) => n !== undefined)
  if (event.inbox) listed.push(m.tasks_view_inbox())
  return listed.join(m.routines_list_separator())
}

/** When an event routine runs: "New announcement in CSC343", "1 day before due in any course". */
export function eventText(event: EventTrigger, names: ReadonlyMap<string, string>): string {
  const courses = coursesText(event, names)
  const lead = leadLabel(event.lead ?? '1d')
  // Every course has its own sentence: in Chinese it joins the words with no space.
  switch (event.kind) {
    case 'announcement':
      return courses === null
        ? m.routines_when_announcement_any()
        : m.routines_when_announcement({ courses })
    case 'assignment':
      return courses === null
        ? m.routines_when_assignment_any()
        : m.routines_when_assignment({ courses })
    case 'grade':
      return courses === null ? m.routines_when_grade_any() : m.routines_when_grade({ courses })
    case 'due_changed':
      return courses === null
        ? m.routines_when_due_changed_any()
        : m.routines_when_due_changed({ courses })
    case 'file':
      return courses === null ? m.routines_when_file_any() : m.routines_when_file({ courses })
    case 'due_soon':
      return courses === null
        ? m.routines_when_due_soon_any({ lead })
        : m.routines_when_due_soon({ courses, lead })
  }
}

/** What a routine runs on, scheduled or on an event. */
export function triggerText(
  routine: { schedule?: Schedule | null; event?: EventTrigger | null },
  names: ReadonlyMap<string, string>,
): string {
  if (routine.event) return eventText(routine.event, names)
  return routine.schedule ? scheduleText(routine.schedule) : ''
}

/** What a preset runs on, before it is the user's own: "New announcement", "Every weekday at 08:00". */
export function presetTriggerText(preset: {
  schedule?: Schedule | null
  event?: EventTrigger | null
}): string {
  const event = preset.event
  if (!event) return preset.schedule ? scheduleText(preset.schedule) : ''
  switch (event.kind) {
    case 'announcement':
      return m.routines_preset_when_announcement()
    case 'assignment':
      return m.routines_preset_when_assignment()
    case 'grade':
      return m.routines_preset_when_grade()
    case 'due_changed':
      return m.routines_preset_when_due_changed()
    case 'file':
      return m.routines_preset_when_file()
    case 'due_soon':
      return m.routines_preset_when_due_soon({ lead: leadLabel(event.lead ?? '1d') })
  }
}

/** "New announcement · 2": what a run ran on, in its history and over its conversation. */
export function triggerCount(items: readonly TriggerItem[]): string {
  const kind = EVENT_KINDS.find((k) => k === items[0]?.event)
  if (!kind) return ''
  return m.routines_trigger_count({ event: eventLabel(kind), count: items.length })
}
