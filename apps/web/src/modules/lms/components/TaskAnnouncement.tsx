import type { AnnouncementTasks } from '@semestra/api-client'
import { lmsAnnouncementTasksOptions } from '@semestra/api-client/react-query'
import { Megaphone } from 'lucide-react'
import type { TaskLink } from '@/modules/tasks/types'
import { m } from '@/paraglide/messages'
import { announcementPath } from '../announcements'

/**
 * A to-do's way back to the announcement it was made from (M09 §4.3, contributed to
 * `tasks.links`). One deleted on the platform since still leads there: the page says so.
 */
export const taskAnnouncementLink: TaskLink = {
  id: 'lms.announcement',
  icon: Megaphone,
  label: () => m.lms_announcement_task_link(),
  action: () => m.lms_announcement_task_link_action(),
  query: ({ programId }) => lmsAnnouncementTasksOptions({ path: { program_id: programId } }),
  open: (task, data, router) => {
    const found = (data as AnnouncementTasks).items.find((t) => t.task_id === task.id)
    if (!found) return null
    const scope = { kind: 'course' as const, programId: task.program_id, courseId: found.course_id }
    return () =>
      void router.navigate({
        to: announcementPath(scope, found.course_id, found.announcement_id),
      })
  },
}
