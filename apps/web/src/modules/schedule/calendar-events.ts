import type { EventInput } from '@fullcalendar/react'
import type { Occurrence, Term } from '@semestra/api-client'
import type { CalendarSourceContribution } from '@/app/extensions'
import { dayDate, plusDays } from '@/lib/day'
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
  /** First day of the week as FullCalendar numbers it (0 = Sunday). */
  weekStart: number
  showWeekends: boolean
  sources: CalendarSourceContribution[]
}

/**
 * The calendar's events from its inputs alone. FullCalendar compares events one by one, so the
 * array must not change unless an input does (opening details must not redraw the calendar):
 * nothing here may close over the page's state.
 */
export function toCalendarEvents(
  occurrences: readonly Occurrence[],
  {
    show,
    hidden,
    showCancelled,
    view,
    timezone,
    timeFormat,
    breaks,
    weekStart,
    showWeekends,
    sources,
  }: EventsInput,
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
    ...breaks.flatMap((b) => breakDays(b, weekStart, showWeekends)),
  ]
}

/**
 * A break as one background event per day, because FullCalendar draws a break column by column and
 * cannot tell which column is the first: the event of the first day each week shows (the break's
 * first day, or a week's first shown day) carries `named`, and only that one prints the name.
 */
function breakDays(
  b: Term['breaks'][number],
  weekStart: number,
  showWeekends: boolean,
): EventInput[] {
  const firstShown = showWeekends
    ? 0
    : [0, 1, 2, 3, 4, 5, 6].find((i) => ![0, 6].includes((weekStart + i) % 7))
  const days: EventInput[] = []
  for (let day = b.start_date; day <= b.end_date; day = plusDays(day, 1)) {
    days.push({
      id: `break:${b.id}:${day}`,
      title: b.name,
      start: day,
      end: plusDays(day, 1),
      allDay: true,
      display: 'background',
      extendedProps: {
        named: day === b.start_date || (dayDate(day).getDay() - weekStart + 7) % 7 === firstShown,
      },
    })
  }
  return days
}
