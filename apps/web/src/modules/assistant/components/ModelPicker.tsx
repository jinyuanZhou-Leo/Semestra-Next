import type { AgentModelChoice, ModelOption, Provider } from '@semestra/api-client'
import {
  aiProviderListModelsOptions,
  aiProviderListOptions,
} from '@semestra/api-client/react-query'
import { useQueries, useQuery } from '@tanstack/react-query'
import { TriangleAlert, Waypoints } from 'lucide-react'
import { useState } from 'react'
import { BrandLogo } from '@/components/BrandLogo'
import { useAiStatus } from '@/hooks/use-ai-status'
import { cn } from '@/lib/utils'
import { canServe, fitsPurpose } from '@/modules/ai/labels'
import { providerLogo } from '@/modules/ai/presets'
import { m } from '@/paraglide/messages'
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
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'

type Option = {
  key: string
  /** Null for the default: what the AI settings choose for Sem. */
  choice: AgentModelChoice | null
  label: string
  /** Lower-case text the search matches: name, id and provider. */
  search: string
  /** A row that only says the list is loading or could not be read. */
  note?: 'loading' | 'failed'
}

type Group = { id: string; label: string; logo: string | null; items: Option[] }

const DEFAULT_KEY = 'default'

const fitsChat = (item: ModelOption) => fitsPurpose(item, 'chat')

function Mark({ logo, className }: { logo: string | null; className?: string }) {
  return logo ? (
    <BrandLogo src={logo} className={cn('size-3.5', className)} />
  ) : (
    <Waypoints aria-hidden className={cn('size-3.5 shrink-0 text-muted-foreground', className)} />
  )
}

/**
 * The model a conversation answers with (M12 §6.1), at the bottom left of the input: by default
 * what the AI settings choose for Sem; any model of the user's providers that can chat can be
 * picked for this conversation alone. Nothing shows when there is nothing to choose from.
 */
export function ModelPicker({
  value,
  disabled,
  onChange,
}: {
  value: AgentModelChoice | null
  disabled?: boolean
  onChange: (next: AgentModelChoice | null) => void
}) {
  const [query, setQuery] = useState('')
  // The model lists are asked of each provider only once the picker is about to open.
  const [wanted, setWanted] = useState(false)
  const status = useAiStatus('chat').status
  const providers = (
    useQuery({ ...aiProviderListOptions(), staleTime: 60_000 }).data?.items ?? []
  ).filter((p) => canServe(p, 'chat'))
  const lists = useQueries({
    queries: providers.map((p) => ({
      ...aiProviderListModelsOptions({ path: { id: p.id } }),
      staleTime: 5 * 60_000,
      enabled: wanted,
    })),
  })
  if (providers.length === 0) return null

  const nameOf = (providerId: string | null | undefined, model: string | null | undefined) => {
    if (!model) return ''
    const index = providers.findIndex((p) => p.id === providerId)
    const listed = lists[index]?.data?.items.find((item) => item.id === model)
    return listed?.display_name || model
  }

  const groups: Group[] = providers.map((provider: Provider, index) => {
    const list = lists[index]
    // Only models that answer: embedding, speech and image models are left out.
    const items: Option[] = (list?.data?.items ?? []).filter(fitsChat).map((item) => ({
      key: `${provider.id}/${item.id}`,
      choice: { provider_id: provider.id, model: item.id },
      label: item.display_name || item.id,
      search: `${item.display_name ?? ''} ${item.id} ${provider.display_name}`.toLowerCase(),
    }))
    // The picked model shows as picked before the list arrives, or when the list no longer has it.
    if (
      value?.provider_id === provider.id &&
      !items.some((item) => item.choice?.model === value.model)
    ) {
      items.unshift({
        key: `${provider.id}/${value.model}`,
        choice: value,
        label: value.model,
        search: `${value.model} ${provider.display_name}`.toLowerCase(),
      })
    }
    // While the list loads, or when the provider could not give it, a row says so.
    const note = list?.isPending && wanted ? 'loading' : list?.isError ? 'failed' : null
    if (note) {
      items.push({
        key: `${provider.id}/${note}`,
        choice: null,
        label: note === 'loading' ? m.common_loading() : m.assistant_model_list_failed(),
        search: provider.display_name.toLowerCase(),
        note,
      })
    }
    return { id: provider.id, label: provider.display_name, logo: providerLogo(provider), items }
  })

  const defaultName = status?.available ? nameOf(status.provider_id, status.model) : ''
  const fallback: Option = {
    key: DEFAULT_KEY,
    choice: null,
    label: m.assistant_model_default(),
    search: m.assistant_model_default().toLowerCase(),
  }
  const all: Group[] = [{ id: DEFAULT_KEY, label: '', logo: null, items: [fallback] }, ...groups]
  // A picked model whose provider was removed or turned off answers with the default: said on
  // the button, so the conversation does not change models unseen.
  const gone = value !== null && !providers.some((p) => p.id === value.provider_id)
  const selected =
    (value &&
      groups
        .flatMap((g) => g.items)
        .find(
          (item) =>
            item.choice?.model === value.model && item.choice.provider_id === value.provider_id,
        )) ||
    fallback
  const shown = selected.choice ? selected.label : defaultName
  const shownProvider = providers.find(
    (p) => p.id === (selected.choice?.provider_id ?? status?.provider_id),
  )
  const goneNote = gone
    ? m.assistant_model_gone({ model: value?.model ?? '', current: defaultName })
    : ''

  return (
    <Combobox
      items={all}
      value={selected}
      onValueChange={(next: Option | null) => {
        setQuery('')
        if (next && next.key !== selected.key) onChange(next.choice)
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={(item: Option) => item.label}
      isItemEqualToValue={(a: Option, b: Option) => a.key === b.key}
      filter={(item: Option, text: string) => item.search.includes(text.trim().toLowerCase())}
      disabled={disabled}
      onOpenChange={(open) => {
        if (open) setWanted(true)
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              aria-label={[m.assistant_model_label({ model: shown }), goneNote]
                .filter(Boolean)
                .join(' ')}
              onPointerEnter={() => setWanted(true)}
              onFocus={() => setWanted(true)}
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 max-w-56 min-w-0 rounded-full px-2.5 font-normal text-muted-foreground"
                />
              }
            />
          }
        >
          {gone ? (
            <TriangleAlert aria-hidden className="size-3.5 text-warning" />
          ) : shownProvider ? (
            <Mark logo={providerLogo(shownProvider)} />
          ) : null}
          <span className="truncate">{shown}</span>
        </TooltipTrigger>
        {gone ? <TooltipContent>{goneNote}</TooltipContent> : null}
      </Tooltip>
      <ComboboxContent side="top" align="start" className="w-72">
        <ComboboxInput showTrigger={false} placeholder={m.ai_models_search()} />
        <ComboboxEmpty>{m.ai_models_empty()}</ComboboxEmpty>
        <ComboboxList>
          {(group: Group) => (
            <ComboboxGroup key={group.id} items={group.items}>
              {group.id === DEFAULT_KEY ? null : (
                <>
                  <ComboboxSeparator />
                  <ComboboxLabel className="flex items-center gap-2">
                    <Mark logo={group.logo} />
                    {group.label}
                  </ComboboxLabel>
                </>
              )}
              <ComboboxCollection>
                {(item: Option) => (
                  <ComboboxItem
                    key={item.key}
                    value={item}
                    disabled={item.note !== undefined}
                    className={cn(item.note && 'text-muted-foreground')}
                  >
                    {item.note === 'loading' ? <Spinner /> : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.label}</span>
                      {item.choice === null && defaultName ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {m.assistant_model_default_detail({ model: defaultName })}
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
  )
}
