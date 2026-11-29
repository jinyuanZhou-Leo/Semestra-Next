import type { LucideIcon } from 'lucide-react'
import type { ComponentType } from 'react'
import type { Message } from '@/app/extensions'

/**
 * Extension point `schedule.meetingImportSources` (M04 §5.3): ways to add meetings to a course
 * from elsewhere, listed in the course's schedule page. M08 contributes ICS and screenshots.
 * `launch` runs the import (its own dialog or review screen) and resolves when it is done.
 */
export type MeetingImportSource = {
  id: string
  title: Message
  icon: LucideIcon
  description?: Message
  /** Shown instead of `description`: e.g. where an import from this source stands. */
  Detail?: ComponentType<{ programId: string; courseId: string; termId: string }>
  launch: (ctx: { programId: string; courseId: string; termId: string }) => Promise<void>
}

export const MEETING_IMPORT_SOURCES = 'schedule.meetingImportSources'

/**
 * A section of the phone's Today (M17 §4.3), between today's classes and the tasks: habits to
 * check in. Shown only for today, not for other days of the week strip.
 */
export type MobileTodaySection = {
  id: string
  order: number
  component: ComponentType<{ programId: string }>
}

export const MOBILE_TODAY_SECTIONS = 'schedule.mobileTodaySections'
