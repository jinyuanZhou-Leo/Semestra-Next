import { Input } from '@/ui/input'
import { formatTime } from '@/lib/format'
import { Switch } from '@/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { ChoiceControl } from './choice'
import { NumberField, useRowDescription } from './rows'
import type { FieldDescriptor } from './schema'
import { type TextParams, fieldLabel, optionHint, optionLabel } from './texts'

export type ControlProps = {
  namespace: string
  field: FieldDescriptor
  id: string
  labelId: string
  value: unknown
  onChange: (value: unknown) => void
  /** Shows the value of the level above, which the form follows. */
  disabled?: boolean
  /** Values the option texts take (`NamespaceForm`'s `params`). */
  params?: TextParams
}

/** Midnight at the end of a day, which only a range's end can be. */
const END_OF_DAY = '24:00'
const STEP_MINUTES = 30

/** The times of day a time setting offers, every half hour. */
const TIMES = Array.from({ length: (24 * 60) / STEP_MINUTES }, (_, index) => {
  const minutes = index * STEP_MINUTES
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`
})

/** In the account's clock format; the end of the day reads "24:00", or "12:00 AM" on a 12-hour clock. */
function timeLabel(time: string): string {
  if (time !== END_OF_DAY) return formatTime(time)
  const midnight = formatTime('00:00')
  return midnight === '00:00' ? END_OF_DAY : midnight
}

const asTime = (value: unknown) => (typeof value === 'string' ? value.slice(0, 5) : '')

/** A time of day, picked from a list in the account's clock format. */
function TimeSelect({
  value,
  onChange,
  after,
  before,
  ...props
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  /** Only times after this one, up to the end of the day. */
  after?: string
  /** Only times before this one. */
  before?: string
  disabled?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
}) {
  const described = useRowDescription()
  const offered = [...TIMES, ...(after === undefined ? [] : [END_OF_DAY])].filter(
    (time) => (after === undefined || time > after) && (before === undefined || time < before),
  )
  // A time set elsewhere (Sem, an earlier version) stays selectable.
  const times = value === '' || offered.includes(value) ? offered : [...offered, value].sort()
  const { id, disabled, ...names } = props
  return (
    <Select
      value={value}
      items={times.map((time) => ({ value: time, label: timeLabel(time) }))}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next)
      }}
    >
      <SelectTrigger id={id} {...names} aria-describedby={described} className="w-28 tabular-nums">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {times.map((time) => (
            <SelectItem key={time} value={time} className="tabular-nums">
              {timeLabel(time)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

/** Two times of one setting: "from – to" (`FieldOverrides.ranges`). */
export function TimeRangeControl({
  namespace,
  field,
  end,
  labelId,
  value,
  endValue,
  onChange,
  disabled,
}: {
  namespace: string
  field: FieldDescriptor
  end: FieldDescriptor
  labelId: string
  value: unknown
  endValue: unknown
  onChange: (key: string, value: string) => void
  disabled?: boolean
}) {
  const from = asTime(value)
  const to = asTime(endValue)
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a fieldset cannot be a flex row's label target
    <div role="group" aria-labelledby={labelId} className="flex items-center gap-2">
      <TimeSelect
        aria-label={fieldLabel(namespace, field.key)}
        value={from}
        before={field.sameDay ? to : undefined}
        disabled={disabled}
        onChange={(next) => onChange(field.key, next)}
      />
      <span aria-hidden className="text-muted-foreground">
        –
      </span>
      <TimeSelect
        aria-label={fieldLabel(namespace, end.key)}
        value={to}
        after={field.sameDay ? from : undefined}
        disabled={disabled}
        onChange={(next) => onChange(end.key, next)}
      />
    </div>
  )
}

/** A field's control, by what kind of value it holds. */
export function FieldControlView(props: ControlProps) {
  const { namespace, field, id, labelId, value, onChange, disabled, params } = props
  const described = useRowDescription()
  switch (field.control) {
    case 'switch':
      return (
        <Switch
          id={id}
          aria-labelledby={labelId}
          aria-describedby={described}
          disabled={disabled}
          checked={value === true}
          onCheckedChange={(checked) => onChange(checked)}
        />
      )
    case 'segmented':
    case 'select': {
      const options = field.options.map((o) => ({
        value: String(o),
        label: optionLabel(namespace, field.key, o, params),
        hint: optionHint(namespace, field.key, o, params),
      }))
      return (
        <ChoiceControl
          id={id}
          labelId={labelId}
          options={options}
          disabled={disabled}
          value={String(value)}
          onChange={(next) => onChange(field.options.find((o) => String(o) === next))}
        />
      )
    }
    case 'number':
      return (
        <NumberField
          id={id}
          labelId={labelId}
          min={field.min}
          max={field.max}
          nullable={field.nullable}
          integer={field.integer}
          disabled={disabled}
          value={typeof value === 'number' ? value : null}
          onChange={onChange}
        />
      )
    case 'time':
      return (
        <TimeSelect
          id={id}
          aria-labelledby={labelId}
          disabled={disabled}
          value={asTime(value)}
          onChange={onChange}
        />
      )
    case 'text':
      return (
        <Input
          id={id}
          aria-labelledby={labelId}
          aria-describedby={described}
          className="w-64"
          disabled={disabled}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(event.target.value)}
        />
      )
  }
}
