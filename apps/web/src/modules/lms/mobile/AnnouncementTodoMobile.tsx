import type { CourseAnnouncement } from '@semestra/api-client'
import { ListChecks, ListPlus } from 'lucide-react'
import { useState } from 'react'
import { useCourses } from '@/modules/academics/queries'
import { useTaskActions } from '@/modules/tasks/actions'
import { TaskSheet } from '@/modules/tasks/mobile/TaskSheet'
import { useTaskLists } from '@/modules/tasks/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { AnnouncementTaskForm, useAnnouncementTask } from '../content/AnnouncementActions'

/**
 * "Add to to-dos" on a phone (M09 §4.7, M17): the button says what it does; the to-do made from
 * the announcement opens in the phone's own to-do drawer, as it does in the to-do list.
 */
export function AnnouncementTodoMobile({
  programId,
  courseId,
  item,
}: {
  programId: string
  courseId: string
  item: CourseAnnouncement
}) {
  const task = useAnnouncementTask(item)
  const courses = useCourses(programId).data?.items ?? []
  const lists = useTaskLists(programId).data?.items ?? []
  const { actions } = useTaskActions()
  const [adding, setAdding] = useState(false)
  const [viewing, setViewing] = useState(false)
  if (item.task_id) {
    return (
      <>
        <Button variant="ghost" size="sm" disabled={!task.data} onClick={() => setViewing(true)}>
          <ListChecks aria-hidden className="text-primary" />
          {m.lms_announcement_view_task()}
        </Button>
        {task.data ? (
          <TaskSheet
            key={task.data.id}
            task={task.data}
            courses={courses}
            lists={lists}
            actions={actions}
            open={viewing}
            onClose={() => setViewing(false)}
          />
        ) : null}
      </>
    )
  }
  return (
    <Popover open={adding} onOpenChange={setAdding}>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>
        <ListPlus aria-hidden />
        {m.lms_announcement_add_task()}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[calc(100vw-2rem)]">
        <AnnouncementTaskForm
          programId={programId}
          courseId={courseId}
          item={item}
          onDone={() => setAdding(false)}
        />
      </PopoverContent>
    </Popover>
  )
}
