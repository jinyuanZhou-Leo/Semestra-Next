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
 * The hours the week view draws: `dayStart`–`dayEnd` ("HH:MM", "24:00" for midnight), widened to
 * the whole hours around any timed item outside them, as the timetable (`WeekGrid`) does. A class
 * at 06:30 would otherwise be nowhere on the page.
 */
export function shownHours(
  events: readonly EventInput[],
  dayStart: string,
  dayEnd: string,
  showWeekends: boolean,
): { from: string; to: string } {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
  let from = minutes(dayStart)
  let to = minutes(dayEnd)
  const widen = (day: string, start: number, end: number) => {
    if (!showWeekends && [0, 6].includes(dayDate(day).getDay())) return
    from = Math.min(from, start)
    to = Math.max(to, end)
  }
  for (const { allDay, start, end } of events) {
    if (allDay || typeof start !== 'string') continue
    const day = start.slice(0, 10)
    const at = minutes(start.slice(11))
    // One without an end is drawn a minute long (`defaultTimedEventDuration`).
    if (typeof end !== 'string') widen(day, at, at + 1)
    else if (end.slice(0, 10) === day) widen(day, at, minutes(end.slice(11)))
    else {
      // Past midnight it is drawn on each day it touches, from the top or to the bottom.
      widen(day, at, 24 * 60)
      const last = end.slice(0, 10)
      for (let next = plusDays(day, 1); next < last; next = plusDays(next, 1)) {
        widen(next, 0, 24 * 60)
      }
      const until = minutes(end.slice(11))
      if (until > 0) widen(last, 0, until)
    }
  }
  const hour = (value: number) => `${String(value / 60).padStart(2, '0')}:00`
  return {
    from: hour(Math.floor(from / 60) * 60),
    to: hour(Math.ceil(to / 60) * 60),
  }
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
