import type { AgentProposalOut, EventTrigger, Schedule, TermUsage } from '@semestra/api-client'
import { ArrowRight } from 'lucide-react'
import { Fragment, useId, useState } from 'react'
import { useAllModules } from '@/app/registry'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { NativeSelect, NativeSelectOption } from '@/ui/native-select'
import { Switch } from '@/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/ui/toggle-group'
import { SEGMENT, SEGMENTED } from '@/lib/segmented'
import { cn } from '@/lib/utils'
import { termUsageText } from '@/modules/academics/term-usage'
import { ScrollArea } from '@/ui/scroll-area'
import {
  fieldLabel,
  formatValue,
  isRecord,
  isRecordList,
  recordDetails,
  recordLists,
  recordName,
} from '../labels'
import { scheduleText } from '../routines/schedule'
import { type Permission, permissionLabel } from '../routines/permission'
import { eventText } from '../routines/trigger'
import type { Change } from '../stream'

type Schema = {
  type?: string
  title?: string
  enum?: unknown[]
  anyOf?: Schema[]
  $ref?: string
  default?: unknown
  items?: Schema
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

/** A new record without the fields it would have anyway (a time is shown in the calendar,
 * a section skips breaks): what is left is what this change decides. */
function withoutDefaults(value: unknown, schema: Schema | undefined, root: Schema): unknown {
  const own = resolve(schema, root)
  if (Array.isArray(value)) return value.map((each) => withoutDefaults(each, own?.items, root))
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    const field = resolve(own?.properties?.[key], root)
    if (field && 'default' in field && JSON.stringify(field.default) === JSON.stringify(inner)) {
      continue
    }
    out[key] = withoutDefaults(inner, own?.properties?.[key], root)
  }
  return out
}

type Editable = { key: string; schema: Schema; kind: 'text' | 'number' | 'boolean' | 'enum' }

/** The arguments a person can change: plain values, not ids. */
export function editableFields(proposal: AgentProposalOut): Editable[] {
  const root = (proposal.input_schema ?? {}) as Schema
  const out: Editable[] = []
  for (const [key, raw] of Object.entries(root.properties ?? {})) {
    if (key === 'id' || key.endsWith('_id') || key.endsWith('_ids')) continue
    const schema = resolve(raw, root)
    if (!schema) continue
    const kind = schema.enum
      ? 'enum'
      : schema.type === 'boolean'
        ? 'boolean'
        : schema.type === 'number' || schema.type === 'integer'
          ? 'number'
          : schema.type === 'string'
            ? 'text'
            : null
    if (kind && key in proposal.args) out.push({ key, schema, kind })
  }
  return out
}

export function EditForm({
  proposal,
  onSubmit,
  onCancel,
  disabled,
}: {
  proposal: AgentProposalOut
  onSubmit: (args: Record<string, unknown>) => void
  onCancel: () => void
  disabled: boolean
}) {
  const id = useId()
  const fields = editableFields(proposal)
  const [values, setValues] = useState<Record<string, unknown>>(proposal.args)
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
        {fields.map(({ key, schema, kind }) => {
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
                  {(schema.enum ?? []).map((option) => (
                    <NativeSelectOption key={String(option)} value={String(option)}>
                      {String(option)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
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
          {m.assistant_proposal_save_approve()}
        </Button>
      </div>
    </form>
  )
}

/** What an empty value means for a field: a task without a list is in the inbox, a file
 * without a folder at the course's root, a class without a change as scheduled. */
function emptyText(field: string, after: boolean): string {
  if (field === 'list') return m.tasks_view_inbox()
  if (field === 'folder') return m.assistant_value_root_folder()
  if (field === 'exception') return m.assistant_value_as_scheduled()
  return after ? m.assistant_value_cleared() : formatValue(null)
}

/** Fields whose whole value reads as one phrase (`changeText`), even when it is a list of
 * records. */
const PHRASED = new Set(['card', 'schedule', 'term_usage', 'permission', 'event'])

function changeText(
  change: Change,
  side: 'before' | 'after',
  cardTitles: ReadonlyMap<string, string>,
): string {
  const value = change[side]
  if (value === null || value === undefined) return emptyText(change.field, side === 'after')
  if (change.field === 'card' && typeof value === 'string') return cardTitles.get(value) ?? value
  if (change.field === 'schedule' && typeof value === 'object') {
    return scheduleText(value as unknown as Schedule)
  }
  if (change.field === 'term_usage' && Array.isArray(value)) {
    return termUsageText(value as unknown as TermUsage[])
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
  const text = formatValue(value, change.field)
  const count = change.count
  if (Array.isArray(value) && count !== undefined && count > value.length) {
    return m.assistant_value_more({ items: text, more: count - value.length })
  }
  return text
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

/** New records (sections, tasks): a row each, its name first (two lines at most), then what it
 * says; its own lists of records (a section's times) a line each. The list scrolls within a
 * fixed height. */
function RecordRows({ records }: { records: readonly Record<string, unknown>[] }) {
  return (
    <ScrollArea className="max-h-72 rounded-xl border **:data-[slot=scroll-area-viewport]:max-h-72">
      <ul className="divide-y">
        {records.map((record, i) => {
          const name = recordName(record)
          const details = recordDetails(record)
          const heading = name || details.shift() || ''
          return (
            <li key={i} className="space-y-0.5 px-3 py-2">
              <p title={heading} className="line-clamp-2 font-medium wrap-anywhere">
                {heading}
              </p>
              {details.length > 0 ? <Parts parts={details} /> : null}
              {recordLists(record).flatMap(([field, inner]) =>
                inner.map((each, j) => (
                  <Parts
                    key={`${field}:${j}`}
                    parts={[recordName(each), ...recordDetails(each)].filter(Boolean)}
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
  const shown = changes.map((change) =>
    'before' in change
      ? change
      : { ...change, after: withoutDefaults(change.after, root.properties?.[change.field], root) },
  )
  const lists = shown.filter(
    (change) =>
      !('before' in change) && !PHRASED.has(change.field) && isRecordList(change.after),
  )
  const rows = shown.filter((change) => !lists.includes(change))
  const arrows = rows.some((change) => 'before' in change)
  // A routine given full access may delete without asking: said as plainly as in its dialog.
  const fullAccess = changes.some((c) => c.field === 'permission' && c.after === 'all')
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
                        ((change.field === 'permission' && change.after === 'all') ||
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
        const records = change.after as Record<string, unknown>[]
        return (
          <section key={change.field} className="space-y-1.5">
            <h3 className="text-xs text-muted-foreground">
              {m.assistant_proposal_records({
                label: label(change),
                count: change.count ?? records.length,
              })}
            </h3>
            <RecordRows records={records} />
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
                        {formatValue(conflict.before, conflict.field ?? undefined)}
                      </span>
                      <ArrowRight
                        aria-label={m.assistant_proposal_becomes()}
                        className="size-3 shrink-0 self-center"
                      />
                      <span className="truncate text-foreground">
                        {formatValue(conflict.after, conflict.field ?? undefined)}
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
