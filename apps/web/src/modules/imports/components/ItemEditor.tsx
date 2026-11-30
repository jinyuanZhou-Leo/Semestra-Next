import type { ImportItem } from '@semestra/api-client'
import { CircleAlert, Clock2, ScanSearch } from 'lucide-react'
import { useId, useState } from 'react'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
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
import { FIELDS, type FieldSpec, PATCH_LABELS } from '../fields'
import { changeValue, issueText, SETTLED, unsureFields } from '../labels'
import { trackEdit, useItemUpdate } from '../queries'
import type { FieldChange, PatchData } from '../types'
import { EvidenceButton, LOOKS_RIGHT, UnsureIcon, useConfirmUnsure } from './Evidence'

type Values = Record<string, unknown>

/**
 * An item opened in the review table (M08 §6.2), whose row names it and where it goes: its issues
 * and its fields.
 */
export function ItemEditor({ item, editable }: { item: ImportItem; editable: boolean }) {
  const problems = item.issues.filter((issue) => !SETTLED.has(issue.code))
  // Bound to an assessment of the gradebook: nothing of the item is written (M09).
  const bound = Boolean((item.data as { existing_assessment_id?: string }).existing_assessment_id)
  const unsure = item.decision === 'accept' && !item.result ? unsureFields(item) : []
  const confirm = useConfirmUnsure(item)
  return (
    <div className="space-y-4">
      {unsure.length > 0 && !bound && !item.type.endsWith('_patch') ? (
        // The marked fields below, and one way to keep them all as read (a change's rows each
        // have their own).
        <p className="flex items-center gap-2 text-sm text-warning">
          <ScanSearch aria-hidden className="size-4 shrink-0" />
          {m.imports_unsure_count({ count: unsure.length })}
          {editable ? (
            <Button
              variant="outline"
              size="xs"
              className={LOOKS_RIGHT}
              disabled={confirm.pending}
              onClick={() => confirm.run(unsure)}
            >
              {m.imports_unsure_all_ok()}
            </Button>
          ) : null}
        </p>
      ) : null}
      {item.result?.error_code ? (
        <p className="flex gap-2 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {m.imports_item_failed({
            reason: issueText({
              code: item.result.error_code,
              params: item.result.error_params ?? {},
            }),
          })}
        </p>
      ) : null}
      {problems.length > 0 ? (
        <ul className="space-y-1 text-sm text-destructive">
          {problems.map((issue) => (
            <li key={issue.code} className="flex gap-2">
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              {issueText(issue)}
            </li>
          ))}
        </ul>
      ) : null}
      {item.evidence.change?.quote ? (
        // A change read from an announcement (M09 §4.3): the sentence that says it.
        <figure className="space-y-1 text-sm">
          <figcaption className="text-muted-foreground">
            {m.imports_announcement_quote()}
          </figcaption>
          <blockquote className="border-l-2 pl-3 break-words whitespace-pre-wrap">
            {item.evidence.change.quote}
          </blockquote>
        </figure>
      ) : null}
      {item.type.endsWith('_patch') ? (
        <PatchEditor item={item} editable={editable} />
      ) : bound ? null : (
        <FieldsEditor key={`${item.id}:${item.type}`} item={item} editable={editable} />
      )}
    </div>
  )
}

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
 * The item's fields. A change is saved when the field loses focus (switches and menus at once),
 * so what the review shows is what the commit writes; the commit waits for saves in flight.
 */
function FieldsEditor({ item, editable }: { item: ImportItem; editable: boolean }) {
  const save = useItemUpdate()
  const specs = FIELDS[item.type as keyof typeof FIELDS]
  const [values, setValues] = useState<Values>(() => pick(item.data, specs))

  const commit = (key: string, value: unknown) => {
    if (same(value, item.data[key])) return
    trackEdit(
      save
        .mutateAsync({
          path: { session_id: item.session_id, item_id: item.id },
          body: { data: { [key]: value ?? null } },
        })
        .catch((error: unknown) => {
          toastError(error)
          setValues((current) => ({ ...current, [key]: item.data[key] ?? null }))
        }),
    )
  }

  return (
    <SettingsGroup>
      {item.type === 'assessment' || item.type === 'task' ? (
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
            item={item}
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
  item,
  value,
  disabled,
  onChange,
  onCommit,
}: {
  spec: FieldSpec
  item: ImportItem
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
    default:
      control = (
        <Input
          id={id}
          type={spec.kind}
          step={spec.kind === 'number' ? 'any' : undefined}
          value={text}
          disabled={disabled}
          className={spec.wide ? 'w-72' : spec.kind === 'number' ? 'w-28' : 'w-44'}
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
  // The mark and the source sit before the control, the label stays plain like a setting's.
  return (
    <SettingRow label={label} htmlFor={id}>
      <div className="flex items-center gap-1.5">
        <UnsureIcon unsure={isUnsure(item, spec.key)} />
        <EvidenceButton evidence={item.evidence[spec.key]} field={label} />
        {control}
      </div>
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
  const { changes } = item.data as PatchData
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
        const label = PATCH_LABELS[field]?.() ?? field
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

function pick(data: Values, specs: readonly FieldSpec[]): Values {
  return Object.fromEntries(specs.map((spec) => [spec.key, data[spec.key] ?? null]))
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && a.length === 5 && b.length === 8) {
    return b.startsWith(a) // "10:00" vs "10:00:00"
  }
  return (a ?? null) === (b ?? null)
}
