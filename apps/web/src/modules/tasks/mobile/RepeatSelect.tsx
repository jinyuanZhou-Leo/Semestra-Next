import type { Task } from '@semestra/api-client'
import { m } from '@/paraglide/messages'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import {
  fullRepeat,
  PRESET_NAMES,
  PRESETS,
  type Preset,
  presetOf,
  presetRepeat,
  type Repeat,
  repeatLabel,
} from '../repeat'

/** The phone's repeat picker: the presets, plus a custom repeat set on a computer as it is. */
export function RepeatSelect({
  id,
  repeat: value,
  onChange,
}: {
  id: string
  repeat: Task['repeat']
  onChange: (repeat: Repeat | null) => void
}) {
  const repeat = value ? fullRepeat(value) : null
  const preset = repeat ? presetOf(repeat) : null
  return (
    <NativeSelect
      id={id}
      value={repeat ? (preset ?? 'custom') : 'none'}
      onChange={(event) => {
        const next = event.target.value
        if (next === 'none') onChange(null)
        else if (next !== 'custom') onChange(presetRepeat(next as Preset, repeat?.until ?? null))
      }}
    >
      <NativeSelectOption value="none">{m.tasks_repeat_none()}</NativeSelectOption>
      {PRESETS.map((p) => (
        <NativeSelectOption key={p} value={p}>
          {PRESET_NAMES[p]()}
        </NativeSelectOption>
      ))}
      {repeat && !preset ? (
        <NativeSelectOption value="custom" disabled>
          {repeatLabel(repeat)}
        </NativeSelectOption>
      ) : null}
    </NativeSelect>
  )
}
