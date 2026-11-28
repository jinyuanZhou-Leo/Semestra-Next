import type { ImportItem } from '@semestra/api-client'
import { CircleAlert, ScanSearch } from 'lucide-react'
import { useId, useState } from 'react'
import { toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { weekdayName } from '@/modules/schedule/time'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Checkbox } from '@/ui/checkbox'
import { Field, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import { Switch } from '@/ui/switch'
import { FIELDS, type FieldSpec, PATCH_LABELS } from '../fields'
import { issueText, SETTLED, unsureFields } from '../labels'
import { trackEdit, useItemUpdate } from '../queries'
import type { CoursePatchData, FieldChange } from '../types'
import { EvidenceButton, UnsureIcon, useConfirmUnsure } from './Evidence'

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
      {unsure.length > 0 && !bound && item.type !== 'course_patch' ? (
        // The marked fields below, and one way to keep them all as read (a change's rows each
        // have their own).
        <p className="flex items-center gap-2 text-sm text-warning">
          <ScanSearch aria-hidden className="size-4 shrink-0" />
          {m.imports_unsure_count({ count: unsure.length })}
          {editable ? (
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0"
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
          <figcaption className="text-xs text-muted-foreground">
            {m.imports_announcement_quote()}
          </figcaption>
          <blockquote className="border-l-2 pl-3 break-words whitespace-pre-wrap">
            {item.evidence.change.quote}
          </blockquote>
        </figure>
      ) : null}
      {item.type === 'course_patch' ? (
        <PatchEditor item={item} editable={editable} />
      ) : bound ? null : (
        <FieldsEditor key={`${item.id}:${item.type}`} item={item} editable={editable} />
      )}
    </div>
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
    <div className="grid grid-cols-2 gap-3">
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
    </div>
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
  const head = (
    <div className="flex items-center gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <UnsureIcon unsure={isUnsure(item, spec.key)} />
      <EvidenceButton evidence={item.evidence[spec.key]} field={label} />
    </div>
  )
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
        <NativeSelect
          id={id}
          value={text}
          disabled={disabled}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {[1, 2, 3, 4, 5, 6, 7].map((day) => (
            <NativeSelectOption key={day} value={String(day)}>
              {weekdayName(day)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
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
    default:
      control = (
        <Input
          id={id}
          type={spec.kind}
          step={spec.kind === 'number' ? 'any' : undefined}
          value={spec.kind === 'time' ? text.slice(0, 5) : text}
          disabled={disabled}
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
    <Field className={cn(spec.wide && 'col-span-2')}>
      {head}
      {control}
    </Field>
  )
}

/**
 * A change to an existing course: old → new per field, each one can be left out
 * (`changes[field].apply`, M08 §6.2).
 */
export function PatchEditor({ item, editable }: { item: ImportItem; editable: boolean }) {
  const save = useItemUpdate({ onError: toastError })
  const confirm = useConfirmUnsure(item)
  const { changes } = item.data as CoursePatchData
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
                    variant="link"
                    size="sm"
                    className="ml-auto h-auto px-0 font-normal"
                    disabled={confirm.pending}
                    onClick={() => confirm.run([field])}
                  >
                    {m.imports_unsure_ok()}
                  </Button>
                ) : null}
              </div>
              <p className="text-muted-foreground line-through">{display(change.old) || '—'}</p>
              <p className="break-words whitespace-pre-wrap">{display(change.new)}</p>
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

function display(value: unknown): string {
  if (value == null) return ''
  if (Array.isArray(value)) {
    return value
      .map((v) =>
        typeof v === 'object' && v ? String((v as { name?: unknown }).name ?? '') : String(v),
      )
      .join(', ')
  }
  return String(value)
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
