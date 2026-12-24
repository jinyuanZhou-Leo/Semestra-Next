import type {
  Assignment,
  LocalModels,
  ModelList,
  Provider,
  PurposeStatus,
} from '@semestra/api-client'
import {
  aiAssignmentGetOptions,
  aiAssignmentUpdateMutation,
  aiLocalModelDownloadMutation,
  filesUsageGetOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, Download, Monitor } from 'lucide-react'
import { useState } from 'react'
import { SettingRow } from '@/app/settings'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { JobProgress } from '@/components/JobProgress'
import type { AiPurpose } from '@/hooks/use-ai-status'
import { useJob } from '@/hooks/use-job'
import { useDialogTarget } from '@/lib/dialog-target'
import { formatBytes } from '@/lib/format'
import { errorMessage, toastError } from '@/lib/errors'
import { m } from '@/paraglide/messages'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
} from '@/ui/combobox'
import { ItemDescription } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import { Spinner } from '@/ui/spinner'
import {
  LOCAL_MODELS,
  PROVIDER_ERROR,
  PURPOSE_HINTS,
  PURPOSE_TITLES,
  canServe,
  fitsPurpose,
} from '../labels'
import { providerLogo } from '../presets'
import { invalidateAi } from '../queries'
import { ProviderMark } from './ProviderForm'

/** The models each enabled provider offers, by provider id. */
export type ModelLists = ReadonlyMap<string, { data?: ModelList; isError: boolean }>

/** One choice in a task's model box: "Auto", a model of one provider, or one this computer runs. */
type ModelOption = {
  key: string
  /** Null for "Auto" and for local models. */
  providerId: string | null
  /** A model Semestra runs itself (OCR, embedding). */
  local?: boolean
  model: string
  label: string
  /** The model's id under its name, when the two differ. */
  detail: string | null
  /** Lower-case text the search matches: name, id and provider. */
  search: string
  /** The name typed into the search box, for endpoints that list no models. */
  typed?: boolean
  /** At the end of the line: a local model's download size, or that it is here. */
  note?: string
}

type ModelGroup = {
  id: string
  label: string
  logo: string | null
  items: ModelOption[]
}

const AUTO_KEY = 'auto'
const LOCAL_KEY = 'local'

/** A local model by what it is good for ("Local · Standard"). */
function localName(model: string): string {
  return m.ai_models_local_name({ name: LOCAL_MODELS[model]?.name() ?? model })
}

function localOption(model: string, local: LocalModels): ModelOption {
  const info = LOCAL_MODELS[model]
  const label = info?.name() ?? model
  return {
    key: `${LOCAL_KEY}/${model}`,
    providerId: null,
    local: true,
    model,
    label,
    detail: info?.hint() ?? null,
    note: local.downloaded.includes(model)
      ? m.ai_models_local_downloaded()
      : info && formatBytes(info.bytes),
    search: `${label} ${info?.product ?? model}`.toLowerCase(),
  }
}

function modelOption(provider: Provider, model: string, name?: string | null): ModelOption {
  return {
    key: `${provider.id}/${model}`,
    providerId: provider.id,
    model,
    label: name || model,
    detail: name && name !== model ? model : null,
    search: `${name ?? ''} ${model} ${provider.display_name}`.toLowerCase(),
  }
}

/** A model's name as its provider lists it, or its id when the list does not have it. */
function modelName(lists: ModelLists, providerId: string | null, model: string | null): string {
  if (!providerId || !model) return model ?? ''
  const listed = lists.get(providerId)?.data?.items.find((item) => item.id === model)
  return listed?.display_name || model
}

/**
 * A local model that is not here yet: a button to fetch it (it also downloads the
 * first time it is needed), its download's progress, or why the download failed.
 */
function LocalModelDownload({
  purpose,
  model,
  downloaded,
  downloading,
  jobId,
}: {
  purpose: 'ocr' | 'embedding'
  model: string
  downloaded: boolean
  /** Downloading for someone else, e.g. inside a file's processing. */
  downloading: boolean
  jobId: string | null
}) {
  const queryClient = useQueryClient()
  const { job, status } = useJob(jobId)
  const start = useMutation({
    ...aiLocalModelDownloadMutation(),
    onSuccess: () => invalidateAi(queryClient),
    onError: toastError,
  })
  const failed = status === 'failed' || status === 'cancelled'
  const button = (
    <Button
      variant="outline"
      size="xs"
      disabled={start.isPending}
      onClick={() => start.mutate({ body: { purpose, model } })}
    >
      {failed ? null : <Download data-icon="inline-start" />}
      {failed ? m.ai_models_local_retry() : m.ai_models_local_download()}
    </Button>
  )
  if (jobId && failed) {
    return (
      <ItemDescription className="flex flex-wrap items-center gap-2 text-destructive">
        {status === 'cancelled'
          ? m.job_cancelled()
          : errorMessage({
              error: {
                code: job?.error_code ?? 'common.internal',
                params: job?.error_params ?? {},
              },
            })}
        {button}
      </ItemDescription>
    )
  }
  if (jobId && status !== 'succeeded') return <JobProgress jobId={jobId} variant="compact" />
  if (downloaded) return null
  if (downloading) {
    return (
      <ItemDescription className="flex items-center gap-1.5">
        <Spinner className="size-3.5" />
        {m.ai_models_local_downloading()}
      </ItemDescription>
    )
  }
  return (
    <ItemDescription className="flex flex-wrap items-center gap-2">
      {m.ai_models_local_missing()}
      {button}
    </ItemDescription>
  )
}

/** The problem with the provider a task is using right now, if it has one. */
function ProviderProblem({ provider }: { provider: Provider | undefined }) {
  const code = provider?.last_error_code
  if (!provider || !code) return null
  return (
    <ItemDescription className="flex items-center gap-1.5 text-destructive">
      <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      {PROVIDER_ERROR[code]
        ? m.ai_models_provider_problem({
            name: provider.display_name,
            problem: PROVIDER_ERROR[code].problem(),
          })
        : m.ai_models_provider_unavailable({ name: provider.display_name })}
    </ItemDescription>
  )
}

/** One task and the model that serves it (M06 §7). */
export function PurposeRow({
  assignment,
  providers,
  lists,
  status,
  local,
  sameAsReading = false,
}: {
  assignment: Assignment
  providers: readonly Provider[]
  lists: ModelLists
  status: PurposeStatus | undefined
  /** The models Semestra runs itself for this purpose, if it has any. */
  local: LocalModels | null
  /** Auto here means the model that reads files. */
  sameAsReading?: boolean
}) {
  const queryClient = useQueryClient()
  const purpose = assignment.purpose as AiPurpose
  const title = PURPOSE_TITLES[purpose]()
  const [query, setQuery] = useState('')
  // A new embedding model waiting for confirmation, with how many files it would re-embed.
  const confirm = useDialogTarget<{ option: ModelOption; files: number }>()
  const update = useMutation({
    ...aiAssignmentUpdateMutation(),
    // The row shows the chosen model with the answer (M00 §4.7); the status refetches.
    onSuccess: (assignments) => {
      confirm.close()
      queryClient.setQueryData(aiAssignmentGetOptions().queryKey, assignments)
      invalidateAi(queryClient)
    },
    onError: toastError,
  })
  const providerOf = (id: string | null | undefined) => providers.find((p) => p.id === id)

  // "Auto" follows the recommendation, which may change as providers come and go.
  const recommended = assignment.recommended
  // Local OCR comes first; local embedding only when no provider or instance model embeds.
  const autoLocal =
    local && (purpose !== 'embedding' || (!recommended && status?.source !== 'instance'))
  const autoWhere = autoLocal
    ? localName(local.default)
    : recommended
      ? `${providerOf(recommended.provider_id)?.display_name ?? ''} · ${modelName(lists, recommended.provider_id, recommended.model)}`
      : null
  const auto: ModelOption = {
    key: AUTO_KEY,
    providerId: null,
    model: '',
    label: sameAsReading ? m.ai_models_same_as_reading() : m.ai_models_auto_option(),
    detail: autoWhere
      ? m.ai_models_auto_now({ where: autoWhere })
      : status?.source === 'instance'
        ? m.ai_models_using_instance({ model: status.model ?? '' })
        : m.ai_models_auto_none(),
    search: m.ai_models_auto_option().toLowerCase(),
  }

  const typed = query.trim()
  const groups: ModelGroup[] = providers
    .filter((p) => canServe(p, purpose))
    .map((provider) => {
      const list = lists.get(provider.id)
      const items = (list?.data?.items ?? [])
        .filter((item) => fitsPurpose(item, purpose))
        .map((item) => modelOption(provider, item.id, item.display_name))
      // Keep a saved model the provider no longer lists, so the box can still show it.
      if (
        assignment.provider_id === provider.id &&
        assignment.model &&
        !items.some((item) => item.model === assignment.model)
      ) {
        items.unshift(modelOption(provider, assignment.model))
      }
      // Endpoints that list no models take the name typed into the search box.
      const manual = list?.isError || list?.data?.manual_entry || list?.data?.items.length === 0
      if (manual && typed && !items.some((item) => item.model === typed)) {
        items.push({
          ...modelOption(provider, typed),
          label: m.ai_models_use_typed({ model: typed }),
          typed: true,
        })
      }
      return {
        id: provider.id,
        label: provider.display_name,
        logo: providerLogo(provider),
        items,
      }
    })
    .filter((group) => group.items.length > 0)
  if (local) {
    groups.unshift({
      id: LOCAL_KEY,
      label: m.ai_models_local(),
      logo: null,
      items: local.models.map((model) => localOption(model, local)),
    })
  }
  const all = [{ id: AUTO_KEY, label: '', logo: null, items: [auto] }, ...groups]
  const anyManual =
    groups.some((group) => group.items.some((item) => item.typed)) ||
    providers.some((p) => canServe(p, purpose) && lists.get(p.id)?.data?.manual_entry)

  const selectedKey = assignment.provider_id
    ? `${assignment.provider_id}/${assignment.model}`
    : assignment.model
      ? `${LOCAL_KEY}/${assignment.model}`
      : null
  const selected =
    (selectedKey &&
      groups.flatMap((group) => group.items).find((item) => item.key === selectedKey)) ||
    auto
  const chosen = selected.key !== AUTO_KEY

  // What the box shows: the chosen model, or the one "Auto" resolves to now.
  const shownProvider = providerOf(selected.providerId ?? status?.provider_id)
  const shownLogo = shownProvider
    ? providerLogo(shownProvider)
    : status?.provider_kind
      ? providerLogo({ kind: status.provider_kind, base_url: null })
      : null
  const shownLocal = selected.local === true || (!chosen && status?.source === 'local')
  const follows = !chosen && sameAsReading
  const shownLabel = follows
    ? auto.label
    : shownLocal
      ? localName(chosen ? selected.model : (status?.model ?? ''))
      : chosen
        ? selected.label
        : status?.available
          ? modelName(lists, status.provider_id, status.model)
          : null

  const save = (next: ModelOption) =>
    update.mutate({
      body: next.providerId
        ? { purpose, provider_id: next.providerId, model: next.model }
        : next.local
          ? { purpose, provider_id: null, model: next.model }
          : { purpose, provider_id: null },
    })

  // The model an option leads to, to tell whether picking it changes the vector space.
  const current = status?.available
    ? status.source === 'instance'
      ? 'instance'
      : `${status.provider_id ?? LOCAL_KEY}/${status.model}`
    : null
  const leadsTo = (option: ModelOption) =>
    option.key !== AUTO_KEY
      ? option.key
      : autoLocal
        ? `${LOCAL_KEY}/${local.default}`
        : recommended
          ? `${recommended.provider_id}/${recommended.model}`
          : status?.source === 'instance'
            ? 'instance'
            : null

  const pick = async (next: ModelOption | null) => {
    setQuery('')
    if (!next || next.key === selected.key) return
    // Search vectors belong to one model: switching rebuilds every file's, so ask first.
    if (purpose === 'embedding' && current !== null && leadsTo(next) !== current) {
      let files: number
      try {
        files = (await queryClient.fetchQuery({ ...filesUsageGetOptions(), staleTime: 0 }))
          .vector_files
      } catch (error) {
        toastError(error)
        return
      }
      if (files > 0) {
        confirm.show({ option: next, files })
        return
      }
    }
    save(next)
  }

  return (
    <SettingRow
      searchId={purpose}
      label={title}
      description={PURPOSE_HINTS[purpose]()}
      note={
        // Nothing until the status arrives, so no row flashes "Unavailable" on first load.
        status === undefined ? null : !status.available ? (
          <ItemDescription>{m.ai_models_unavailable()}</ItemDescription>
        ) : status.source === 'local' && status.model && local ? (
          <LocalModelDownload
            purpose={local.purpose}
            model={status.model}
            downloaded={local.downloaded.includes(status.model)}
            downloading={local.downloading.includes(status.model)}
            jobId={local.download_job ?? null}
          />
        ) : (
          <ProviderProblem provider={providerOf(status.provider_id)} />
        )
      }
    >
      <Combobox
        items={all}
        value={selected}
        onValueChange={pick}
        inputValue={query}
        onInputValueChange={setQuery}
        itemToStringLabel={(item: ModelOption) => item.label}
        isItemEqualToValue={(a: ModelOption, b: ModelOption) => a.key === b.key}
        filter={(item: ModelOption, text: string) =>
          item.typed === true || item.search.includes(text.trim().toLowerCase())
        }
        disabled={update.isPending}
      >
        <ComboboxTrigger
          aria-label={m.ai_models_aria({ purpose: title })}
          render={
            <Button variant="outline" className="w-full justify-between font-normal sm:w-72" />
          }
        >
          <span className="flex min-w-0 items-center gap-2">
            {shownLocal ? (
              <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            ) : shownLabel && !follows ? (
              <ProviderMark logo={shownLogo} />
            ) : null}
            {shownLabel === null && status === undefined ? (
              <Skeleton className="h-4 w-32" />
            ) : (
              <span className={shownLabel ? 'truncate' : 'truncate text-muted-foreground'}>
                {shownLabel ?? m.ai_models_none()}
              </span>
            )}
            {chosen || follows ? null : (
              <Badge variant="secondary" className="shrink-0">
                {m.ai_models_auto()}
              </Badge>
            )}
          </span>
        </ComboboxTrigger>
        <ComboboxContent className="w-80">
          <ComboboxInput
            showTrigger={false}
            placeholder={anyManual ? m.ai_models_search_or_type() : m.ai_models_search()}
          />
          <ComboboxEmpty>{m.ai_models_empty()}</ComboboxEmpty>
          <ComboboxList>
            {(group: (typeof all)[number]) => (
              <ComboboxGroup key={group.id} items={group.items}>
                {group.id === AUTO_KEY ? null : (
                  <>
                    <ComboboxSeparator />
                    <ComboboxLabel className="flex items-center gap-2">
                      {group.id === LOCAL_KEY ? (
                        <Monitor aria-hidden className="size-3.5" />
                      ) : (
                        <ProviderMark logo={group.logo} className="size-3.5" />
                      )}
                      {group.label}
                    </ComboboxLabel>
                  </>
                )}
                <ComboboxCollection>
                  {(item: ModelOption) => (
                    <ComboboxItem key={item.key} value={item}>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-baseline justify-between gap-3">
                          <span className="truncate">{item.label}</span>
                          {item.note ? (
                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                              {item.note}
                            </span>
                          ) : null}
                        </span>
                        {item.detail ? (
                          <span
                            className={
                              item.providerId && !item.local
                                ? 'truncate font-mono text-xs text-muted-foreground'
                                : 'truncate text-xs text-muted-foreground'
                            }
                          >
                            {item.detail}
                          </span>
                        ) : null}
                      </span>
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <ConfirmDialog
        {...confirm.props}
        title={m.ai_models_reembed_title()}
        description={m.ai_models_reembed_description({ count: confirm.target?.files ?? 0 })}
        confirmLabel={m.ai_models_reembed_confirm()}
        pending={update.isPending}
        onConfirm={() => confirm.target && save(confirm.target.option)}
      />
    </SettingRow>
  )
}
