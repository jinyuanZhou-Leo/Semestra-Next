import type { AgentProposalOut, EventTrigger, Schedule } from '@semestra/api-client'
import { ArrowRight, Clock2 } from 'lucide-react'
import { Fragment, useId, useState } from 'react'
import { useAllModules } from '@/app/registry'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/ui/input-group'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import { Switch } from '@/ui/switch'
import { Textarea } from '@/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { DateField } from '@/components/DateField'
import { FRAMED_SCROLLBAR } from '@/lib/scroll-area'
import { TIME_INPUT } from '@/lib/time-input'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/ui/scroll-area'
import { fieldLabel, recordParts, type Shown, type ShownRecord, shownText } from '../labels'
import { scheduleText } from '../routines/schedule'
import { type Permission, permissionLabel } from '../routines/permission'
import { eventText } from '../routines/trigger'
import type { Change } from '../stream'

/** A choice of a field with fixed values, as the server words it (`shown.edit_schema`). */
type Option = { v: string; shown: Shown }

type Schema = {
  type?: string
  format?: string
  maxLength?: number
  title?: string
  enum?: unknown[]
  'x-options'?: Option[]
  anyOf?: Schema[]
  $ref?: string
  properties?: Record<string, Schema>
  $defs?: Record<string, Schema>
}

type Preview = {
  target?: string
  changes?: Change[]
  link?: { to: string; page?: string }
}

/** The schema of one argument, following `$ref` and dropping the `null` of optional fields. */
function resolve(schema: Schema | undefined, root: Schema): Schema | undefined {
  if (!schema) return undefined
  if (schema.$ref) {
    const name = schema.$ref.split('/').at(-1) ?? ''
    return resolve(root.$defs?.[name], root)
  }
  if (schema.anyOf) {
    const nonNull = schema.anyOf.find((s) => s.type !== 'null')
    const inner = resolve(nonNull, root)
    return inner ? { ...inner, title: schema.title ?? inner.title } : undefined
  }
  return schema
}

type Editable = {
  key: string
  schema: Schema
  kind: 'text' | 'long' | 'date' | 'time' | 'number' | 'boolean' | 'enum'
  options: Option[]
}

/** Text that may run to paragraphs (a task's notes) gets a box of several lines. */
const LONG_TEXT = 500

function kindOf(schema: Schema): Editable['kind'] | null {
  if (schema.enum) return 'enum'
  if (schema.type === 'boolean') return 'boolean'
  if (schema.type === 'number' || schema.type === 'integer') return 'number'
  if (schema.type !== 'string') return null
  if (schema.format === 'date') return 'date'
  if (schema.format === 'time') return 'time'
  return (schema.maxLength ?? 0) > LONG_TEXT ? 'long' : 'text'
}

/** The arguments a person can change: plain values, not ids, in the order the card lists them
 * (the order of the call's arguments). */
export function editableFields(proposal: AgentProposalOut): Editable[] {
  const root = (proposal.input_schema ?? {}) as Schema
  const properties = root.properties ?? {}
  const out: Editable[] = []
  for (const key of Object.keys(proposal.args)) {
    const raw = properties[key]
    if (!raw || key === 'id' || key.endsWith('_id') || key.endsWith('_ids')) continue
    const schema = resolve(raw, root)
    const kind = schema ? kindOf(schema) : null
    if (schema && kind) out.push({ key, schema, kind, options: raw['x-options'] ?? [] })
  }
  return out
}

export function EditForm({
  proposal,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  disabled,
}: {
  proposal: AgentProposalOut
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

/** Fields whose whole value reads as one phrase the app words from its own catalog (a card's
 * title, a routine's schedule, trigger and permission); the server's tokens word the rest. */
const PHRASED = new Set(['card', 'schedule', 'permission', 'event'])

export function changeText(
  change: Change,
  side: 'before' | 'after',
  cardTitles: ReadonlyMap<string, string>,
): string {
  const value = change[side]
  const shown = change.shown?.[side]
  if (PHRASED.has(change.field) && value !== null && value !== undefined) {
    if (change.field === 'card' && typeof value === 'string') return cardTitles.get(value) ?? value
    if (change.field === 'schedule' && typeof value === 'object') {
      return scheduleText(value as unknown as Schedule)
    }
    if (change.field === 'permission' && typeof value === 'string') {
      return permissionLabel(value as Permission)
    }
    if (change.field === 'event' && typeof value === 'object') {
      // The card has the courses' names next to their ids.
      const event = value as unknown as EventTrigger & { courses?: string[] }
      const names = new Map((event.course_ids ?? []).map((id, i) => [id, event.courses?.[i] ?? id]))
      return eventText(event, names)
    }
  }
  return shown ? shownText(shown) : '—'
}

/** Longer text (a note) is cut on a row; the whole of it shows on hover. */
const ROW_TEXT = 120

/** One part of a row ("Tue 17:00–18:00", "SF 2001"): kept on one line unless it is longer
 * than the row, cut when very long; the " ·" after it stays with it. */
function Part({ text, last }: { text: string; last: boolean }) {
  const cut = text.length > ROW_TEXT ? `${text.slice(0, ROW_TEXT).trimEnd()}…` : text
  return (
    <span title={cut === text ? undefined : text} className="inline-block max-w-full wrap-anywhere">
      {last ? cut : `${cut}\u00a0·`}
    </span>
  )
}

/** A row's parts, " · " between them. */
function Parts({ parts }: { parts: readonly string[] }) {
  return (
    <p className="text-muted-foreground">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 ? ' ' : null}
          <Part text={part} last={i === parts.length - 1} />
        </Fragment>
      ))}
    </p>
  )
}

/** A framed list that scrolls within a fixed height: the viewport fills the frame and shrinks
 * with it, as in the LMS sync panel. */
export const FRAMED_LIST = cn(
  'flex max-h-72 flex-col rounded-xl border [&>[data-slot=scroll-area-viewport]]:h-auto [&>[data-slot=scroll-area-viewport]]:min-h-0 [&>[data-slot=scroll-area-viewport]]:flex-1',
  FRAMED_SCROLLBAR,
)

/** New records (sections, tasks): a row each, its name first (two lines at most), then what it
 * says; its own lists of records (a section's times) a line each. The list scrolls within a
 * fixed height. */
function RecordRows({ records }: { records: readonly ShownRecord[] }) {
  return (
    <ScrollArea className={FRAMED_LIST}>
      <ul className="divide-y">
        {records.map((record, i) => {
          const details = recordParts(record)
          const heading = record.name || details.shift() || ''
          return (
            <li key={i} className="space-y-0.5 px-3 py-2">
              <p title={heading} className="line-clamp-2 font-medium wrap-anywhere">
                {heading}
              </p>
              {details.length > 0 ? <Parts parts={details} /> : null}
              {record.lists.flatMap(({ field, records: inner }) =>
                inner.map((each, j) => (
                  <Parts
                    key={`${field}:${j}`}
                    parts={[each.name, ...recordParts(each)].filter(Boolean)}
                  />
                )),
              )}
            </li>
          )
        })}
      </ul>
    </ScrollArea>
  )
}

/** A write's before → after list (M12 §3.5), on its card and later in its step. A value a
 * delete removes is struck through, without a "cleared" after it. New records (a list of
 * sections) are rows of their own under the field's name and count. `schema` (the card's
 * input schema, only while it waits) names fields the shared labels do not and leaves out
 * what a new record gets anyway. */
export function ChangeList({
  changes,
  destructive = false,
  schema,
}: {
  changes: readonly Change[]
  destructive?: boolean
  schema?: Record<string, unknown> | null
}) {
  const modules = useAllModules()
  if (changes.length === 0) return null
  const root = (schema ?? {}) as Schema
  const cardTitles = new Map(
    modules.flatMap((module) => (module.cards ?? []).map((card) => [card.id, card.title()])),
  )
  const label = (change: Change) =>
    change.label ?? fieldLabel(change.field, resolve(root.properties?.[change.field], root)?.title)
  const lists = changes.filter((change) => change.shown?.after?.k === 'records')
  const rows = changes.filter((change) => !lists.includes(change))
  const arrows = rows.some((change) => 'before' in change)
  // A routine given full access may delete without asking: said as plainly as in its dialog.
  // A routine being deleted gives nothing.
  const fullAccess =
    !destructive && changes.some((c) => c.field === 'permission' && c.after === 'all')
  return (
    <div className="space-y-3 text-sm">
      {rows.length > 0 ? (
        // Label | before | → | after: arrows in one column, each side at most a share of the
        // width and long values wrapped (three lines at most, the rest on hover).
        <dl
          className={cn(
            'grid items-baseline gap-x-3 gap-y-1',
            arrows
              ? 'grid-cols-[fit-content(30%)_fit-content(35%)_auto_minmax(0,1fr)]'
              : 'grid-cols-[fit-content(30%)_minmax(0,1fr)]',
          )}
        >
          {rows.map((change) => {
            const removed = destructive && change.after === null && 'before' in change
            const before = 'before' in change ? changeText(change, 'before', cardTitles) : null
            const after = removed ? null : changeText(change, 'after', cardTitles)
            return (
              <div key={`${change.field}:${change.label ?? ''}`} className="contents">
                <dt className="line-clamp-2 text-muted-foreground wrap-anywhere">
                  {label(change)}
                </dt>
                <dd className="contents">
                  {before !== null ? (
                    <>
                      <span
                        title={before}
                        className={cn(
                          'line-clamp-3 text-muted-foreground line-through wrap-anywhere',
                          removed && 'col-span-3',
                        )}
                      >
                        {before}
                      </span>
                      {removed ? null : (
                        <ArrowRight
                          aria-label={m.assistant_proposal_becomes()}
                          className="mt-1 size-3 self-start"
                        />
                      )}
                    </>
                  ) : null}
                  {after !== null ? (
                    <span
                      title={after}
                      className={cn(
                        'line-clamp-3 font-medium wrap-anywhere',
                        arrows && before === null && 'col-span-3',
                        ((fullAccess && change.field === 'permission' && change.after === 'all') ||
                          change.field === 'term_usage') &&
                          'text-destructive',
                      )}
                    >
                      {after}
                    </span>
                  ) : null}
                </dd>
              </div>
            )
          })}
        </dl>
      ) : null}
      {lists.map((change) => {
        const shown = change.shown?.after as Extract<Shown, { k: 'records' }>
        return (
          <section key={change.field} className="space-y-1.5">
            <h3 className="text-xs text-muted-foreground">
              {m.assistant_proposal_records({
                label: label(change),
                count: shown.count,
              })}
            </h3>
            <RecordRows records={shown.records} />
          </section>
        )
      })}
      {fullAccess ? (
        <p className="text-sm text-destructive">
          {m.routines_permission_all_confirm_description()}
        </p>
      ) : null}
    </div>
  )
}

/** What a proposal changes, from the capability's preview. */
export function proposalChanges(proposal: AgentProposalOut): Change[] {
  return ((proposal.preview ?? {}) as Preview).changes ?? []
}

export function ProposalChanges({ proposal }: { proposal: AgentProposalOut }) {
  return (
    <ChangeList
      changes={proposalChanges(proposal)}
      destructive={proposal.effect === 'destructive'}
      schema={proposal.input_schema}
    />
  )
}

/** Where the change can be seen, from the capability's preview. */
export function proposalLink(proposal: AgentProposalOut): string | null {
  return ((proposal.preview ?? {}) as Preview).link?.to ?? null
}

export type Conflict = {
  key: string
  subject: string
  kind: 'overwrite' | 'duplicate'
  field?: string | null
  before?: unknown
  after?: unknown
  /** `before` and `after` in words' tokens (`agent/shown.py`). */
  shown: { before: Shown; after: Shown }
  keep: boolean
}

/** Where a write meets what the user has (an import's commit): each one is a choice, keep
 * what is there or take the new value, leave a duplicate out or add it anyway (M12 §3.5). */
export function ConflictList({
  conflicts,
  keep,
  onChange,
  disabled,
}: {
  conflicts: readonly Conflict[]
  keep: Readonly<Record<string, boolean>>
  onChange: (key: string, keep: boolean) => void
  disabled: boolean
}) {
  if (conflicts.length === 0) return null
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs text-muted-foreground">{m.assistant_conflicts_title()}</h3>
      <ul className="divide-y rounded-xl border">
        {conflicts.map((conflict) => {
          const overwrite = conflict.kind === 'overwrite'
          const kept = keep[conflict.key] ?? conflict.keep
          return (
            <li key={conflict.key} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium">
                  {overwrite && conflict.field
                    ? `${conflict.subject} · ${fieldLabel(conflict.field)}`
                    : conflict.subject}
                </p>
                <p className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
                  {overwrite ? (
                    <>
                      <span className="max-w-1/2 shrink-0 truncate line-through">
                        {shownText(conflict.shown.before)}
                      </span>
                      <ArrowRight
                        aria-label={m.assistant_proposal_becomes()}
                        className="size-3 shrink-0 self-center"
                      />
                      <span className="truncate text-foreground">
                        {shownText(conflict.shown.after)}
                      </span>
                    </>
                  ) : (
                    <span className="truncate">{m.assistant_conflict_duplicate()}</span>
                  )}
                </p>
              </div>
              <ToggleGroup
                aria-label={conflict.subject}
                className={SEGMENTED}
                value={[kept ? 'keep' : 'take']}
                disabled={disabled}
                onValueChange={(value) => {
                  if (value[0]) onChange(conflict.key, value[0] === 'keep')
                }}
              >
                <ToggleGroupItem value="keep" size="sm" className={SEGMENT}>
                  {overwrite ? m.assistant_conflict_keep() : m.assistant_conflict_skip()}
                </ToggleGroupItem>
                <ToggleGroupItem value="take" size="sm" className={SEGMENT}>
                  {overwrite ? m.assistant_conflict_replace() : m.assistant_conflict_add()}
                </ToggleGroupItem>
              </ToggleGroup>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
