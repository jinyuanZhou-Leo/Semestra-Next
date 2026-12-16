import type { AgentCallOut } from '@semestra/api-client'
import { Clock2 } from 'lucide-react'
import { useId, useState } from 'react'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import { Switch } from '@/ui/switch'
import { Textarea } from '@/ui/textarea'
import { DateField } from '@/components/DateField'
import { TIME_INPUT } from '@/lib/time-input'
import { fieldLabel, shownText } from '../labels'
import { editableFields } from './ProposalCard'

/**
 * The fields of a change Sem proposes, to change before approving it (M12 §6.3). Opened by the
 * proposal's Edit button, so it loads on demand (`PendingDock`).
 */
export function EditForm({
  proposal,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  disabled,
}: {
  proposal: AgentCallOut
  /** The values to start from, when not the call's own (an edit made before). */
  initial?: Record<string, unknown>
  /** What submitting does; approving the change by default. */
  submitLabel?: string
  onSubmit: (args: Record<string, unknown>) => void
  onCancel: () => void
  disabled: boolean
}) {
  const id = useId()
  const fields = editableFields(proposal)
  const [values, setValues] = useState<Record<string, unknown>>(initial ?? proposal.args)
  const set = (key: string, value: unknown) =>
    setValues((current) => ({ ...current, [key]: value }))
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(values)
      }}
    >
      <FieldGroup className="gap-3">
        {fields.map(({ key, schema, kind, options }) => {
          const label = fieldLabel(key, schema.title)
          const value = values[key]
          const inputId = `${id}-${key}`
          if (kind === 'boolean') {
            return (
              <Field key={key} orientation="horizontal">
                <Switch
                  id={inputId}
                  checked={Boolean(value)}
                  onCheckedChange={(checked) => set(key, checked)}
                />
                <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
              </Field>
            )
          }
          return (
            <Field key={key}>
              <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
              {kind === 'enum' ? (
                <NativeSelect
                  id={inputId}
                  value={String(value ?? '')}
                  onChange={(event) => set(key, event.target.value)}
                >
                  {options.map((option) => (
                    <NativeSelectOption key={option.v} value={option.v}>
                      {shownText(option.shown)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              ) : kind === 'date' ? (
                <DateField
                  id={inputId}
                  value={typeof value === 'string' ? value : ''}
                  placeholder={m.assistant_edit_no_date()}
                  onChange={(day) => set(key, day || null)}
                />
              ) : kind === 'time' ? (
                <InputGroup>
                  <InputGroupInput
                    id={inputId}
                    type="time"
                    className={TIME_INPUT}
                    value={typeof value === 'string' ? value.slice(0, 5) : ''}
                    onChange={(event) => set(key, event.target.value || null)}
                  />
                  <InputGroupAddon>
                    <Clock2 aria-hidden />
                  </InputGroupAddon>
                </InputGroup>
              ) : kind === 'long' ? (
                <Textarea
                  id={inputId}
                  rows={3}
                  value={value === null || value === undefined ? '' : String(value)}
                  onChange={(event) => set(key, event.target.value)}
                />
              ) : (
                <Input
                  id={inputId}
                  type={kind === 'number' ? 'number' : 'text'}
                  step="any"
                  value={value === null || value === undefined ? '' : String(value)}
                  onChange={(event) => {
                    const text = event.target.value
                    if (kind === 'number') set(key, text === '' ? null : Number(text))
                    else set(key, text)
                  }}
                />
              )}
            </Field>
          )
        })}
      </FieldGroup>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={disabled}>
          {m.common_cancel()}
        </Button>
        <Button type="submit" size="sm" disabled={disabled}>
          {submitLabel ?? m.assistant_proposal_save_approve()}
        </Button>
      </div>
    </form>
  )
}
