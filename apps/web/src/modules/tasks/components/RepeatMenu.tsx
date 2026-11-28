import type { Task } from '@semestra/api-client'
import { CalendarDays } from 'lucide-react'
import { type ReactElement, type ReactNode, useState } from 'react'
import { ChoiceControl } from '@/app/settings/choice'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { calendarLocale } from '@/lib/calendar'
import { dayDate, isoDay } from '@/lib/day'
import { COLLAPSE } from '@/lib/collapse'
import { formatDate } from '@/lib/format'
import { m } from '@/paraglide/messages'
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
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/ui/dropdown-menu'
import { ItemSeparator } from '@/ui/item'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import {
  type Frequency,
  fullRepeat,
  PRESET_NAMES,
  PRESETS,
  type Preset,
  presetOf,
  presetRepeat,
  type Repeat,
  type Weekday,
  WEEKDAYS,
  weekdayName,
} from '../repeat'

type Choice = Preset | 'none' | 'custom'

/**
 * Picks how a task repeats (M05 §5.1): a few presets like Reminders, "Custom…" for the rest, and
 * "End repeat…" once it repeats. `trigger` is the chip or field button that opens it.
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
  const [dialog, setDialog] = useState<'custom' | 'end' | null>(null)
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
              if (picked === 'custom') setDialog('custom')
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
          {repeat ? (
            <DropdownMenuItem onClick={() => setDialog('end')}>
              {m.tasks_repeat_end_menu()}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <RepeatDialog
        open={dialog === 'custom'}
        onOpenChange={(open) => setDialog(open ? 'custom' : null)}
        initial={
          repeat ?? {
            frequency: 'weekly',
            interval: 1,
            weekdays: [weekdayOf(dueDate)],
            until: null,
          }
        }
        dueDate={dueDate}
        onSubmit={(next) => {
          onChange(next)
          setDialog(null)
        }}
      />
      <EndRepeatDialog
        open={dialog === 'end'}
        onOpenChange={(open) => setDialog(open ? 'end' : null)}
        until={repeat?.until ?? null}
        dueDate={dueDate}
        onChange={(until) => {
          if (repeat) onChange({ ...repeat, until })
          setDialog(null)
        }}
      />
    </>
  )
}

function weekdayOf(day: string): Weekday {
  // getDay() counts from Sunday.
  return WEEKDAYS[(dayDate(day).getDay() + 6) % 7] ?? 'mo'
}

const FREQUENCY_NAMES: Record<Frequency, () => string> = {
  daily: m.tasks_repeat_unit_day,
  weekly: m.tasks_repeat_unit_week,
  monthly: m.tasks_repeat_unit_month,
  yearly: m.tasks_repeat_unit_year,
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
      ? { ...initial, weekdays: [weekdayOf(dueDate)] }
      : initial,
  )
  const [interval, setInterval] = useState(String(initial.interval))
  const [endOpen, setEndOpen] = useState(false)
  const count = Number(interval)
  const valid = Number.isInteger(count) && count >= 1 && count <= 99
  const set = (patch: Partial<Repeat>) => setDraft((current) => ({ ...current, ...patch }))
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid) return
        // Only the due date's weekday is the plain weekly repeat ("Weekly"), which follows the date.
        const weekdays =
          draft.frequency !== 'weekly' ||
          (draft.weekdays.length === 1 && draft.weekdays[0] === weekdayOf(dueDate))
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
                    ? { frequency, weekdays: [weekdayOf(dueDate)] }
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
            <InputGroup className="w-32">
              <InputGroupAddon>
                <InputGroupText>{m.tasks_repeat_every()}</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="task-repeat-interval"
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                aria-invalid={valid ? undefined : true}
                value={interval}
                onChange={(event) => setInterval(event.target.value)}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>{FREQUENCY_NAMES[draft.frequency]()}</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </SettingRow>
          <CollapsibleContent className={COLLAPSE}>
            <ItemSeparator className="my-0" />
            <SettingRow
              label={m.tasks_repeat_weekdays_label()}
              description={m.tasks_repeat_weekdays_description({
                date: formatDate(dueDate, { short: true }),
                weekday: weekdayName(weekdayOf(dueDate)),
              })}
            >
              {(labelId) => (
                <ToggleGroup
                  multiple
                  variant="outline"
                  size="sm"
                  spacing={1}
                  aria-labelledby={labelId}
                  value={draft.weekdays}
                  // At least one day: a weekly repeat falls on some day of the week.
                  onValueChange={(days) => {
                    if (days.length > 0) set({ weekdays: days as Weekday[] })
                  }}
                >
                  {WEEKDAYS.map((day) => (
                    <ToggleGroupItem
                      key={day}
                      value={day}
                      aria-label={weekdayName(day)}
                      className="size-8 rounded-full p-0 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                    >
                      {weekdayName(day, 'narrow')}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
            </SettingRow>
          </CollapsibleContent>
        </Collapsible>
        <SettingRow label={m.tasks_repeat_end()}>
          {(labelId) => (
            <Popover open={endOpen} onOpenChange={setEndOpen}>
              <PopoverTrigger
                aria-labelledby={labelId}
                render={<Button type="button" variant="outline" size="sm" />}
              >
                <CalendarDays aria-hidden />
                {draft.until ? formatDate(dayDate(draft.until)) : m.tasks_repeat_end_never()}
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="end">
                <EndDate
                  until={draft.until}
                  dueDate={dueDate}
                  onChange={(until) => {
                    set({ until })
                    setEndOpen(false)
                  }}
                />
              </PopoverContent>
            </Popover>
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

/** The day a repeat ends on (no task after it), or "Never". */
function EndDate({
  until,
  dueDate,
  onChange,
}: {
  until: string | null
  dueDate: string
  onChange: (until: string | null) => void
}) {
  return (
    <>
      <Calendar
        {...calendarLocale()}
        mode="single"
        selected={until ? dayDate(until) : undefined}
        defaultMonth={dayDate(until ?? dueDate)}
        disabled={{ before: dayDate(dueDate) }}
        onSelect={(date) => onChange(date ? isoDay(date) : until)}
      />
      {until ? (
        <div className="flex justify-end border-t p-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            {m.tasks_repeat_end_never()}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** "End repeat…" (as in Reminders): only the end date, saved when picked. */
function EndRepeatDialog({
  open,
  onOpenChange,
  until,
  dueDate,
  onChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  until: string | null
  dueDate: string
  onChange: (until: string | null) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-auto gap-0 p-0 sm:max-w-fit">
        <DialogHeader className="p-4 pb-0">
          <DialogTitle>{m.tasks_repeat_end()}</DialogTitle>
        </DialogHeader>
        <EndDate until={until} dueDate={dueDate} onChange={onChange} />
      </DialogContent>
    </Dialog>
  )
}
