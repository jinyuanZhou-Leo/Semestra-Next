import type { Task } from '@semestra/api-client'
import { TZDate } from '@date-fns/tz'

/**
 * When what the backend says about the tasks next changes by itself, as an instant (ms): the end
 * of the Program's day (today's tasks, "due today" lists and counts move on) or a moment today a
 * task with a time passes and turns overdue (a second later, as it is overdue strictly after it).
 * Null when nothing will.
 */
export function nextDueChange(
  tasks: readonly Task[],
  timezone: string,
  now: number,
): number | null {
  const at = new TZDate(now, timezone)
  const [year, month, day] = [at.getFullYear(), at.getMonth(), at.getDate()]
  const today = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  let next = new TZDate(year, month, day + 1, timezone).getTime()
  for (const task of tasks) {
    if (task.completed_at !== null || task.overdue) continue
    if (task.due_date !== today || task.due_time === null) continue
    const [h = 0, m = 0, s = 0] = task.due_time.split(':').map(Number)
    const due = new TZDate(year, month, day, h, m, s, timezone).getTime() + 1000
    if (due > now && due < next) next = due
  }
  return next
}
