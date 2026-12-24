import type { Occurrence, Task } from '@semestra/api-client'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { plusDays } from '@/lib/day'
import { useProgram } from '@/modules/academics/queries'
import { countdown } from '@/modules/schedule/countdown'
import { dayLabel, weekLabel } from '@/modules/schedule/labels'
import { endOf } from '@/modules/schedule/now-line'
import { useOccurrences } from '@/modules/schedule/queries'
import { onClockTick, useTodayIn, wallDate } from '@/modules/schedule/time'
import { tasksDueBetweenOptions, useTodayTasks } from '@/modules/tasks/queries'
import { m } from '@/paraglide/messages'

const MINUTE = 60_000
/** How far ahead the next class is looked for, as on a course's card. */
const DAYS = 14
const SOURCES = ['schedule.meetings', 'schedule.events']

/** What is next, at the app's icon (M19 §6): in its panel, and in its menu where there is none. */
export type Agenda = {
  today: string
  timezone: string
  now: number
  /** "Week 7", or the break's name; '' outside of a term. */
  week: string
  /** The class or event in progress or, without one, the first to come. */
  next: Occurrence | undefined
  /** What else there is today, after it or at the same time. */
  later: Occurrence[]
  /** Unfinished: overdue, or due within a week. */
  tasks: Task[]
  /** How many there are, also beyond those read. */
  taskCount: number
}

const thisMinute = () => Math.floor(Date.now() / MINUTE) * MINUTE

/** `undefined` until all of it is there. */
export function useAgenda(programId: string): {
  agenda: Agenda | undefined
  error: unknown
  retry: () => void
} {
  const program = useProgram(programId)
  const timezone = program.data?.timezone
  const today = useTodayIn(timezone)
  const now = useSyncExternalStore(onClockTick, thisMinute)
  const calendar = useOccurrences(
    programId,
    { start: today, end: today ? plusDays(today, DAYS) : '', sources: SOURCES },
    today !== '',
  )
  const due = useTodayTasks(programId)
  const coming = useQuery({
    ...tasksDueBetweenOptions(programId, today && plusDays(today, 1), today && plusDays(today, 7)),
    enabled: today !== '',
    // On the next day, those of the day before until its own are there, as `useOccurrences` does.
    placeholderData: keepPreviousData,
  })
  const reads = [program, calendar, due, coming]
  const retry = () => {
    for (const read of reads) if (read.isError) void read.refetch()
  }
  const error = reads.find((read) => read.isError && !read.data)?.error
  if (!timezone || !calendar.data || !due.data || !coming.data)
    return { agenda: undefined, error, retry }

  const ahead = calendar.data.items.filter((o) => o.status !== 'cancelled')
  const next = ahead.find((o) => !o.all_day && endOf(o) > now)
  const week = calendar.data.weeks.find((w) => w.start_date <= today && today <= w.end_date)
  // Just after midnight a task may still be in the read of the days to come, too.
  const listed = new Set(due.data.items.map((task) => task.id))
  const later = coming.data.items.filter((task) => !listed.has(task.id))
  const agenda: Agenda = {
    today,
    timezone,
    now,
    week: weekLabel(week?.number, week?.break_name),
    next,
    later: ahead.filter(
      (o) =>
        o !== next && wallDate(o.start_at, timezone) === today && (o.all_day || endOf(o) > now),
    ),
    tasks: [...due.data.items, ...later],
    taskCount: due.data.total + coming.data.total - (coming.data.items.length - later.length),
  }
  return { agenda, error: undefined, retry }
}

const isRunning = (o: Occurrence, now: number) => new Date(o.start_at).getTime() <= now

/** "Next class", or what else it is. */
export function nextLabel(o: Occurrence, now: number): string {
  if (isRunning(o, now))
    return o.kind === 'class' ? m.schedule_next_in_progress() : m.desktop_today_in_progress()
  return o.kind === 'class' ? m.schedule_card_next() : m.desktop_today_next()
}

/** "in 25 minutes", "tomorrow"; '' once it has started. */
export function nextWhen(o: Occurrence, { now, today, timezone }: Agenda): string {
  if (isRunning(o, now)) return ''
  const day = wallDate(o.start_at, timezone)
  if (day === today) return countdown(o.start_at, now)
  return day === plusDays(today, 1) ? m.tasks_due_tomorrow() : dayLabel(day)
}

/** "MAT137 · LEC". */
export const occurrenceTitle = (o: Occurrence) =>
  o.type_code ? `${o.title} · ${o.type_code}` : o.title
