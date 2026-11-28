import type { ReactNode, RefObject } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Course, Task, TaskUpdateInputBody } from '@semestra/api-client'
import { Flag, GripVertical, MoreHorizontal, PanelRight, Repeat2, Trash2 } from 'lucide-react'
import { memo, useEffect, useEffectEvent, useRef, useState } from 'react'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import type { TaskActions } from '../actions'
import { useCompleting } from '../completion'
import { focusAt, useEditorExit } from './editor-exit'
import { MotionLi, useRowPresence } from './presence'
import { dueLabel } from '../due'
import { fullRepeat, repeatText } from '../repeat'
import { PRIORITIES, type ShownPriority, shownPriority } from '../types'
import { TaskLinks } from './TaskLinks'
import { PRIORITY_NAMES, PriorityMarks, TaskPriority } from './priority'
import { CourseMenuItems, TaskChips } from './TaskChips'
import type { VirtualRow } from './VirtualTaskList'
import { NOTES_MAX, TITLE_MAX } from '../limits'

/** Where the cursor goes when a row opens for editing: the field, and the caret in it. */
export type EditFocus = { field: 'title' | 'notes'; caret?: number }

/** The text offset under a click, so the field opens with the caret where the user clicked. */
function caretAt(event: React.MouseEvent): number | undefined {
  if (event.detail === 0) return undefined // keyboard: the caret goes to the end
  const pos = document.caretPositionFromPoint?.(event.clientX, event.clientY)
  if (pos) return pos.offset
  // Safari before 26 only has the older API.
  const legacy = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  return legacy.caretRangeFromPoint?.(event.clientX, event.clientY)?.startOffset
}

/**
 * The open row (M05 §5.1), like Reminders: the title and notes are edited where they are, the
 * property chips save right away. Enter or a click outside saves and closes; Esc throws away the
 * title and notes changes; a title left empty deletes the task without asking.
 */
function RowEditor({
  task,
  courses,
  today,
  hideCourse,
  focus,
  rowRef,
  actions,
  onClose,
}: {
  task: Task
  courses: readonly Course[]
  today: string
  hideCourse?: boolean
  focus: EditFocus
  rowRef: RefObject<HTMLLIElement | null>
  actions: TaskActions
  /** `refocus`: closed from the keyboard, so focus goes back to the row's title. */
  onClose: (refocus: boolean) => void
}) {
  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes)
  const closed = useRef(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const notesRef = useRef<HTMLTextAreaElement>(null)
  // As the row opens: the field and caret where the click was.
  useEffect(() => {
    focusAt(focus.field === 'title' ? titleRef.current : notesRef.current, focus.caret)
  }, [focus.field, focus.caret])
  /** The title and notes edits; an empty title is left out (closing deletes instead). */
  const draftBody = () => {
    const body: TaskUpdateInputBody = {}
    const nextTitle = title.trim()
    if (nextTitle && nextTitle !== task.title) body.title = nextTitle
    if (notes !== task.notes) body.notes = notes
    return body
  }
  const finish = (save: boolean, refocus = false) => {
    if (closed.current) return
    closed.current = true
    onClose(refocus)
    if (!save) return
    if (!title.trim()) {
      void actions.remove(task.id)
      return
    }
    const body = draftBody()
    if (Object.keys(body).length > 0) void actions.update(task.id, body)
  }
  // The row can go away while open: checked off, or moved out of a filtered list by a chip.
  // What was typed is saved then too (never a delete: the user did not close it), and the row
  // stops being the open one, so it does not open by itself if it comes back.
  const saveOnUnmount = useEffectEvent(() => {
    if (closed.current) return
    const body = draftBody()
    if (Object.keys(body).length > 0) void actions.update(task.id, body)
    // Strict Mode runs this cleanup once on mount too; only a row that really left (its node
    // detached) stops being open.
    queueMicrotask(() => {
      if (!rowRef.current) onClose(false)
    })
  })
  useEffect(() => () => saveOnUnmount(), [])
  // Esc anywhere in the row (a chip included) throws the title and notes edits away.
  useEditorExit(rowRef, { onLeave: () => finish(true), onEscape: () => finish(false, true) })

  const keys = (event: React.KeyboardEvent, enterSaves: boolean) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && (enterSaves || event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      finish(true, true)
    }
  }
  return (
    <>
      <input
        ref={titleRef}
        aria-label={m.tasks_title_label()}
        className="block w-full bg-transparent p-0 text-base font-medium outline-none"
        value={title}
        maxLength={TITLE_MAX}
        readOnly={task.assessment_id !== null}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => keys(event, true)}
      />
      <textarea
        ref={notesRef}
        aria-label={m.tasks_notes_label()}
        placeholder={m.tasks_notes_label()}
        rows={Math.min(Math.max(notes.split('\n').length, 1), 8)}
        maxLength={NOTES_MAX}
        className="block w-full resize-none bg-transparent p-0 text-sm text-muted-foreground outline-none placeholder:text-muted-foreground/70"
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        onKeyDown={(event) => keys(event, false)}
      />
      <div className="flex flex-wrap items-center gap-1.5 pt-1.5 pb-0.5">
        <TaskChips
          task={task}
          courses={courses}
          today={today}
          hideCourse={hideCourse}
          overdue={task.overdue && task.completed_at === null}
          managed={task.assessment_id !== null}
          onChange={(body) => void actions.update(task.id, body)}
        />
        <TaskLinks task={task} shape="pill" />
      </div>
    </>
  )
}

/** A repeating task's mark after its due date; the repeat in words on hover. */
function RepeatMark({ repeat }: { repeat: NonNullable<Task['repeat']> }) {
  const text = repeatText(fullRepeat(repeat))
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Repeat2 aria-hidden className="size-3.5" />
        <span className="sr-only">{text}</span>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}

function CourseTag({
  task,
  courses,
  actions,
}: {
  task: Task
  courses: readonly Course[]
  actions: TaskActions
}) {
  const course = courses.find((c) => c.id === task.course_id)
  if (!course) return null
  const dot = (
    <>
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: courseColor(course) }}
      />
      <span className="truncate">{courseLabel(course)}</span>
    </>
  )
  // An assessment's task stays in the assessment's course.
  if (task.assessment_id !== null) {
    return (
      <Badge variant="outline" className="max-w-40 shrink-0 border-0 bg-muted/70">
        {dot}
      </Badge>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Badge
            variant="outline"
            render={<button type="button" aria-label={m.tasks_course_label()} />}
            onClick={(event) => event.stopPropagation()}
            className={cn('max-w-40 shrink-0 cursor-pointer border-0 bg-muted/70')}
          />
        }
      >
        {dot}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
        <CourseMenuItems
          courseId={task.course_id}
          courses={courses}
          onPick={(courseId) => void actions.update(task.id, { course_id: courseId })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type Sortable = {
  setNodeRef: (node: HTMLElement | null) => void
  style: React.CSSProperties
  dragging: boolean
  handle: ReactNode
}

type Props = {
  task: Task
  courses: readonly Course[]
  /** The Program's today (`useProgramToday`), for "Today"/"Tomorrow" labels. */
  today: string
  selected: boolean
  // The callbacks take the task's id, so one function serves every row and a row whose own
  // props are unchanged is skipped when the list re-renders (`memo`).
  onSelect: (taskId: string) => void
  /** Set while the row is open for editing in place; only one row is open at a time. */
  editing: EditFocus | null
  onStartEdit: (taskId: string, focus: EditFocus) => void
  onStopEdit: (taskId: string) => void
  /** Opens the task in the side panel. */
  onEdit: (taskId: string) => void
  /** Asks to delete the task. */
  onDelete: (taskId: string) => void
  actions: TaskActions
  /** Set while the list can be reordered by dragging. */
  sortable?: Sortable
  /** Hide the course tag when the whole list is one course. */
  hideCourse?: boolean
  /** Set when the row is in a `VirtualTaskList`, which measures it. */
  virtual?: VirtualRow
}

/**
 * One task (M05 §5.1): check, title, course tag, due date, priority flag and star, and a way to
 * what it came from (`tasks.links`). A click on the title or the note opens the row in place
 * (`RowEditor`); the ⋯ menu opens the side panel with every field, changes the priority and
 * deletes.
 */
export const TaskRow = memo(function TaskRow({
  task,
  courses,
  today,
  selected,
  onSelect,
  editing,
  onStartEdit,
  onStopEdit,
  onEdit,
  onDelete,
  actions,
  sortable,
  hideCourse,
  virtual,
}: Props) {
  const rowRef = useRef<HTMLLIElement | null>(null)
  // Set when the editor closes from the keyboard; the title button takes focus as it returns.
  const refocusTitle = useRef(false)
  // Just checked off: shown done, still in its place until it is saved (`completion.ts`).
  const completing = useCompleting(task.id)
  const done = task.completed_at !== null || completing !== null
  const note = task.notes.split('\n')[0]?.trim()
  const start = (field: EditFocus['field']) => (event: React.MouseEvent) => {
    event.stopPropagation()
    onSelect(task.id)
    onStartEdit(task.id, { field, caret: caretAt(event) })
  }
  // Bound once per row: a new ref callback each render would have the list measure it again.
  const setNodeRef = sortable?.setNodeRef
  const measure = virtual?.measure
  // Opens in place when just added, closes up as it leaves (checked off, deleted, moved away).
  const presence = useRowPresence(task.id, { enter: virtual?.enter, padY: 10 })
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- the row selects; every control in it is a real button
    <MotionLi
      {...presence}
      ref={(node) => {
        rowRef.current = node
        setNodeRef?.(node)
        measure?.(node)
      }}
      data-index={virtual?.index}
      aria-setsize={virtual?.count}
      aria-posinset={virtual ? virtual.index + 1 : undefined}
      style={sortable?.style}
      data-selected={selected || undefined}
      data-editing={editing ? true : undefined}
      data-task-id={task.id}
      data-completing={completing ?? undefined}
      onClick={() => onSelect(task.id)}
      className={cn(
        'group/row flex items-start gap-3 rounded-2xl px-3 py-2.5 hover:bg-muted/40 data-selected:bg-muted/70 data-editing:bg-muted/70',
        sortable?.dragging && 'relative z-10 bg-card shadow-md ring-1 ring-foreground/10',
      )}
    >
      <Checkbox
        checked={done}
        aria-label={m.tasks_complete({ title: task.title })}
        className="task-check mt-0.5 size-5 rounded-full"
        onClick={(event) => event.stopPropagation()}
        onCheckedChange={(checked) => {
          // The row leaves the list; the editor saves what was typed as it goes.
          if (editing) onStopEdit(task.id)
          void actions.complete(task.id, checked)
        }}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {editing ? (
          <RowEditor
            task={task}
            courses={courses}
            today={today}
            hideCourse={hideCourse}
            focus={editing}
            rowRef={rowRef}
            actions={actions}
            onClose={(refocus) => {
              refocusTitle.current = refocus
              onStopEdit(task.id)
            }}
          />
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-1.5">
              <TaskPriority priority={task.priority} />
              <button
                ref={(el) => {
                  if (el && refocusTitle.current) {
                    refocusTitle.current = false
                    el.focus()
                  }
                }}
                type="button"
                aria-label={m.tasks_edit_title({ title: task.title })}
                className={cn(
                  'task-title min-w-0 cursor-text truncate rounded-sm text-left text-base font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  done && 'text-muted-foreground',
                  // Struck through by a drawn line while it waits (theme.css).
                  done && !completing && 'line-through',
                )}
                onClick={start('title')}
              >
                {task.title}
              </button>
              {task.flagged ? (
                <Flag
                  aria-label={m.tasks_flagged()}
                  className="size-3.5 shrink-0 fill-current text-primary"
                />
              ) : null}
            </div>
            {/* Gone when it has nothing to show (a link renders nothing for most tasks). */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground empty:hidden">
              {note ? (
                <button
                  type="button"
                  aria-label={m.tasks_edit_notes({ title: task.title })}
                  className="max-w-full cursor-text truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={start('notes')}
                >
                  {note}
                </button>
              ) : null}
              {task.due_date ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 tabular-nums',
                    task.overdue && !done && 'text-destructive',
                  )}
                >
                  {dueLabel(task, today)}
                  {task.repeat ? <RepeatMark repeat={task.repeat} /> : null}
                </span>
              ) : null}
              {hideCourse ? null : <CourseTag task={task} courses={courses} actions={actions} />}
              <TaskLinks task={task} shape="pill" />
            </div>
          </>
        )}
      </div>
      {/* Revealed on hover, focus, selection or editing; always shown where there is no hover (touch). */}
      <div className="flex shrink-0 items-center opacity-0 group-hover/row:opacity-100 group-data-selected/row:opacity-100 group-data-editing/row:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100">
        {/* While open, the flag chip under the title takes its place. */}
        {editing ? null : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={task.flagged ? m.tasks_unflag() : m.tasks_flag()}
                  aria-pressed={task.flagged}
                  className="text-muted-foreground"
                  onClick={(event) => {
                    event.stopPropagation()
                    void actions.update(task.id, { flagged: !task.flagged })
                  }}
                />
              }
            >
              <Flag aria-hidden className={cn(task.flagged && 'fill-current text-primary')} />
            </TooltipTrigger>
            <TooltipContent>{task.flagged ? m.tasks_unflag() : m.tasks_flag()}</TooltipContent>
          </Tooltip>
        )}
        <RowMenu
          task={task}
          onEdit={() => onEdit(task.id)}
          onDelete={() => onDelete(task.id)}
          actions={actions}
        />
        {sortable?.handle}
      </div>
    </MotionLi>
  )
})

function RowMenu({
  task,
  onEdit,
  onDelete,
  actions,
}: {
  task: Task
  onEdit: () => void
  onDelete: () => void
  actions: TaskActions
}) {
  const label = m.tasks_row_menu({ title: task.title })
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={label}
                  className="text-muted-foreground"
                  onClick={(event) => event.stopPropagation()}
                />
              }
            />
          }
        >
          <MoreHorizontal aria-hidden />
        </TooltipTrigger>
        <TooltipContent>{m.tasks_more()}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onEdit}>
            <PanelRight aria-hidden />
            {m.tasks_edit_details()}
          </DropdownMenuItem>
          <TaskLinks task={task} shape="item" />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <PriorityMarks level={shownPriority(task.priority)} placeholder />
              {m.tasks_priority_field()}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={shownPriority(task.priority)}
                onValueChange={(value) => {
                  const next = value as ShownPriority
                  if (next !== shownPriority(task.priority)) {
                    void actions.update(task.id, { priority: next })
                  }
                }}
              >
                {PRIORITIES.map((p) => (
                  <DropdownMenuRadioItem key={p} value={p}>
                    <PriorityMarks level={p} />
                    {PRIORITY_NAMES[p]()}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        {/* An assessment's task goes only with its assessment. */}
        {task.assessment_id === null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Trash2 aria-hidden />
                {m.common_delete()}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A row that can be dragged to a new place in the list. */
export const SortableTaskRow = memo(function SortableTaskRow(props: Omit<Props, 'sortable'>) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.task.id })
  return (
    <TaskRow
      {...props}
      sortable={{
        setNodeRef,
        style: { transform: CSS.Translate.toString(transform), transition },
        dragging: isDragging,
        handle: (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  ref={setActivatorNodeRef}
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.tasks_move({ title: props.task.title })}
                  className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
                  onClick={(event) => event.stopPropagation()}
                  {...attributes}
                  {...listeners}
                />
              }
            >
              <GripVertical aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{m.tasks_drag()}</TooltipContent>
          </Tooltip>
        ),
      }}
    />
  )
})
