import type { Task } from '@semestra/api-client'
import { formatDate, formatTime, intl } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { dayDate, daysBetween } from '@/lib/day'

/**
 * "Today", "Tomorrow", "Yesterday", a weekday within the week, or the date (without the year in
 * the current year); plus the time.
 * `today` is the Program's today (`useProgramToday`), the day the backend counts overdue by.
 */
export function dueLabel(task: Pick<Task, 'due_date' | 'due_time'>, today: string): string {
  if (!task.due_date) return ''
  const diff = daysBetween(today, task.due_date)
  const date = dayDate(task.due_date)
  let day: string
  if (diff === 0) day = m.tasks_due_today()
  else if (diff === 1) day = m.tasks_due_tomorrow()
  else if (diff === -1) day = m.tasks_due_yesterday()
  else if (diff > 1 && diff < 7) day = intl(Intl.DateTimeFormat, { weekday: 'short' }).format(date)
  else day = formatDate(date, { short: task.due_date.slice(0, 4) === today.slice(0, 4) })
  return task.due_time ? `${day} ${formatTime(`${task.due_date}T${task.due_time}`)}` : day
}

/**
 * Unfinished and past due. Whole days are counted by the Program's `today` so a page that stays
 * open past midnight marks the day before as overdue without asking again; a task due earlier
 * today at a set time is overdue as the backend said when it sent the task.
 */
export function isOverdue(
  task: Pick<Task, 'due_date' | 'overdue' | 'completed_at'>,
  today: string,
): boolean {
  if (task.completed_at !== null || task.due_date === null) return false
  return task.due_date < today || task.overdue
}
