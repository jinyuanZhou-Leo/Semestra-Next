import { calendarLocale } from '@/lib/calendar'
import { intl } from '@/lib/format'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'

type Choice =
  | {
      multiple: true
      value: readonly number[]
      /** Never empty: the last picked day can't be turned off. */
      onValueChange: (days: number[]) => void
    }
  | { multiple?: false; value: number; onValueChange: (day: number) => void }

type Props = Choice & {
  'aria-labelledby'?: string
  'aria-label'?: string
  disabled?: boolean
}

/**
 * The days of the week (ISO: 1 = Monday … 7 = Sunday) as a row of round buttons, in the order the calendar shows them (Sunday
 * first when the week starts on Sunday). One day or several; a pick always keeps at least one.
 */
export function WeekdayPicker(props: Props) {
  const days = calendarLocale().weekStartsOn === 0 ? [7, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 7]
  // One character a day where that tells the days apart (一…日), otherwise the short names.
  const narrow = days.map((day) => weekdayLabel(day, 'narrow'))
  const labels = new Set(narrow).size === 7 ? narrow : days.map((d) => weekdayLabel(d, 'short'))
  const value = props.multiple ? props.value.map(String) : [String(props.value)]

  return (
    <ToggleGroup
      multiple={props.multiple ?? false}
      variant="outline"
      size="sm"
      spacing={1}
      aria-label={props['aria-label']}
      aria-labelledby={props['aria-labelledby']}
      disabled={props.disabled}
      value={value}
      onValueChange={(next: string[]) => {
        if (next.length === 0) return
        const picked = next.map(Number)
        if (props.multiple) props.onValueChange(picked)
        else props.onValueChange(picked[picked.length - 1]!)
      }}
    >
      {days.map((day, index) => (
        <ToggleGroupItem
          key={day}
          value={String(day)}
          aria-label={weekdayLabel(day, 'long')}
          className="h-8 min-w-8 rounded-full px-2 aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
        >
          {labels[index]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function weekdayLabel(day: number, width: 'long' | 'short' | 'narrow'): string {
  // 2024-01-01 was a Monday.
  return intl(Intl.DateTimeFormat, { weekday: width }).format(new Date(2024, 0, day))
}
