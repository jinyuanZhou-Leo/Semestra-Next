import type { CourseAnnouncement, Task } from '@semestra/api-client'
import {
  lmsAnnouncementAddTaskMutation,
  lmsFlagSetMutation,
  tasksItemGetOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CircleAlert, Flag, ListChecks, ListPlus } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'
import { markUpToDate, requestIdOf, withRequestId } from '@/app/own-requests'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { coursePath } from '@/modules/academics/paths'
import { useTaskActions } from '@/modules/tasks/actions'
import { TaskListPresence } from '@/modules/tasks/components/presence'
import { type ChipValues, TaskChips } from '@/modules/tasks/components/TaskChips'
import { type EditFocus, TaskRow } from '@/modules/tasks/components/TaskRow'
import { TITLE_MAX } from '@/modules/tasks/limits'
import { useProgramToday, useTaskSettings } from '@/modules/tasks/queries'
import { m } from '@/paraglide/messages'
import { Alert, AlertTitle } from '@/ui/alert'
import { Button } from '@/ui/button'
import { Field, FieldError, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Skeleton } from '@/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { markAnnouncementsUpToDate, patchAnnouncement } from '../read-state'

type Props = { programId: string; courseId: string; item: CourseAnnouncement }

/**
 * The flag of an announcement (M09 §4.7): the user's own way to find it again, kept in the app
 * only. The lists change at once; a failed change goes back. `labelled`: the button says what it
 * does (a phone has no tooltips).
 */
export function AnnouncementFlag({
  courseId,
  item,
  labelled,
}: Omit<Props, 'programId'> & { labelled?: boolean }) {
  const queryClient = useQueryClient()
  const { mutate } = useMutation({
    ...withRequestId(lmsFlagSetMutation()),
    onMutate: ({ body }) => {
      patchAnnouncement(queryClient, courseId, item.external_id, { flagged: body.flagged })
    },
    // A flag changes no unread count either.
    onSuccess: (_data, variables) => {
      const id = requestIdOf(variables)
      markAnnouncementsUpToDate(queryClient, id, courseId)
      markUpToDate(queryClient, id, { queryKey: [{ _id: 'lmsAnnouncementUnread' }] })
    },
    onError: (error, { body }) => {
      patchAnnouncement(queryClient, courseId, item.external_id, { flagged: !body.flagged })
      toastError(error)
    },
  })
  const flagged = item.flagged ?? false
  const label = flagged ? m.lms_announcement_unflag() : m.lms_announcement_flag()
  const toggle = () =>
    mutate({
      path: { course_id: courseId, announcement_id: item.external_id },
      body: { flagged: !flagged },
    })
  const icon = <Flag aria-hidden className={cn(flagged && 'fill-current text-primary')} />
  if (labelled) {
    return (
      <Button variant="ghost" size="sm" aria-pressed={flagged} onClick={toggle}>
        {icon}
        {label}
      </Button>
    )
  }
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={flagged}
      onClick={toggle}
    >
      {icon}
    </Button>
  )
}

/** The to-do made from the announcement, read with it so it shows at once when opened. */
export function useAnnouncementTask(item: CourseAnnouncement) {
  const taskId = item.task_id ?? null
  return useQuery({
    ...tasksItemGetOptions({ path: { task_id: taskId ?? '' } }),
    enabled: taskId !== null,
  })
}

/**
 * "Add to to-dos" for an announcement (M09 §4.7): a to-do in its course that links back to it.
 * Once it has one, the button shows that to-do instead, as its row in the to-do list.
 */
export function AnnouncementTodo(props: Props) {
  const [open, setOpen] = useState(false)
  const made = props.item.task_id ?? null
  const task = useAnnouncementTask(props.item)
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
      <PopoverContent align="end" className="w-96">
        {made ? (
          <MadeTask
            programId={props.programId}
            task={task.data}
            failed={task.isError}
            onClose={() => setOpen(false)}
          />
        ) : (
          <AnnouncementTaskForm {...props} onDone={() => setOpen(false)} />
        )}
      </PopoverContent>
    </Popover>
  )
}

/** The new to-do: its title (the announcement's, to change) and the usual chips. */
export function AnnouncementTaskForm({
  programId,
  courseId,
  item,
  onDone,
}: Props & { onDone: () => void }) {
  const fid = useId()
  const queryClient = useQueryClient()
  const today = useProgramToday(programId)
  const settings = useTaskSettings(programId)
  const [title, setTitle] = useState(() => item.title.slice(0, TITLE_MAX))
  const [touched, setTouched] = useState(false)
  const [values, setValues] = useState<ChipValues>(() => ({
    due_date: null,
    due_time: null,
    repeat: null,
    priority: settings.default_priority,
    course_id: courseId,
    flagged: false,
    location: null,
  }))
  const add = useMutation({
    ...withRequestId(lmsAnnouncementAddTaskMutation()),
    onSuccess: (task, variables) => {
      queryClient.setQueryData(tasksItemGetOptions({ path: { task_id: task.id } }).queryKey, task)
      patchAnnouncement(queryClient, courseId, item.external_id, { task_id: task.id })
      markAnnouncementsUpToDate(queryClient, requestIdOf(variables), courseId)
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
        location: values.location,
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
          maxLength={TITLE_MAX}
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

/**
 * The to-do as its row in the to-do list (`TaskRow`): checked off, edited in place and changed
 * by its chips the same way; its menu opens it in the to-do page or deletes it.
 */
function MadeTask({
  programId,
  task,
  failed,
  onClose,
}: {
  programId: string
  task: Task | undefined
  failed: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const today = useProgramToday(programId)
  const { actions } = useTaskActions()
  const [editing, setEditing] = useState<EditFocus | null>(null)
  const deleting = useDialogTarget<Task>()
  const openInTasks = () => {
    if (!task) return
    onClose()
    const page = task.course_id
      ? coursePath(programId, task.course_id, 'tasks')
      : `/p/${programId}/tasks`
    void navigate({ to: `${page}?task=${encodeURIComponent(task.id)}` })
  }
  return (
    <div className="grid gap-2">
      {task ? (
        <ul className="-mx-2">
          <TaskListPresence>
            <TaskRow
              task={task}
              courses={[]}
              today={today}
              selected={false}
              onSelect={() => undefined}
              editing={editing}
              onStartEdit={(_id, focus) => setEditing(focus)}
              onStopEdit={() => setEditing(null)}
              onEdit={openInTasks}
              onDelete={() => deleting.show(task)}
              actions={actions}
              hideCourse
            />
          </TaskListPresence>
        </ul>
      ) : failed ? (
        <Alert variant="destructive">
          <CircleAlert aria-hidden />
          <AlertTitle>{m.common_load_failed()}</AlertTitle>
        </Alert>
      ) : (
        <Skeleton className="h-11" />
      )}
      <div className="flex justify-end">
        <Button type="button" variant="outline" size="sm" disabled={!task} onClick={openInTasks}>
          {m.tasks_open_in_tasks()}
        </Button>
      </div>
      <ConfirmDialog
        {...deleting.props}
        title={m.tasks_delete_title()}
        description={m.tasks_delete_description({ title: deleting.target?.title ?? '' })}
        confirmLabel={m.common_delete()}
        onConfirm={() => {
          const id = deleting.target?.id
          deleting.close()
          if (id) void actions.remove(id)
        }}
      />
    </div>
  )
}
