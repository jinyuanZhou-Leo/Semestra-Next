import type { FieldChange } from '@semestra/api-client'
import { Clock2 } from 'lucide-react'
import { useId, useState } from 'react'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { DateField } from '@/components/DateField'
import { WeekdayPicker } from '@/components/WeekdayPicker'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Input } from '@/ui/input'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import { Switch } from '@/ui/switch'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { TIME_INPUT } from '@/lib/time-input'
import { SettingRow, SettingsGroup } from '@/app/settings/rows'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { type FieldSpec, patchLabel, typeFields } from '../fields'
import { maxLengthOf } from '../limits'
import { changeValue, draftValues, unsureFields } from '../labels'
import { trackEdit, useItemUpdate } from '../queries'
import type { ImportItem } from '../types'
import { EvidenceButton, LOOKS_RIGHT, UnsureIcon, useConfirmUnsure } from './Evidence'

type Values = Record<string, unknown>

/** An assessment goes to the gradebook (with its to-do) or only to the to-dos (M08 §6.2). */
function DestinationField({ item, editable }: { item: ImportItem; editable: boolean }) {
  const save = useItemUpdate({ onError: toastError })
  const retype = (type: 'assessment' | 'task') =>
    trackEdit(
      save
        .mutateAsync({ path: { session_id: item.session_id, item_id: item.id }, body: { type } })
        .catch(() => undefined), // reported by onError
    )
  return (
    <SettingRow label={m.imports_field_destination()}>
      <ToggleGroup
        aria-label={m.imports_field_destination()}
        value={[item.type]}
        disabled={!editable || save.isPending}
        className={SEGMENTED}
        onValueChange={(value) => {
          const next = value[0]
          if ((next === 'assessment' || next === 'task') && next !== item.type) retype(next)
        }}
      >
        <ToggleGroupItem value="assessment" className={SEGMENT}>
          {m.imports_dest_gradebook()}
        </ToggleGroupItem>
        <ToggleGroupItem value="task" className={SEGMENT}>
          {m.imports_dest_tasks()}
        </ToggleGroupItem>
      </ToggleGroup>
    </SettingRow>
  )
}

/**
 * Some of an item's fields (`keys`, in the editor's order), as settings-style rows. A change is
 * saved when the field loses focus (switches and menus at once), so what the review shows is
 * what the commit writes; the commit waits for saves in flight. `destination` adds where an
 * assessment or to-do goes.
 */
/**
 * Saves one field of an item's draft (when it changed); the commit waits for saves in flight.
 * `undo` puts the shown value back when the save fails.
 */
export function useFieldSave(item: ImportItem) {
  const save = useItemUpdate()
  return (key: string, value: unknown, undo: () => void) => {
    if (same(value, draftValues(item)[key])) return
    trackEdit(
      save
        .mutateAsync({
          path: { session_id: item.session_id, item_id: item.id },
          body: { data: { [key]: value ?? null } },
        })
        .catch((error: unknown) => {
          toastError(error)
          undo()
        }),
    )
  }
}

export function FieldsForm({
  item,
  keys,
  editable,
  destination = false,
}: {
  item: ImportItem
  keys: readonly string[]
  editable: boolean
  destination?: boolean
}) {
  const specs = typeFields(item.type).filter((spec) => keys.includes(spec.key))
  const [values, setValues] = useState<Values>(() => pick(draftValues(item), specs))
  const save = useFieldSave(item)
  const commit = (key: string, value: unknown) =>
    save(key, value, () =>
      setValues((current) => ({ ...current, [key]: draftValues(item)[key] ?? null })),
    )

  return (
    <SettingsGroup>
      {destination && (item.type === 'assessment' || item.type === 'task') ? (
        <DestinationField item={item} editable={editable} />
      ) : null}
      {/* A category going into an existing one keeps that one's name; a cancelled class only
          has its day. */}
      {specs
        .filter((spec) => !(item.type === 'category' && spec.key === 'name' && item.data.key))
        .filter(
          (spec) => !(item.type === 'class_change' && values.cancelled && movedOnly(spec.key)),
        )
        .map((spec) => (
          <FieldInput
            key={spec.key}
            spec={spec}
            maxLength={maxLengthOf(item.type, spec.key)}
            value={values[spec.key]}
            disabled={!editable}
            onChange={(value) => setValues((current) => ({ ...current, [spec.key]: value }))}
            onCommit={(value) => commit(spec.key, value)}
          />
        ))}
    </SettingsGroup>
  )
}

function movedOnly(key: string): boolean {
  return key !== 'original_date' && key !== 'cancelled'
}

function FieldInput({
  spec,
  maxLength,
  value,
  disabled,
  onChange,
  onCommit,
}: {
  spec: FieldSpec
  /** For text: the API's limit. */
  maxLength: number | undefined
  value: unknown
  disabled: boolean
  /** Typing: only the field changes. */
  onChange: (value: unknown) => void
  /** The value is final (blur, a switch, a menu): it is saved. */
  onCommit: (value: unknown) => void
}) {
  const choose = (next: unknown) => {
    onChange(next)
    onCommit(next)
  }
  const id = useId()
  const label = spec.label()
  const text = value == null ? '' : String(value)
  let control
  switch (spec.kind) {
    case 'switch': {
      // `planned_terms` is shown as "year-long"; other switches are booleans.
      const on = spec.key === 'planned_terms' ? Number(value ?? 1) > 1 : Boolean(value)
      control = (
        <Switch
          id={id}
          checked={on}
          disabled={disabled}
          onCheckedChange={(next) => choose(spec.key === 'planned_terms' ? (next ? 2 : 1) : next)}
        />
      )
      break
    }
    case 'weekday':
      control = (
        <WeekdayPicker
          aria-label={label}
          disabled={disabled}
          value={Number(value ?? 1)}
          onValueChange={choose}
        />
      )
      break
    case 'recurrence':
      control = (
        <NativeSelect
          id={id}
          value={text || 'weekly'}
          disabled={disabled}
          onChange={(e) => choose(e.target.value)}
        >
          <NativeSelectOption value="weekly">{m.imports_recurrence_weekly()}</NativeSelectOption>
          <NativeSelectOption value="biweekly">
            {m.imports_recurrence_biweekly()}
          </NativeSelectOption>
        </NativeSelect>
      )
      break
    case 'time':
      control = (
        <InputGroup className="w-40">
          <InputGroupInput
            id={id}
            type="time"
            className={TIME_INPUT}
            value={text.slice(0, 5)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
            onBlur={() => onCommit(value)}
          />
          <InputGroupAddon>
            <Clock2 aria-hidden />
          </InputGroupAddon>
        </InputGroup>
      )
      break
    case 'date':
      control = (
        <DateField
          id={id}
          className="w-40"
          value={text}
          placeholder={label}
          disabled={disabled}
          onChange={(day) => choose(day || null)}
        />
      )
      break
    default:
      control = (
        <Input
          id={id}
          type={spec.kind}
          step={spec.kind === 'number' ? 'any' : undefined}
          maxLength={spec.kind === 'text' ? maxLength : undefined}
          value={text}
          disabled={disabled}
          className={spec.kind === 'number' ? 'w-28' : 'w-40'}
          aria-invalid={spec.key === 'title' && !text.trim() ? true : undefined}
          onChange={(e) => {
            const raw = e.target.value
            if (raw === '') onChange(null)
            else onChange(spec.kind === 'number' ? Number(raw) : raw)
          }}
          onBlur={() => onCommit(value)}
        />
      )
  }
  return (
    <SettingRow label={label} htmlFor={id}>
      {control}
    </SettingRow>
  )
}

/**
 * A change to an existing course: old → new per field, each one can be left out
 * (`changes[field].apply`, M08 §6.2).
 */
export function PatchEditor({ item, editable }: { item: ImportItem; editable: boolean }) {
  const save = useItemUpdate({ onError: toastError })
  const confirm = useConfirmUnsure(item)
  const changes = 'changes' in item.data ? item.data.changes : {}
  const toggle = (field: string, change: FieldChange, apply: boolean) =>
    trackEdit(
      save
        .mutateAsync({
          path: { session_id: item.session_id, item_id: item.id },
          body: { data: { changes: { [field]: { ...change, apply } } } },
        })
        .catch(() => undefined), // reported by onError
    )
  return (
    <ul className="divide-y rounded-2xl border">
      {Object.entries(changes).map(([field, change]) => {
        const label = patchLabel(field)
        return (
          <li
            key={field}
            data-unsure={isUnsure(item, field) || undefined}
            className="flex gap-3 p-3"
          >
            <Checkbox
              aria-label={m.imports_patch_apply({ field: label })}
              checked={change.apply !== false}
              disabled={!editable || save.isPending}
              onCheckedChange={(on) => toggle(field, change, on)}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1 space-y-1 text-sm">
              <div className="flex items-center gap-1.5 font-medium">
                {label}
                <UnsureIcon unsure={isUnsure(item, field)} />
                <EvidenceButton evidence={item.evidence[field]} field={label} />
                {editable && isUnsure(item, field) ? (
                  <Button
                    variant="outline"
                    size="xs"
                    className={cn('ml-auto font-normal', LOOKS_RIGHT)}
                    disabled={confirm.pending}
                    onClick={() => confirm.run([field])}
                  >
                    {m.imports_unsure_ok()}
                  </Button>
                ) : null}
              </div>
              <p className="text-muted-foreground line-through">
                {changeValue(field, change.old) || '—'}
              </p>
              <p className="break-words whitespace-pre-wrap">{changeValue(field, change.new)}</p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function isUnsure(item: ImportItem, field: string): boolean {
  return unsureFields(item, [field]).length > 0
}

function pick(data: Readonly<Values>, specs: readonly FieldSpec[]): Values {
  return Object.fromEntries(specs.map((spec) => [spec.key, data[spec.key] ?? null]))
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && a.length === 5 && b.length === 8) {
    return b.startsWith(a) // "10:00" vs "10:00:00"
  }
  return (a ?? null) === (b ?? null)
}
