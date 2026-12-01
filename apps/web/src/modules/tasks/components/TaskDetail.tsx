import type { Course, Task, TaskList } from '@semestra/api-client'
import { CalendarDays, Clock2, Repeat2, Trash2, X } from 'lucide-react'
import { Suspense, useState } from 'react'
import { useHotkey } from '@/app/hotkeys'
import { useExtensions } from '@/app/registry'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FieldOrigins } from '@/components/FieldOrigins'
import { formatDate, formatTime } from '@/lib/format'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { dayDate, isoDay } from '@/lib/day'
import { calendarLocale } from '@/lib/calendar'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Calendar } from '@/ui/calendar'
import { Collapsible, CollapsibleContent } from '@/ui/collapsible'
import { COLLAPSE } from '@/lib/collapse'
import { Field, FieldLabel, FieldTitle } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { TIME_INPUT } from '@/lib/time-input'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/ui/sheet'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Switch } from '@/ui/switch'
import { Textarea } from '@/ui/textarea'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import type { TaskActions } from '../actions'
import {
  PRIORITIES,
  type Priority,
  type ShownPriority,
  shownPriority,
  TASK_DETAIL_SECTIONS,
  type TaskDetailSection,
} from '../types'
import { PRIORITY_NAMES, PriorityMarks } from './priority'
import { EndRepeatPicker, RepeatMenu } from './RepeatMenu'
import { fullRepeat, type Repeat, repeatLabel } from '../repeat'
import { LOCATION_MAX, NOTES_MAX, TITLE_MAX } from '../limits'

type Draft = {
  title: string
  notes: string
  location: string
  due_date: string | null
  due_time: string | null
  repeat: Repeat | null
  priority: Priority
  flagged: boolean
  list_id: string | null
  course_id: string | null
}

function draftOf(task: Task): Draft {
  return {
    title: task.title,
    notes: task.notes,
    location: task.location ?? '',
    due_date: task.due_date,
    due_time: task.due_time?.slice(0, 5) ?? null,
    repeat: task.repeat ? fullRepeat(task.repeat) : null,
    priority: task.priority,
    flagged: task.flagged,
    list_id: task.list_id,
    course_id: task.course_id,
  }
}

/**
 * The side panel of a task, opened from the row's ⋯ menu (M05 §5.1). Changes are collected and
 * saved together with the Save button or Cmd/Ctrl+Enter, which also closes the panel; mount it
 * with `key={task.id}` so another task starts fresh.
 */
export function TaskDetail({
  task,
  lists,
  courses,
  actions,
  onClose,
}: {
  task: Task
  lists: readonly TaskList[]
  courses: readonly Course[]
  actions: TaskActions
  onClose: () => void
}) {
  const [draft, setDraft] = useState(() => draftOf(task))
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const base = draftOf(task)
  const changed = (key: keyof Draft) =>
    key === 'repeat'
      ? JSON.stringify(base.repeat) !== JSON.stringify(draft.repeat)
      : base[key] !== draft[key]
  const dirty = (Object.keys(base) as (keyof Draft)[]).some(changed)
  const valid = draft.title.trim().length > 0
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))
  // The repeat fields slide away when the date is cleared; they keep showing the last date meanwhile.
  const [lastDue, setLastDue] = useState(task.due_date)
  const setDue = (due_date: string, due_time?: string | null) => {
    setLastDue(due_date)
    setDraft((c) => ({
      ...c,
      due_date,
      due_time: due_time === undefined ? c.due_time : due_time,
    }))
  }
  const repeatDue = draft.due_date ?? lastDue

  const save = async () => {
    if (!dirty || !valid || saving) return
    setSaving(true)
    const body: Record<string, unknown> = {}
    for (const key of Object.keys(base) as (keyof Draft)[]) {
      if (!changed(key)) continue
      body[key] =
        key === 'title'
          ? draft.title.trim()
          : key === 'location'
            ? draft.location.trim() || null
            : draft[key]
    }
    // Clearing the date clears the time and the repeat with it.
    if (draft.due_date === null) {
      delete body.due_time
      delete body.repeat
    }
    const saved = (await actions.update(task.id, body)) !== undefined
    setSaving(false)
    // Saving finishes the edit; on failure the panel stays open with the changes (the error toasts).
    if (saved) onClose()
  }
  useHotkey('mod+enter', () => void save(), { allowInInputs: true })

  // An announcement's to-do says where it came from with its link instead.
  const source = task.source_kind && SOURCE_NAMES[task.source_kind] ? task.source_kind : null
  // An assessment's task follows it: its title, due date and course change in the gradebook.
  const managed = task.assessment_id !== null
  const taskCourse = courses.find((c) => c.id === task.course_id)
  const sections = useExtensions<TaskDetailSection>(TASK_DETAIL_SECTIONS)
  const listName = (list: TaskList) => list.name
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{m.tasks_details()}</SheetTitle>
          <SheetDescription className="sr-only">{task.title}</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-4 pt-0">
          {managed ? (
            // Title, due date and course follow the assessment: shown, changed in the gradebook.
            <p className="text-base font-medium">{task.title}</p>
          ) : (
            <div className="flex items-center gap-2">
              <Input
                aria-label={m.tasks_title_label()}
                className="h-9 text-base font-medium"
                value={draft.title}
                maxLength={TITLE_MAX}
                aria-invalid={!valid}
                onChange={(event) => set('title', event.target.value)}
              />
              <FieldOrigins
                targetId={task.id}
                field="title"
                onApply={(value) => set('title', String(value))}
              />
            </div>
          )}
          <Field>
            <FieldLabel htmlFor="task-location">{m.tasks_location_label()}</FieldLabel>
            <Input
              id="task-location"
              maxLength={LOCATION_MAX}
              value={draft.location}
              onChange={(event) => set('location', event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="task-notes">{m.tasks_notes_label()}</FieldLabel>
            <Textarea
              id="task-notes"
              rows={5}
              maxLength={NOTES_MAX}
              placeholder={m.tasks_notes_placeholder()}
              value={draft.notes}
              onChange={(event) => set('notes', event.target.value)}
            />
          </Field>
          {managed ? (
            <Field>
              <FieldTitle>{m.tasks_due_label()}</FieldTitle>
              <p className="text-sm">{dueText(task)}</p>
            </Field>
          ) : (
            <Field>
              <FieldLabel>{m.tasks_due_label()}</FieldLabel>
              <div className="flex items-center gap-2">
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button variant="outline" className="flex-1 justify-start font-normal" />
                    }
                  >
                    <CalendarDays aria-hidden />
                    {draft.due_date ? formatDate(dayDate(draft.due_date)) : m.tasks_due_none()}
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      {...calendarLocale()}
                      mode="single"
                      selected={draft.due_date ? dayDate(draft.due_date) : undefined}
                      defaultMonth={draft.due_date ? dayDate(draft.due_date) : undefined}
                      // Not past the repeat's end (M05 §3.4).
                      disabled={
                        draft.repeat?.until ? { after: dayDate(draft.repeat.until) } : undefined
                      }
                      onSelect={(date) => (date ? setDue(isoDay(date)) : set('due_date', null))}
                    />
                  </PopoverContent>
                </Popover>
                <InputGroup className="w-32 shrink-0" data-disabled={!draft.due_date || undefined}>
                  <InputGroupInput
                    type="time"
                    aria-label={m.tasks_due_time_label()}
                    className={TIME_INPUT}
                    disabled={!draft.due_date}
                    value={draft.due_time ?? ''}
                    onChange={(event) => set('due_time', event.target.value || null)}
                  />
                  <InputGroupAddon>
                    <Clock2 aria-hidden />
                  </InputGroupAddon>
                </InputGroup>
                {draft.due_date ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={m.tasks_due_clear()}
                          onClick={() =>
                            setDraft((c) => ({
                              ...c,
                              due_date: null,
                              due_time: null,
                              repeat: null,
                            }))
                          }
                        />
                      }
                    >
                      <X aria-hidden />
                    </TooltipTrigger>
                    <TooltipContent>{m.tasks_due_clear()}</TooltipContent>
                  </Tooltip>
                ) : null}
                <FieldOrigins
                  targetId={task.id}
                  field="due_at"
                  onApply={(value) => {
                    if (typeof value === 'object' && 'date' in value) {
                      setDue(value.date, value.time?.slice(0, 5) ?? null)
                    }
                  }}
                  // Like the calendar: not past the repeat's end.
                  refuse={(value) =>
                    typeof value === 'object' &&
                    'date' in value &&
                    draft.repeat?.until &&
                    value.date > draft.repeat.until
                      ? m.error_tasks_repeat_ends_before_due()
                      : null
                  }
                />
              </div>
            </Field>
          )}
          {/* The spacing is inside each panel, so a closed one takes no room (no jump). */}
          <Collapsible
            open={!managed && draft.due_date !== null && task.completed_at === null}
            className="mb-0!"
          >
            <CollapsibleContent className={COLLAPSE}>
              <div className="pb-4">
                <Field>
                  <FieldLabel>{m.tasks_repeat_field()}</FieldLabel>
                  <RepeatMenu
                    repeat={draft.repeat}
                    dueDate={repeatDue ?? ''}
                    onChange={(repeat) => set('repeat', repeat)}
                    trigger={<Button variant="outline" className="justify-start font-normal" />}
                  >
                    <Repeat2 aria-hidden />
                    {draft.repeat ? repeatLabel(draft.repeat) : m.tasks_repeat_none()}
                  </RepeatMenu>
                </Field>
              </div>
              <Collapsible open={draft.repeat !== null}>
                <CollapsibleContent className={COLLAPSE}>
                  <Field className="pb-4">
                    <FieldLabel id="task-detail-repeat-end">{m.tasks_repeat_end()}</FieldLabel>
                    <EndRepeatPicker
                      labelId="task-detail-repeat-end"
                      until={draft.repeat?.until ?? null}
                      dueDate={repeatDue ?? ''}
                      className="h-9 justify-start font-normal"
                      onChange={(until) =>
                        set('repeat', draft.repeat && { ...draft.repeat, until })
                      }
                    />
                  </Field>
                </CollapsibleContent>
              </Collapsible>
            </CollapsibleContent>
          </Collapsible>
          <Field>
            <FieldLabel>{m.tasks_priority_field()}</FieldLabel>
            <ToggleGroup
              size="sm"
              className={`${SEGMENTED} w-full`}
              aria-label={m.tasks_priority_field()}
              value={[shownPriority(draft.priority)]}
              onValueChange={(value) => {
                const next = value[0] as ShownPriority | undefined
                // Picking the level already shown keeps an `urgent` task as it is.
                if (next && next !== shownPriority(draft.priority)) set('priority', next)
              }}
            >
              {PRIORITIES.map((p) => (
                <ToggleGroupItem key={p} value={p} className={`${SEGMENT} flex-1 gap-1 px-1`}>
                  {p === 'none' ? null : <PriorityMarks level={p} className="min-w-0" />}
                  {p === 'none' ? m.tasks_priority_none_short() : PRIORITY_NAMES[p]()}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
          <Field orientation="horizontal">
            <FieldLabel htmlFor="task-flag">{m.tasks_flag()}</FieldLabel>
            <Switch
              id="task-flag"
              checked={draft.flagged}
              onCheckedChange={(checked) => set('flagged', checked)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="task-list">{m.tasks_list_label()}</FieldLabel>
            <Select
              value={draft.list_id}
              onValueChange={(value) => set('list_id', value)}
              items={[
                { value: null, label: m.tasks_view_inbox() },
                ...lists.map((l) => ({ value: l.id, label: listName(l) })),
              ]}
            >
              <SelectTrigger id="task-list" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={null}>{m.tasks_view_inbox()}</SelectItem>
                  {lists.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      {listName(l)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          {managed ? (
            <Field>
              <FieldTitle>{m.tasks_course_label()}</FieldTitle>
              <p className="flex items-center gap-2 text-sm">
                {taskCourse ? <CourseOption course={taskCourse} /> : m.tasks_course_none()}
              </p>
            </Field>
          ) : (
            <Field>
              <FieldLabel htmlFor="task-course">{m.tasks_course_label()}</FieldLabel>
              <Select
                value={draft.course_id}
                onValueChange={(value) => set('course_id', value)}
                items={[
                  { value: null, label: m.tasks_course_none() },
                  ...courses.map((c) => ({ value: c.id, label: courseLabel(c) })),
                ]}
              >
                <SelectTrigger id="task-course" className="w-full">
                  <SelectValue>
                    {(value: string | null) => {
                      const selected = courses.find((c) => c.id === value)
                      return selected ? <CourseOption course={selected} /> : m.tasks_course_none()
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={null}>{m.tasks_course_none()}</SelectItem>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        <CourseOption course={c} />
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}
          {/* Preloaded with the page (`prefetchTasksPage`); still loading, the rest shows first. */}
          {sections.map(({ id, Component }) => (
            <Suspense key={id} fallback={null}>
              <Component task={task} onClose={onClose} />
            </Suspense>
          ))}
          {!managed && source ? (
            <p className="text-xs text-muted-foreground">
              {m.tasks_source({ source: SOURCE_NAMES[source]?.() ?? source })}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2 pt-1">
            {/* An assessment's task goes only with its assessment. */}
            {managed ? (
              <span />
            ) : (
              <Button variant="destructive" onClick={() => setConfirmDelete(true)}>
                <Trash2 aria-hidden />
                {m.common_delete()}
              </Button>
            )}
            <Button disabled={!dirty || !valid || saving} onClick={() => void save()}>
              {m.common_save()}
            </Button>
          </div>
          <ConfirmDialog
            open={confirmDelete}
            onOpenChange={setConfirmDelete}
            title={m.tasks_delete_title()}
            description={m.tasks_delete_description({ title: task.title })}
            confirmLabel={m.common_delete()}
            onConfirm={() => {
              setConfirmDelete(false)
              onClose()
              void actions.remove(task.id)
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}

/** An assessment's due date and time, as text. */
function dueText({ due_date, due_time }: Pick<Task, 'due_date' | 'due_time'>): string {
  if (!due_date) return m.tasks_due_none()
  const day = formatDate(dayDate(due_date))
  return due_time ? `${day} ${formatTime(new Date(`${due_date}T${due_time}`))}` : day
}

/** A course with its color dot, centered on the text in the list and in the field. */
function CourseOption({ course }: { course: Course }) {
  return (
    <>
      <span
        aria-hidden
        className="size-2 shrink-0 self-center rounded-full"
        style={{ backgroundColor: courseColor(course) }}
      />
      <span className="truncate">{courseLabel(course)}</span>
    </>
  )
}

const SOURCE_NAMES: Record<string, () => string> = {
  lms: m.tasks_source_lms,
  syllabus: m.tasks_source_syllabus,
  agent: m.tasks_source_agent,
}
