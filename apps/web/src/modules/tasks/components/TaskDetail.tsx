import type { Course, Task, TaskList } from '@semestra/api-client'
import { Clock2, Repeat2, X } from 'lucide-react'
import { type FormEvent, Suspense, useId, useState } from 'react'
import { useHotkey } from '@/app/hotkeys'
import { useExtensions } from '@/app/registry'
import { SettingRow, SettingsGroup } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DateField } from '@/components/DateField'
import { FieldOrigins } from '@/components/FieldOrigins'
import { dayDate } from '@/lib/day'
import { formatDate, formatTime } from '@/lib/format'
import { PICKER_TRIGGER } from '@/lib/picker-trigger'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { TIME_INPUT } from '@/lib/time-input'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { FieldError } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { ScrollArea } from '@/ui/scroll-area'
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
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import type { TaskActions } from '../actions'
import { LOCATION_MAX, NOTES_MAX, TITLE_MAX } from '../limits'
import { fullRepeat, type Repeat, repeatLabel } from '../repeat'
import { PRIORITIES, type Priority, TASK_DETAIL_SECTIONS, type TaskDetailSection } from '../types'
import { PRIORITY_NAMES, PriorityMarks } from './priority'
import { EndRepeatPicker, RepeatMenu } from './RepeatMenu'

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

/** Equal field values; a repeat is an object, compared by what it says. */
function same(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b))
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
 * A task's details, in a dialog opened from the row's ⋯ menu (M05 §5.1), laid out like the other
 * edit dialogs (M00 §4.8). Changes are collected and saved together with Save, Enter in the title
 * or Cmd/Ctrl+Enter, which also closes it; closing with unsaved changes asks first. Mount it with
 * `key={task.id}` so another task starts fresh, and keep it mounted while it closes.
 */
export function TaskDetail({
  task,
  lists,
  courses,
  actions,
  open,
  onOpenChange,
  onOpenChangeComplete,
}: {
  task: Task
  lists: readonly TaskList[]
  courses: readonly Course[]
  actions: TaskActions
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
}) {
  const id = useId()
  // Only what the user changed is kept (`patch`); every other field shows the task as it is now,
  // so a change made elsewhere meanwhile (a sync, another device) shows up and is not the user's:
  // it does not ask before closing and does not go back with the save. Setting a field back to
  // what it shows drops it from the patch.
  const [patch, setPatch] = useState<Partial<Draft>>({})
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  // Opened again while it was still fading out (the same task): it starts from the task again.
  const [shown, setShown] = useState(open)
  if (open !== shown) {
    setShown(open)
    if (open) setPatch({})
  }
  const live = draftOf(task)
  const draft: Draft = { ...live, ...patch }
  const titleMissing = draft.title.trim().length === 0
  const change = (next: Partial<Draft>) =>
    setPatch((current) => {
      const merged = { ...current }
      for (const key of Object.keys(next) as (keyof Draft)[]) {
        if (same(next[key], live[key])) delete merged[key]
        else Object.assign(merged, { [key]: next[key] })
      }
      return merged
    })
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => change({ [key]: value })
  const setDue = (due_date: string, due_time?: string | null) =>
    change(due_time === undefined ? { due_date } : { due_date, due_time })
  // Clearing the date clears the time and the repeat with it.
  const clearDue = () => change({ due_date: null, due_time: null, repeat: null })

  // The one place that says what saving sends; there are unsaved changes exactly when it is not
  // empty (a time set for a date cleared elsewhere sends nothing).
  const body: Record<string, unknown> = {}
  for (const key of Object.keys(patch) as (keyof Draft)[]) {
    const value =
      key === 'title'
        ? draft.title.trim()
        : key === 'location'
          ? draft.location.trim() || null
          : draft[key]
    if (!same(value, key === 'location' ? task.location : live[key])) body[key] = value
  }
  if (draft.due_date === null) {
    delete body.due_time
    delete body.repeat
  }
  const dirty = Object.keys(body).length > 0

  const close = () => onOpenChange(false)
  // Closing (Esc, the ✕, Cancel, outside) with unsaved changes asks before they are dropped.
  const requestClose = (next: boolean) => {
    if (next || saving) return
    if (dirty) setDiscarding(true)
    else close()
  }

  const save = async (event?: FormEvent) => {
    event?.preventDefault()
    if (!dirty || titleMissing || saving) return
    setSaving(true)
    const saved = (await actions.update(task.id, body)) !== undefined
    setSaving(false)
    // Saving finishes the edit; on failure the dialog stays open with the changes (the error toasts).
    if (saved) close()
  }
  useHotkey('mod+enter', () => void save(), { allowInInputs: true, enabled: open })

  // An announcement's to-do says where it came from with its link instead.
  const source = task.source_kind && SOURCE_NAMES[task.source_kind] ? task.source_kind : null
  // An assessment's task follows it: its title, due date and course change in the gradebook.
  const managed = task.assessment_id !== null
  // A completed task does not repeat again; the repeat is set while it is still to do.
  const canRepeat = draft.due_date !== null && task.completed_at === null
  const taskCourse = courses.find((c) => c.id === task.course_id)
  const sections = useExtensions<TaskDetailSection>(TASK_DETAIL_SECTIONS)

  // The title heads the dialog at full width; an assessment's is shown, changed in the gradebook.
  const title = managed ? (
    <p className="truncate px-1 text-base font-medium">{task.title}</p>
  ) : (
    <div className="flex flex-col gap-1.5">
      {/* The LMS's "take its value" sits inside the field: the title has no label to go beside. */}
      <InputGroup className="h-10">
        <InputGroupInput
          aria-label={m.tasks_title_label()}
          className="text-base font-medium"
          value={draft.title}
          maxLength={TITLE_MAX}
          aria-invalid={titleMissing || undefined}
          aria-describedby={titleMissing ? `${id}-title-error` : undefined}
          onChange={(event) => set('title', event.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <FieldOrigins
            targetId={task.id}
            field="title"
            onApply={(value) => set('title', String(value))}
          />
        </InputGroupAddon>
      </InputGroup>
      {titleMissing ? (
        <FieldError id={`${id}-title-error`}>{m.common_required()}</FieldError>
      ) : null}
    </div>
  )
  const whenRows = managed
    ? [
        <SettingRow key="due" label={m.tasks_due_label()}>
          <span className="text-sm">{dueText(task)}</span>
        </SettingRow>,
      ]
    : [
        <SettingRow
          key="due"
          label={m.tasks_due_label()}
          htmlFor={`${id}-due`}
          labelAction={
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
          }
        >
          <div className="flex items-center gap-2">
            <DateField
              id={`${id}-due`}
              className="w-38"
              value={draft.due_date ?? ''}
              onChange={(day) => setDue(day)}
              placeholder={m.tasks_due_none()}
              // Not past the repeat's end (M05 §3.4).
              allowed={(day) => !draft.repeat?.until || day <= dayDate(draft.repeat.until)}
            />
            <InputGroup className="w-26" data-disabled={!draft.due_date || undefined}>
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
            {/* Always there (disabled without a date) so the row does not shift. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={m.tasks_due_clear()}
                    disabled={!draft.due_date}
                    onClick={clearDue}
                  />
                }
              >
                <X aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{m.tasks_due_clear()}</TooltipContent>
            </Tooltip>
          </div>
        </SettingRow>,
        <SettingRow
          key="repeat"
          label={m.tasks_repeat_field()}
          // Shown from the start for a completed task, so nothing appears while the dialog is open.
          description={task.completed_at !== null ? m.tasks_repeat_completed_hint() : undefined}
        >
          {(labelId) => (
            <RepeatMenu
              repeat={draft.repeat}
              dueDate={draft.due_date ?? ''}
              onChange={(repeat) => set('repeat', repeat)}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  aria-labelledby={labelId}
                  disabled={!canRepeat}
                  className={`w-72 justify-start font-normal ${PICKER_TRIGGER}`}
                />
              }
            >
              <Repeat2 aria-hidden />
              <span className="truncate">
                {draft.repeat ? repeatLabel(draft.repeat) : m.tasks_repeat_none()}
              </span>
            </RepeatMenu>
          )}
        </SettingRow>,
        <SettingRow key="end" label={m.tasks_repeat_end()}>
          {(labelId) => (
            <EndRepeatPicker
              labelId={labelId}
              until={draft.repeat?.until ?? null}
              dueDate={draft.due_date ?? ''}
              disabled={!canRepeat || draft.repeat === null}
              className={`h-9 w-72 justify-start font-normal ${PICKER_TRIGGER}`}
              onChange={(until) => set('repeat', draft.repeat && { ...draft.repeat, until })}
            />
          )}
        </SettingRow>,
      ]

  return (
    <Dialog open={open} onOpenChange={requestClose} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{m.tasks_detail_title()}</DialogTitle>
          <DialogDescription className="sr-only">{task.title}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void save(event)} className="contents">
          <ScrollArea>
            <div className="flex flex-col gap-4">
              {title}
              <SettingsGroup>{whenRows}</SettingsGroup>
              <SettingsGroup>
                {managed ? (
                  <SettingRow label={m.tasks_course_label()}>
                    <span className="flex items-center gap-2 text-sm">
                      {taskCourse ? <CourseOption course={taskCourse} /> : m.tasks_course_none()}
                    </span>
                  </SettingRow>
                ) : (
                  <SettingRow label={m.tasks_course_label()} htmlFor={`${id}-course`}>
                    <Select
                      value={draft.course_id}
                      onValueChange={(value) => set('course_id', value)}
                      items={[
                        { value: null, label: m.tasks_course_none() },
                        ...courses.map((c) => ({ value: c.id, label: courseLabel(c) })),
                      ]}
                    >
                      <SelectTrigger id={`${id}-course`} className="w-72">
                        <SelectValue>
                          {(value: string | null) => {
                            const selected = courses.find((c) => c.id === value)
                            return selected ? (
                              <CourseOption course={selected} />
                            ) : (
                              m.tasks_course_none()
                            )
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
                  </SettingRow>
                )}
                <SettingRow label={m.tasks_list_label()} htmlFor={`${id}-list`}>
                  <Select
                    value={draft.list_id}
                    onValueChange={(value) => set('list_id', value)}
                    items={[
                      { value: null, label: m.tasks_view_inbox() },
                      ...lists.map((l) => ({ value: l.id, label: l.name })),
                    ]}
                  >
                    <SelectTrigger id={`${id}-list`} className="w-72">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value={null}>{m.tasks_view_inbox()}</SelectItem>
                        {lists.map((l) => (
                          <SelectItem key={l.id} value={l.id}>
                            {l.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </SettingRow>
                <SettingRow label={m.tasks_location_label()} htmlFor={`${id}-location`}>
                  <Input
                    id={`${id}-location`}
                    className="w-72"
                    maxLength={LOCATION_MAX}
                    value={draft.location}
                    onChange={(event) => set('location', event.target.value)}
                  />
                </SettingRow>
                <SettingRow label={m.tasks_priority_field()}>
                  {(labelId) => (
                    <ToggleGroup
                      size="sm"
                      className={`${SEGMENTED} w-72`}
                      aria-labelledby={labelId}
                      value={[draft.priority]}
                      onValueChange={(value) => {
                        const next = value[0] as Priority | undefined
                        if (next && next !== draft.priority) set('priority', next)
                      }}
                    >
                      {PRIORITIES.map((p) => (
                        <ToggleGroupItem
                          key={p}
                          value={p}
                          className={`${SEGMENT} flex-1 gap-1 px-1`}
                        >
                          {p === 'none' ? null : <PriorityMarks level={p} className="min-w-0" />}
                          {p === 'none' ? m.tasks_priority_none_short() : PRIORITY_NAMES[p]()}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                </SettingRow>
                <SettingRow label={m.tasks_flag()} htmlFor={`${id}-flag`}>
                  <Switch
                    id={`${id}-flag`}
                    checked={draft.flagged}
                    onCheckedChange={(checked) => set('flagged', checked)}
                  />
                </SettingRow>
              </SettingsGroup>
              <Textarea
                aria-label={m.tasks_notes_label()}
                placeholder={m.tasks_notes_placeholder()}
                rows={3}
                maxLength={NOTES_MAX}
                value={draft.notes}
                onChange={(event) => set('notes', event.target.value)}
              />
              {/* Preloaded with the page (`prefetchTasksPage`); still loading, the rest shows first. */}
              {sections.map(({ id: sectionId, Component }) => (
                <Suspense key={sectionId} fallback={null}>
                  <Component task={task} onClose={close} />
                </Suspense>
              ))}
              {!managed && source ? (
                <p className="text-xs text-muted-foreground">
                  {m.tasks_source({ source: SOURCE_NAMES[source]?.() ?? source })}
                </p>
              ) : null}
            </div>
          </ScrollArea>
          <DialogFooter>
            {/* An assessment's task goes only with its assessment. */}
            {managed ? null : (
              <Button
                type="button"
                variant="destructive"
                className="mr-auto"
                disabled={saving}
                onClick={() => setConfirmDelete(true)}
              >
                {m.common_delete()}
              </Button>
            )}
            <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
              {m.common_cancel()}
            </DialogClose>
            <Button type="submit" disabled={!dirty || titleMissing || saving}>
              {saving ? m.common_saving() : m.common_save()}
            </Button>
          </DialogFooter>
        </form>
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={m.tasks_delete_title()}
          description={m.tasks_delete_description({ title: task.title })}
          confirmLabel={m.common_delete()}
          onConfirm={() => {
            setConfirmDelete(false)
            close()
            void actions.remove(task.id)
          }}
        />
        <ConfirmDialog
          open={discarding}
          onOpenChange={setDiscarding}
          title={m.tasks_discard_title()}
          description={m.tasks_discard_description()}
          confirmLabel={m.tasks_discard()}
          onConfirm={() => {
            setDiscarding(false)
            close()
          }}
        />
      </DialogContent>
    </Dialog>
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
