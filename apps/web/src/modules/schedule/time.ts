import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { useSyncExternalStore } from 'react'

/**
 * Calendar times are shown in the Program's time zone, whatever the browser's is (M04 §2).
 * FullCalendar works in browser-local `Date`s, so it is fed the Program's wall-clock times as
 * naive ISO strings ("2026-03-02T10:00:00") and its `Date`s are read back the same way.
 */

const WALL = "yyyy-MM-dd'T'HH:mm:ss"

/** UTC instant → wall-clock time in `tz`, as a naive ISO string. */
export function toWall(iso: string, tz: string): string {
  return format(new TZDate(iso, tz), WALL)
}

/** A browser-local `Date` (FullCalendar's) as the naive ISO wall-clock string it holds. */
export function wall(local: Date): string {
  return format(local, WALL)
}

/** The calendar day of an instant in `tz`, as `yyyy-MM-dd`. */
export function wallDate(iso: string, tz: string): string {
  return format(new TZDate(iso, tz), 'yyyy-MM-dd')
}

/** "HH:MM" of a wall-clock `Date`. */
export function hhmm(local: Date): string {
  return format(local, 'HH:mm')
}

/** Today's date in `tz` (at `now`, ms). */
export function todayIn(tz: string, now: number = Date.now()): string {
  return format(new TZDate(now, tz), 'yyyy-MM-dd')
}

/** Now (at `now`, ms) as `tz`'s wall clock, in a browser-local `Date` (what chrono and date-fns read). */
export function wallNow(tz: string, now: number = Date.now()): Date {
  return new Date(format(new TZDate(now, tz), WALL))
}

/** How often the clock is looked at: a new day is noticed within this long after midnight. */
export const CLOCK_TICK_MS = 30_000
const watchers = new Set<() => void>()
let timer: number | undefined

/**
 * One interval for every reader of the clock (the day, the tasks' `TaskDueWatcher`), running
 * while any is mounted. Each tick reads the wall clock afresh, so after the computer slept the
 * first tick sees the time it woke to. A page out of sight ticks less often, so it looks as soon
 * as it is seen again.
 */
const notifyWatchers = () => {
  for (const notify of watchers) notify()
}

export function onClockTick(onChange: () => void): () => void {
  watchers.add(onChange)
  if (timer === undefined) {
    timer = window.setInterval(notifyWatchers, CLOCK_TICK_MS)
    document.addEventListener('visibilitychange', notifyWatchers)
  }
  return () => {
    watchers.delete(onChange)
    if (watchers.size === 0) {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', notifyWatchers)
      timer = undefined
    }
  }
}

/**
 * Today's date in `tz` ('' until the zone is known), moving on when the day does, also on a page
 * left open past midnight. It only reads the date: what to read again then is up to the data's
 * own module (the tasks module's `TaskDueWatcher`).
 */
export function useTodayIn(tz: string | undefined): string {
  return useSyncExternalStore(onClockTick, () => (tz ? todayIn(tz) : ''))
}
