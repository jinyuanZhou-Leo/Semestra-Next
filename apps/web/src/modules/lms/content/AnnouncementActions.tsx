import type { CourseAnnouncement, Task } from '@semestra/api-client'
import {
  lmsAnnouncementAddTaskMutation,
  lmsAnnouncementFlagMutation,
  tasksItemGetOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Flag, ListChecks, ListPlus } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'
import { IconAction } from '@/components/IconAction'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { coursePath } from '@/modules/academics/paths'
import { useTaskActions } from '@/modules/tasks/actions'
import { type ChipValues, TaskChips } from '@/modules/tasks/components/TaskChips'
import { useCompleting } from '@/modules/tasks/completion'
import { useProgramToday, useTaskSettings } from '@/modules/tasks/queries'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Skeleton } from '@/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { patchAnnouncement } from '../read-state'

type Props = { programId: string; courseId: string; item: CourseAnnouncement }

/**
 * The flag of an announcement (M09 §4.3): the user's own way to find it again, kept in the app
 * only. The lists change at once; a failed change goes back.
 */
export function AnnouncementFlag({ courseId, item }: Omit<Props, 'programId'>) {
  const queryClient = useQueryClient()
  const { mutate } = useMutation({
    ...lmsAnnouncementFlagMutation(),
    onMutate: ({ body }) => {
      patchAnnouncement(queryClient, courseId, item.external_id, { flagged: body.flagged })
    },
    onError: (error, { body }) => {
      patchAnnouncement(queryClient, courseId, item.external_id, { flagged: !body.flagged })
      toastError(error)
    },
  })
  const flagged = item.flagged ?? false
  return (
    <IconAction
      label={flagged ? m.lms_announcement_unflag() : m.lms_announcement_flag()}
      aria-pressed={flagged}
      onClick={() =>
        mutate({
          path: { course_id: courseId, announcement_id: item.external_id },
          body: { flagged: !flagged },
        })
      }
    >
      <Flag aria-hidden className={cn(flagged && 'fill-current text-primary')} />
    </IconAction>
  )
}

/**
 * "Add to to-dos" for an announcement (M09 §4.3): a to-do in its course that links back to it.
 * Once it has one, the button shows that to-do instead, to check off or change in place.
 */
export function AnnouncementTodo(props: Props) {
  const [open, setOpen] = useState(false)
  const made = props.item.task_id ?? null
  const label = made ? m.lms_announcement_view_task() : m.lms_announcement_add_task()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} />} />
          }
        >
          {made ? <ListChecks aria-hidden className="text-primary" /> : <ListPlus aria-hidden />}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80">
        {made ? (
          <MadeTask {...props} taskId={made} onClose={() => setOpen(false)} />
        ) : (
          <NewTask {...props} onDone={() => setOpen(false)} />
        )}
      </PopoverContent>
    </Popover>
  )
}

function NewTask({ programId, courseId, item, onDone }: Props & { onDone: () => void }) {
  const fid = useId()
  const queryClient = useQueryClient()
  const today = useProgramToday(programId)
  const settings = useTaskSettings(programId)
  const [title, setTitle] = useState(item.title)
  const [touched, setTouched] = useState(false)
  const [values, setValues] = useState<ChipValues>(() => ({
    due_date: null,
    due_time: null,
    repeat: null,
    priority: settings.default_priority,
    course_id: courseId,
    flagged: false,
  }))
  const add = useMutation({
    ...lmsAnnouncementAddTaskMutation(),
    onSuccess: (task) => {
      patchAnnouncement(queryClient, courseId, item.external_id, { task_id: task.id })
      onDone()
    },
    onError: toastError,
  })
  const missing = title.trim() === ''
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (missing) return
    add.mutate({
      path: { course_id: courseId, announcement_id: item.external_id },
      body: {
        title: title.trim(),
        due_date: values.due_date,
        due_time: values.due_date ? values.due_time : null,
        repeat: values.due_date ? values.repeat : null,
        priority: values.priority,
        flagged: values.flagged,
      },
    })
  }
  return (
    <form noValidate onSubmit={submit} className="grid gap-3">
      <Field data-invalid={(touched && missing) || undefined}>
        <FieldLabel htmlFor={`${fid}-title`}>{m.lms_announcement_task_title()}</FieldLabel>
        <Input
          id={`${fid}-title`}
          aria-invalid={(touched && missing) || undefined}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {touched && missing ? <FieldError>{m.common_required()}</FieldError> : null}
      </Field>
      <TaskChips
        task={values}
        courses={[]}
        today={today}
        hideCourse
        overdue={values.due_date !== null && values.due_date < today}
        onChange={(body) => setValues((current) => ({ ...current, ...body }) as ChipValues)}
      />
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={add.isPending}>
          {m.lms_announcement_task_add()}
        </Button>
      </div>
    </form>
  )
}

function MadeTask({ programId, taskId, onClose }: Props & { taskId: string; onClose: () => void }) {
  const task = useQuery(tasksItemGetOptions({ path: { task_id: taskId } }))
  const navigate = useNavigate()
  if (!task.data) {
    return (
      <div className="grid gap-3">
        <Skeleton className="h-9" />
        <Skeleton className="h-6 w-2/3" />
      </div>
    )
  }
  const openInTasks = () => {
    onClose()
    const t = task.data
    const page = t.course_id ? coursePath(programId, t.course_id, 'tasks') : `/p/${programId}/tasks`
    void navigate({ to: `${page}?task=${encodeURIComponent(t.id)}` })
  }
  return (
    <div className="grid gap-3">
      <TaskEditor key={task.data.id} task={task.data} programId={programId} />
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" onClick={openInTasks}>
          {m.tasks_open_in_tasks()}
        </Button>
      </div>
    </div>
  )
}

/** The to-do itself: check it off, rename it, change its date, priority and flag in place. */
function TaskEditor({ task, programId }: { task: Task; programId: string }) {
  const today = useProgramToday(programId)
  const { actions } = useTaskActions()
  const completing = useCompleting(task.id)
  const done = task.completed_at !== null || completing !== null
  const [title, setTitle] = useState(task.title)
  const saveTitle = () => {
    const next = title.trim()
    if (!next) setTitle(task.title)
    else if (next !== task.title) void actions.update(task.id, { title: next })
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <Checkbox
          checked={done}
          aria-label={m.tasks_complete({ title: task.title })}
          className="task-check size-4.5 shrink-0 rounded-full"
          onCheckedChange={(checked) => void actions.complete(task.id, checked)}
        />
        <Input
          aria-label={m.tasks_title_label()}
          value={title}
          className={cn(done && 'text-muted-foreground line-through')}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveTitle()
          }}
        />
      </div>
      <TaskChips
        task={task}
        courses={[]}
        today={today}
        hideCourse
        overdue={task.overdue && !done}
        done={task.completed_at !== null}
        onChange={(body) => void actions.update(task.id, body)}
      />
    </>
  )
}
