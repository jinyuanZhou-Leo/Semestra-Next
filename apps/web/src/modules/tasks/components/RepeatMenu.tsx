import type { Task } from '@semestra/api-client'
import { CalendarDays } from 'lucide-react'
import { type ReactElement, type ReactNode, useState } from 'react'
import { ChoiceControl } from '@/app/settings/choice'
import { WeekdayPicker } from '@/components/WeekdayPicker'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { calendarLocale } from '@/lib/calendar'
import { dayDate, isoDay, isoWeekday } from '@/lib/day'
import { COLLAPSE } from '@/lib/collapse'
import { formatDate, weekdayName } from '@/lib/format'
import { m } from '@/paraglide/messages'
import { REPEAT_INTERVAL_MAX, REPEAT_INTERVAL_MIN } from '../limits'
import { Button } from '@/ui/button'
import { Calendar } from '@/ui/calendar'
import { Collapsible, CollapsibleContent } from '@/ui/collapsible'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { ItemSeparator } from '@/ui/item'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import {
  type Frequency,
  fullRepeat,
  PRESET_NAMES,
  PRESETS,
  type Preset,
  presetOf,
  presetRepeat,
  type Repeat,
  isoOf,
  WEEKDAYS,
  weekdayOfDate,
} from '../repeat'

type Choice = Preset | 'none' | 'custom'

/**
 * Picks how a task repeats (M05 §5.1): a few presets like Reminders and "Custom…" for the rest;
 * the end date is in the custom dialog and the details. `trigger` is the chip or field button.
 */
export function RepeatMenu({
  repeat: value,
  dueDate,
  trigger,
  children,
  onChange,
}: {
  repeat: Task['repeat']
  /** The task's due date: a new weekly repeat starts on its weekday. */
  dueDate: string
  trigger: ReactElement
  /** What the trigger shows. */
  children: ReactNode
  onChange: (repeat: Repeat | null) => void
}) {
  const repeat = value ? fullRepeat(value) : null
  const [dialog, setDialog] = useState(false)
  const choice: Choice = repeat ? (presetOf(repeat) ?? 'custom') : 'none'
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={trigger}>{children}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuRadioGroup
            value={choice}
            onValueChange={(next) => {
              const picked = next as Choice
              if (picked === 'custom') setDialog(true)
              else if (picked === 'none') onChange(null)
              else onChange(presetRepeat(picked, repeat?.until ?? null))
            }}
          >
            <DropdownMenuRadioItem value="none" closeOnClick>
              {m.tasks_repeat_none()}
            </DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            {PRESETS.map((preset) => (
              <DropdownMenuRadioItem key={preset} value={preset} closeOnClick>
                {PRESET_NAMES[preset]()}
              </DropdownMenuRadioItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuRadioItem value="custom" closeOnClick>
              {m.tasks_repeat_custom()}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <RepeatDialog
        open={dialog}
        onOpenChange={setDialog}
        initial={
          repeat ?? {
            frequency: 'weekly',
            interval: 1,
            weekdays: [weekdayOfDate(dueDate)],
            until: null,
          }
        }
        dueDate={dueDate}
        onSubmit={(next) => {
          onChange(next)
          setDialog(false)
        }}
      />
    </>
  )
}

const FREQUENCY_NAMES: Record<Frequency, () => string> = {
  daily: m.tasks_repeat_unit_day,
  weekly: m.tasks_repeat_unit_week,
  monthly: m.tasks_repeat_unit_month,
  yearly: m.tasks_repeat_unit_year,
}

// After the interval: "Every 1 week", "Every 2 weeks".
const UNIT_ONE: Record<Frequency, () => string> = {
  daily: m.tasks_repeat_interval_day,
  weekly: m.tasks_repeat_interval_week,
  monthly: m.tasks_repeat_interval_month,
  yearly: m.tasks_repeat_interval_year,
}
const UNIT_MANY: Record<Frequency, () => string> = {
  daily: m.tasks_repeat_interval_days,
  weekly: m.tasks_repeat_interval_weeks,
  monthly: m.tasks_repeat_interval_months,
  yearly: m.tasks_repeat_interval_years,
}

/** The whole repeat: every N days/weeks/months/years, the weekdays of a weekly one, and the end. */
function RepeatDialog({
  open,
  onOpenChange,
  initial,
  dueDate,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initial: Repeat
  dueDate: string
  onSubmit: (repeat: Repeat) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Mounted while open, so every opening starts from the task's repeat. */}
        {open ? <RepeatForm initial={initial} dueDate={dueDate} onSubmit={onSubmit} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function RepeatForm({
  initial,
  dueDate,
  onSubmit,
}: {
  initial: Repeat
  dueDate: string
  onSubmit: (repeat: Repeat) => void
}) {
  // A weekly repeat on the due date's weekday shows that day picked.
  const [draft, setDraft] = useState(() =>
    initial.frequency === 'weekly' && initial.weekdays.length === 0
      ? { ...initial, weekdays: [weekdayOfDate(dueDate)] }
      : initial,
  )
  const [interval, setInterval] = useState(String(initial.interval))
  const count = Number(interval)
  const valid =
    Number.isInteger(count) && count >= REPEAT_INTERVAL_MIN && count <= REPEAT_INTERVAL_MAX
  const set = (patch: Partial<Repeat>) => setDraft((current) => ({ ...current, ...patch }))
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        // React's submit event bubbles through the portal: a form this dialog was opened from (the
        // task's details) must not take it as its own submit.
        event.stopPropagation()
        if (!valid) return
        // Only the due date's weekday is the plain weekly repeat ("Weekly"), which follows the date.
        const weekdays =
          draft.frequency !== 'weekly' ||
          (draft.weekdays.length === 1 && draft.weekdays[0] === weekdayOfDate(dueDate))
            ? []
            : draft.weekdays
        onSubmit({ ...draft, interval: count, weekdays })
      }}
    >
      <DialogHeader>
        <DialogTitle>{m.tasks_repeat_dialog_title()}</DialogTitle>
      </DialogHeader>
      <SettingsGroup>
        <SettingRow label={m.tasks_repeat_frequency()}>
          {(labelId) => (
            <ChoiceControl
              labelId={labelId}
              value={draft.frequency}
              onChange={(frequency) =>
                set(
                  frequency === 'weekly' && draft.weekdays.length === 0
                    ? { frequency, weekdays: [weekdayOfDate(dueDate)] }
                    : { frequency },
                )
              }
              options={(['daily', 'weekly', 'monthly', 'yearly'] as const).map((value) => ({
                value,
                label: FREQUENCY_NAMES[value](),
              }))}
            />
          )}
        </SettingRow>
        <Collapsible key="interval" open={draft.frequency === 'weekly'}>
          <SettingRow label={m.tasks_repeat_interval()} htmlFor="task-repeat-interval">
            <InputGroup className="w-40">
              <InputGroupAddon>
                <InputGroupText>{m.tasks_repeat_every()}</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="task-repeat-interval"
                type="number"
                inputMode="numeric"
                min={REPEAT_INTERVAL_MIN}
                max={REPEAT_INTERVAL_MAX}
                aria-invalid={valid ? undefined : true}
                value={interval}
                onChange={(event) => setInterval(event.target.value)}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>
                  {(valid && count === 1 ? UNIT_ONE : UNIT_MANY)[draft.frequency]()}
                </InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </SettingRow>
          <CollapsibleContent className={COLLAPSE}>
            <ItemSeparator className="my-0" />
            <SettingRow
              label={m.tasks_repeat_weekdays_label()}
              description={m.tasks_repeat_weekdays_description({
                date: formatDate(dueDate, { short: true }),
                weekday: weekdayName(isoWeekday(dayDate(dueDate)), 'short'),
              })}
            >
              {(labelId) => (
                <WeekdayPicker
                  multiple
                  aria-labelledby={labelId}
                  value={draft.weekdays.map(isoOf)}
                  onValueChange={(days) =>
                    set({ weekdays: WEEKDAYS.filter((day) => days.includes(isoOf(day))) })
                  }
                />
              )}
            </SettingRow>
          </CollapsibleContent>
        </Collapsible>
        <SettingRow label={m.tasks_repeat_end()}>
          {(labelId) => (
            <EndRepeatPicker
              labelId={labelId}
              until={draft.until}
              dueDate={dueDate}
              onChange={(until) => set({ until })}
            />
          )}
        </SettingRow>
      </SettingsGroup>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          {m.common_cancel()}
        </DialogClose>
        <Button type="submit" disabled={!valid}>
          {m.common_save()}
        </Button>
      </DialogFooter>
    </form>
  )
}

/**
 * When a repeat ends (M05 §5.1): a button showing "Never" or the last day, opening a calendar
 * from the due date on, like the due date's own; "Never" there clears it.
 */
export function EndRepeatPicker({
  until,
  dueDate,
  labelId,
  className,
  disabled,
  onChange,
}: {
  until: string | null
  dueDate: string
  labelId?: string
  className?: string
  disabled?: boolean
  onChange: (until: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const pick = (next: string | null) => {
    onChange(next)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-labelledby={labelId}
        disabled={disabled}
        render={<Button type="button" variant="outline" size="sm" className={className} />}
      >
        <CalendarDays aria-hidden />
        {until ? formatDate(dayDate(until)) : m.tasks_repeat_end_never()}
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="end">
        <Calendar
          {...calendarLocale()}
          mode="single"
          selected={until ? dayDate(until) : undefined}
          defaultMonth={dayDate(until ?? dueDate)}
          // Nothing before the due date: the repeat cannot end before it starts.
          startMonth={dayDate(dueDate)}
          disabled={{ before: dayDate(dueDate) }}
          onSelect={(date) => pick(date ? isoDay(date) : until)}
        />
        {until ? (
          <div className="flex justify-end border-t p-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => pick(null)}>
              {m.tasks_repeat_end_never()}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
