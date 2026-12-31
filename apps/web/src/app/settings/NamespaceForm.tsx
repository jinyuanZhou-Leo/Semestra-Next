import {
  settingsValueGetQueryKey,
  settingsValueResetAllMutation,
  settingsValueUpdateMutation,
} from '@semestra/api-client/react-query'
import type { ResolvedSettings } from '@semestra/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { toApiError } from '@/app/api'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { COLLAPSE } from '@/lib/collapse'
import { toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Collapsible, CollapsibleContent } from '@/ui/collapsible'
import { ItemDescription, ItemSeparator } from '@/ui/item'
import { Switch } from '@/ui/switch'
import type { FieldOverrides, Scope, SettingsLevel } from '../extensions'
import { useAutosave } from './autosave'
import { type ScopeParams, namespaceQueries, scopeParamsFor } from './namespace-queries'
import { FieldControlView, TimeRangeControl } from './fields'
import { SettingRow, SettingsGroup, namespaceSearchId } from './rows'
import { type FieldDescriptor, type JsonSchema, describeFields } from './schema'
import { type TextParams, fieldDescription, rowLabel } from './texts'

const LEVEL_ORDER: readonly SettingsLevel[] = ['account', 'program', 'term', 'course']

const LEVEL_NAMES: Record<SettingsLevel, () => string> = {
  account: m.settings_level_account,
  program: m.settings_level_program,
  term: m.settings_level_term,
  course: m.settings_level_course,
}

type Props = {
  namespace: string
  level: SettingsLevel
  scope?: Scope
  fields?: FieldOverrides
  /** Replaces the group's rounded border, for a form shown inside another list. */
  className?: string
  /** Values its descriptions and option hints take, such as `{ provider: 'Canvas' }`. */
  params?: TextParams
}

/**
 * A settings form generated from the JSON Schema of a backend namespace (M11 §5.1): one control
 * per field, saved automatically. On a level below another that can set the namespace, one switch
 * on top uses the settings of the level above, shown read-only (M11 §5.2).
 */
export function NamespaceForm({
  namespace,
  level,
  scope,
  fields,
  className,
  params: texts,
}: Props) {
  const params = scopeParamsFor(level, scope)
  const queries = namespaceQueries(namespace, params ?? { scope_type: 'account' })
  const schemas = useQuery(queries.schemas)
  const values = useQuery({ ...queries.values, enabled: params !== null })
  if (params === null) return null

  return (
    <AsyncBoundary query={schemas}>
      {(list) => {
        const definition = list.items.find((item) => item.namespace === namespace)
        if (!definition) return null
        return (
          <AsyncBoundary query={values}>
            {(data) => (
              <Form
                namespace={namespace}
                level={level}
                above={LEVEL_ORDER.slice(0, LEVEL_ORDER.indexOf(level)).filter((l) =>
                  (definition.levels as string[]).includes(l),
                )}
                params={params}
                data={data}
                fields={describeFields(definition.json_schema as JsonSchema, fields)}
                when={fields?.when ?? {}}
                className={className}
                texts={texts}
              />
            )}
          </AsyncBoundary>
        )
      }}
    </AsyncBoundary>
  )
}

function Form({
  namespace,
  level,
  above,
  params,
  data,
  fields,
  when,
  className,
  texts,
}: {
  namespace: string
  level: SettingsLevel
  when: Readonly<Record<string, string>>
  /** The levels above this one where the namespace can be set, highest first. */
  above: SettingsLevel[]
  params: ScopeParams
  data: ResolvedSettings
  fields: FieldDescriptor[]
  className?: string
  texts?: TextParams
}) {
  const queryClient = useQueryClient()
  const idBase = useId()
  const [draft, setDraft] = useState<Record<string, unknown>>({})
  // While the form switches between following and its own values, what it switches to.
  const [switching, setSwitching] = useState<boolean>()
  const valuesKey = settingsValueGetQueryKey({ path: { namespace }, query: params })
  const update = useMutation(settingsValueUpdateMutation())
  const reset = useMutation(settingsValueResetAllMutation())

  const forget = (patch: Record<string, unknown>) =>
    setDraft((current) => {
      const next = { ...current }
      for (const [key, value] of Object.entries(patch)) {
        if (Object.is(next[key], value)) delete next[key]
      }
      return next
    })

  const { queue, flush, discard } = useAutosave<Record<string, unknown>>({
    save: async (patch) => {
      try {
        const result = await update.mutateAsync({
          path: { namespace },
          body: { ...params, values: patch },
        })
        queryClient.setQueryData(valuesKey, result)
        forget(patch)
      } catch (err) {
        if (toApiError(err).code !== 'settings.invalid_value') throw err
        // The server will not take this value, and sending it again would not help.
        forget(patch)
        toastError(err)
      }
    },
  })

  // Every field the form shows, with the ends of ranges.
  const keys = fields.flatMap((field) => (field.end ? [field.key, field.end.key] : [field.key]))
  const from = above.at(-1)
  // Following is one choice for the whole form (M11 §5.2): none of its fields has a value here.
  const own = keys.filter((key) => data.sources[key] === level)
  const following = from !== undefined && (switching ?? own.length === 0)
  const valueOf = (key: string) =>
    following ? (data.inherited[key]?.value ?? data.values[key]) : (draft[key] ?? data.values[key])

  const change = (key: string, value: unknown) => {
    // The fields still without a value here (set by Sem one at a time), which their rows say, get
    // theirs along with it: the form is then all this level's own.
    const rest =
      from === undefined
        ? {}
        : Object.fromEntries(
            keys
              .filter((k) => k !== key && !own.includes(k) && !(k in draft))
              .map((k) => [k, data.values[k]]),
          )
    setDraft((current) => ({ ...current, [key]: value }))
    queue({ ...rest, [key]: value })
  }

  /** Follows the level above, or takes its values as this level's own to change from there. */
  const setFollowing = async (follow: boolean) => {
    setSwitching(follow)
    let restore = () => {}
    try {
      if (follow) {
        // An unsent value must not be sent after the reset and undo it.
        restore = discard(keys)
        if (await flush()) {
          const result = await reset.mutateAsync({ path: { namespace }, query: params })
          queryClient.setQueryData(valuesKey, result)
          setDraft({})
        } else {
          restore()
        }
      } else {
        const result = await update.mutateAsync({
          path: { namespace },
          body: {
            ...params,
            values: Object.fromEntries(keys.map((key) => [key, data.values[key]])),
          },
        })
        queryClient.setQueryData(valuesKey, result)
      }
    } catch (err) {
      // The form keeps its own values, so what was dropped for the reset is still to be saved.
      restore()
      toastError(err)
    }
    setSwitching(undefined)
  }

  if (fields.length === 0) {
    return <p className="text-sm text-muted-foreground">{m.settings_no_options()}</p>
  }

  const busy = following || switching !== undefined
  const row = (field: FieldDescriptor) => {
    const id = `${idBase}-${field.key}`
    const labelId = `${id}-label`
    const value = valueOf(field.key)
    // Off, a field without a value here still changes with the level above: its row says so.
    const follows =
      from !== undefined &&
      !busy &&
      (!own.includes(field.key) || (field.end !== undefined && !own.includes(field.end.key)))
    return {
      value,
      element: (
        <SettingRow
          key={field.key}
          data-field={field.key}
          searchId={namespaceSearchId(namespace, field.key)}
          label={rowLabel(namespace, field)}
          labelId={labelId}
          htmlFor={field.end ? undefined : id}
          description={fieldDescription(namespace, field.key, texts)}
          note={
            follows ? (
              <ItemDescription>
                {m.settings_still_follows({ level: LEVEL_NAMES[from]() })}
              </ItemDescription>
            ) : undefined
          }
        >
          {field.end ? (
            <TimeRangeControl
              namespace={namespace}
              field={field}
              end={field.end}
              labelId={labelId}
              value={value}
              endValue={valueOf(field.end.key)}
              onChange={change}
              disabled={busy}
            />
          ) : (
            <FieldControlView
              namespace={namespace}
              field={field}
              id={id}
              labelId={labelId}
              value={value}
              onChange={(next) => change(field.key, next)}
              disabled={busy}
              params={texts}
            />
          )}
        </SettingRow>
      ),
    }
  }

  // A field that depends on a switch of this form opens under that switch's row.
  const shown = new Set(fields.map((field) => field.key))
  const dependent = (field: FieldDescriptor) => shown.has(when[field.key] ?? '')
  return (
    <SettingsGroup className={className}>
      {from === undefined ? null : (
        <SettingRow
          searchId={null}
          label={m.settings_follow({ level: LEVEL_NAMES[from]() })}
          htmlFor={`${idBase}-follow`}
        >
          <Switch
            id={`${idBase}-follow`}
            checked={following}
            disabled={switching !== undefined}
            onCheckedChange={(next) => void setFollowing(next)}
          />
        </SettingRow>
      )}
      {fields
        .filter((field) => !dependent(field))
        .map((field) => {
          const main = row(field)
          const under = fields.filter((other) => when[other.key] === field.key)
          if (under.length === 0) return main.element
          return (
            <Collapsible key={field.key} open={Boolean(main.value)}>
              {main.element}
              <CollapsibleContent className={COLLAPSE}>
                {under.map((other) => (
                  <div key={other.key}>
                    <ItemSeparator className="my-0" />
                    {row(other).element}
                  </div>
                ))}
              </CollapsibleContent>
            </Collapsible>
          )
        })}
    </SettingsGroup>
  )
}
