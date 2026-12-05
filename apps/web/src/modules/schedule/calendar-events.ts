import type { EventInput } from '@fullcalendar/react'
import type { Occurrence, Term } from '@semestra/api-client'
import type { CalendarSourceContribution } from '@/app/extensions'
import { plusDays } from '@/lib/day'
import { type HiddenNow, passesFilters } from './filters'
import { isMeeting, isOneOff, occurrenceColor } from './occurrence'
import type { CalendarView } from './queries'
import { toWall } from './time'

export type EventsInput = {
  show: boolean
  hidden: HiddenNow
  showCancelled: boolean
  view: CalendarView
  timezone: string
  timeFormat: Intl.DateTimeFormat
  breaks: Term['breaks']
  sources: CalendarSourceContribution[]
}

/**
 * The calendar's events from its inputs alone. FullCalendar compares events one by one, so the
 * array must not change unless an input does (opening details must not redraw the calendar):
 * nothing here may close over the page's state.
 */
export function toCalendarEvents(
  occurrences: readonly Occurrence[],
  { show, hidden, showCancelled, view, timezone, timeFormat, breaks, sources }: EventsInput,
): EventInput[] {
  const items = show
    ? occurrences.filter(
        (o) => passesFilters(hidden, o) && (showCancelled || o.status !== 'cancelled'),
      )
    : []
  return [
    ...items.map((o): EventInput => {
      const source = sources.find((s) => s.source === o.source)
      const resizable = isOneOff(o) || (isMeeting(o) && o.status !== 'cancelled')
      const editable = resizable || (source?.reschedule?.allowed(o) ?? false)
      const start = toWall(o.start_at, timezone)
      // A to-do is a deadline, not a block of time: the week view lists them all in the all-day
      // row, a timed one with its time in front (one due at 23:59 would otherwise fall below
      // the hours shown).
      const dueRow = view === 'week' && o.kind === 'task'
      return {
        id: o.id,
        title: o.title,
        start: o.all_day || dueRow ? start.slice(0, 10) : start,
        end:
          o.end_at && !dueRow
            ? o.all_day
              ? toWall(o.end_at, timezone).slice(0, 10)
              : toWall(o.end_at, timezone)
            : undefined,
        allDay: dueRow || (o.all_day ?? false),
        editable,
        durationEditable: resizable,
        // A finished to-do fades but stays readable; a cancelled class is struck through.
        className:
          o.status === 'cancelled'
            ? 'line-through opacity-60'
            : o.status === 'done'
              ? 'opacity-55'
              : undefined,
        color: occurrenceColor(o),
        contrastColor: 'var(--foreground)',
        extendedProps: {
          occurrence: o,
          dueAt: o.kind === 'task' ? o.start_at : undefined,
          dueTime: dueRow && !o.all_day ? timeFormat.format(new Date(start)) : undefined,
        },
      }
    }),
    ...breaks.map((b): EventInput => ({
      id: `break:${b.id}`,
      title: b.name,
      start: b.start_date,
      end: plusDays(b.end_date, 1),
      allDay: true,
      display: 'background',
    })),
  ]
}
