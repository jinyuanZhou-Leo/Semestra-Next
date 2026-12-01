import type { Course, Task, TaskUpdateInputBody } from '@semestra/api-client'
import { CalendarDays, Check, Clock2, Flag, GraduationCap, MapPin, Repeat2 } from 'lucide-react'
import { useState } from 'react'
import { formatTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { courseColor, courseLabel } from '@/modules/academics/color'
import { calendarLocale } from '@/lib/calendar'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Calendar } from '@/ui/calendar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { TIME_INPUT } from '@/lib/time-input'
import { ScrollArea } from '@/ui/scroll-area'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { dayDate, isoDay } from '@/lib/day'
import { dueLabel } from '../due'
import { fullRepeat, repeatLabel, repeatText } from '../repeat'
import { LOCATION_MAX } from '../limits'
import { RepeatMenu } from './RepeatMenu'
import { PRIORITIES, type ShownPriority, shownPriority } from '../types'
import { PRIORITY_NAMES, PriorityMarks } from './priority'

/** A chip: outlined and muted while unset, filled once it has a value. */
function chipClass(set: boolean) {
  return cn('rounded-full font-normal', !set && 'text-muted-foreground')
}

/** The tint of the words read from a new task's title and of the chips they set (as Sem's references). */
export const TITLE_TINT =
  'bg-primary/12 text-primary hover:bg-primary/18 dark:bg-primary/35 dark:text-foreground dark:hover:bg-primary/45'

/** What the chips show and change: a saved task, or a new one being typed. */
export type ChipValues = Pick<
  Task,
  'due_date' | 'due_time' | 'repeat' | 'priority' | 'course_id' | 'location' | 'flagged'
>

/**
 * The property chips under a task being edited in place or added (M05 §5.1), like Reminders: due
 * date, time, priority, course, place and flag. Each change is reported right away.
 */
export function TaskChips({
  task,
  courses,
  today,
  hideCourse,
  overdue = false,
  managed = false,
  done = false,
  fromTitle,
  onChange,
}: {
  task: ChipValues
  courses: readonly Course[]
  /** The Program's today, for "Today"/"Tomorrow" labels. */
  today: string
  hideCourse?: boolean
  /** The date chip turns red. */
  overdue?: boolean
  /** An assessment's task follows it: date, time and course change in the gradebook. */
  managed?: boolean
  /** A completed task: its repeat went on to the next one, and it takes no new one. */
  done?: boolean
  /** Chips set by a new task's title, tinted like the words in it. */
  fromTitle?: {
    date?: boolean
    time?: boolean
    repeat?: boolean
    priority?: boolean
    course?: boolean
  }
  onChange: (body: TaskUpdateInputBody) => void
}) {
  const [dateOpen, setDateOpen] = useState(false)
  const shown = shownPriority(task.priority)
  const course = courses.find((c) => c.id === task.course_id)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Popover open={dateOpen} onOpenChange={setDateOpen}>
        <PopoverTrigger
          disabled={managed}
          render={
            <Button
              type="button"
              variant={task.due_date ? 'secondary' : 'outline'}
              size="xs"
              className={cn(
                chipClass(task.due_date !== null),
                overdue && 'text-destructive',
                fromTitle?.date && TITLE_TINT,
              )}
            />
          }
        >
          <CalendarDays aria-hidden />
          {task.due_date
            ? dueLabel({ due_date: task.due_date, due_time: null }, today)
            : m.tasks_chip_date()}
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            {...calendarLocale()}
            mode="single"
            selected={task.due_date ? dayDate(task.due_date) : undefined}
            defaultMonth={task.due_date ? dayDate(task.due_date) : undefined}
            // Not past the repeat's end: a repeat never ends before its task is due (M05 §3.4).
            disabled={task.repeat?.until ? { after: dayDate(task.repeat.until) } : undefined}
            onSelect={(date) => {
              if (date) onChange({ due_date: isoDay(date) })
              setDateOpen(false)
            }}
          />
          {task.due_date ? (
            <div className="flex justify-end border-t p-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onChange({ due_date: null, due_time: null, repeat: null })
                  setDateOpen(false)
                }}
              >
                {m.tasks_due_clear()}
              </Button>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      {task.due_date ? (
        <TimeChip task={task} disabled={managed} tinted={fromTitle?.time} onChange={onChange} />
      ) : null}
      {/* An assessment's task is due once: it has no repeat to pick. */}
      {task.due_date && !managed && !done ? (
        <RepeatMenu
          repeat={task.repeat}
          dueDate={task.due_date}
          onChange={(repeat) => onChange({ repeat })}
          trigger={
            <Button
              type="button"
              variant={task.repeat ? 'secondary' : 'outline'}
              size="xs"
              aria-label={task.repeat ? repeatText(fullRepeat(task.repeat)) : undefined}
              className={cn(chipClass(task.repeat !== null), fromTitle?.repeat && TITLE_TINT)}
            />
          }
        >
          <Repeat2 aria-hidden />
          {task.repeat ? repeatLabel(fullRepeat(task.repeat)) : m.tasks_repeat_field()}
        </RepeatMenu>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant={shown === 'none' ? 'outline' : 'secondary'}
              size="xs"
              className={cn(chipClass(shown !== 'none'), fromTitle?.priority && TITLE_TINT)}
            />
          }
        >
          <PriorityMarks level={shown} placeholder />
          {shown === 'none' ? m.tasks_priority_field() : PRIORITY_NAMES[shown]()}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-40">
          <DropdownMenuRadioGroup
            value={shown}
            onValueChange={(value) => {
              const next = value as ShownPriority
              // Picking the level already shown keeps an `urgent` task as it is.
              if (next !== shown) onChange({ priority: next })
            }}
          >
            {PRIORITIES.map((p) => (
              <DropdownMenuRadioItem key={p} value={p}>
                <PriorityMarks level={p} />
                {PRIORITY_NAMES[p]()}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {hideCourse ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={managed}
            render={
              <Button
                type="button"
                variant={course ? 'secondary' : 'outline'}
                size="xs"
                className={cn(
                  chipClass(course !== undefined),
                  'max-w-48',
                  fromTitle?.course && TITLE_TINT,
                )}
              />
            }
          >
            {course ? (
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: courseColor(course) }}
              />
            ) : (
              <GraduationCap aria-hidden />
            )}
            <span className="truncate">
              {course ? courseLabel(course) : m.tasks_course_label()}
            </span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <ScrollArea>
              <CourseMenuItems
                courseId={task.course_id}
                courses={courses}
                onPick={(courseId) => onChange({ course_id: courseId })}
              />
            </ScrollArea>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <LocationChip task={task} onChange={onChange} />
      <Button
        type="button"
        variant={task.flagged ? 'secondary' : 'outline'}
        size="xs"
        aria-pressed={task.flagged}
        className={chipClass(task.flagged)}
        onClick={() => onChange({ flagged: !task.flagged })}
      >
        <Flag aria-hidden className={cn(task.flagged && 'fill-current text-primary')} />
        {task.flagged ? m.tasks_flagged() : m.tasks_flag()}
      </Button>
    </div>
  )
}

/** The items of a course picker menu: none, then each course with its color; the current one checked. */
export function CourseMenuItems({
  courseId,
  courses,
  onPick,
}: {
  courseId: string | null
  courses: readonly Course[]
  onPick: (courseId: string | null) => void
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuItem onClick={() => onPick(null)}>
        {m.tasks_course_none()}
        {courseId === null ? <Check aria-hidden className="ml-auto" /> : null}
      </DropdownMenuItem>
      {courses.map((c) => (
        <DropdownMenuItem key={c.id} onClick={() => onPick(c.id)}>
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: courseColor(c) }}
          />
          <span className="truncate">{courseLabel(c)}</span>
          {courseId === c.id ? <Check aria-hidden className="ml-auto" /> : null}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

/** The time chip; a click turns it into a time field, saved on Enter or leaving it. */
function TimeChip({
  task,
  disabled,
  tinted = false,
  onChange,
}: {
  task: ChipValues
  disabled: boolean
  tinted?: boolean
  onChange: (body: TaskUpdateInputBody) => void
}) {
  const current = task.due_time?.slice(0, 5) ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  if (draft !== null) {
    const finish = (save: boolean) => {
      setDraft(null)
      if (save && draft !== current) onChange({ due_time: draft || null })
    }
    return (
      <InputGroup className="h-6 w-28">
        <InputGroupInput
          type="time"
          ref={(el) => {
            if (el && document.activeElement !== el) el.focus()
          }}
          aria-label={m.tasks_due_time_label()}
          className={cn(TIME_INPUT, 'px-1 text-xs')}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => finish(true)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              finish(true)
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              finish(false)
            }
          }}
        />
        <InputGroupAddon className="py-0 pl-2">
          <Clock2 className="size-3" aria-hidden />
        </InputGroupAddon>
      </InputGroup>
    )
  }
  return (
    <Button
      type="button"
      variant={current ? 'secondary' : 'outline'}
      size="xs"
      className={cn(chipClass(current !== ''), tinted && TITLE_TINT)}
      disabled={disabled}
      onClick={() => setDraft(current)}
    >
      <Clock2 aria-hidden />
      {current ? formatTime(`${task.due_date}T${current}`) : m.tasks_due_time_label()}
    </Button>
  )
}

/**
 * The place chip; a click opens a text field under it (the chip keeps its size, so the row does
 * not reflow), saved on Enter or closing it, Esc throws the change away.
 */
function LocationChip({
  task,
  onChange,
}: {
  task: ChipValues
  onChange: (body: TaskUpdateInputBody) => void
}) {
  const current = task.location ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const finish = (save: boolean) => {
    const next = (draft ?? current).trim()
    setDraft(null)
    if (save && next !== current) onChange({ location: next || null })
  }
  return (
    <Popover
      open={draft !== null}
      onOpenChange={(open) => (open ? setDraft(current) : finish(true))}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant={current ? 'secondary' : 'outline'}
            size="xs"
            className={cn(chipClass(current !== ''), 'max-w-48')}
          />
        }
      >
        <MapPin aria-hidden />
        <span className="truncate">{current || m.tasks_location_label()}</span>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2" align="start">
        <InputGroup>
          <InputGroupAddon>
            <MapPin aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            autoFocus
            aria-label={m.tasks_location_label()}
            placeholder={m.tasks_location_label()}
            maxLength={LOCATION_MAX}
            value={draft ?? ''}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                finish(true)
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                finish(false)
              }
            }}
          />
        </InputGroup>
      </PopoverContent>
    </Popover>
  )
}
