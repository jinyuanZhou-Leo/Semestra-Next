import type { Provider } from '@semestra/api-client'
import {
  aiProviderDeleteMutation,
  aiProviderListOptions,
  aiProviderTestMutation,
  aiProviderUpdateMutation,
} from '@semestra/api-client/react-query'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronRight,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  Power,
  PowerOff,
  Trash2,
} from 'lucide-react'
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { RowMenu, SectionAction, SettingsTable, settingsTableFeatures } from '@/app/settings'
import { useSettingsDialog } from '@/app/settings/use-settings-dialog'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { TimeAgo } from '@/components/TimeAgo'
import { COLLAPSE } from '@/lib/collapse'
import { type DialogTargetProps, useDialogTarget } from '@/lib/dialog-target'
import { errorMessage, toastError } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/ui/select'
import { Button } from '@/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ui/dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/ui/collapsible'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { KIND_INFO, PROVIDER_ERROR, type Capability } from '../labels'
import { hostOf, providerLogo } from '../presets'
import { invalidateAi } from '../queries'
import { operation, putInLists, removeFromLists } from '@/app/cache-lists'
import { AddProviderFlow, CapabilityChecks, type FlowHeader, LogoTile } from './ProviderForm'

/** How the provider is doing, in words (only what can be pressed looks like a button). */
function StatusText({ provider }: { provider: Provider }) {
  if (!provider.enabled) {
    return <span className="text-muted-foreground">{m.ai_provider_status_off()}</span>
  }
  const code = provider.last_error_code
  if (code) {
    // The text names the problem; the full sentence, with what to do about it, is its tooltip.
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- its tooltip has more
            <span tabIndex={0} className="text-destructive" />
          }
        >
          {PROVIDER_ERROR[code]?.label() ?? m.ai_provider_status_error()}
        </TooltipTrigger>
        <TooltipContent className="max-w-64">
          {errorMessage({ error: { code, params: {} } })}
        </TooltipContent>
      </Tooltip>
    )
  }
  return <span>{m.ai_provider_status_ok()}</span>
}

function AddDialogHeader({ title, description, logo }: FlowHeader) {
  return (
    <DialogHeader>
      <div className="flex items-center gap-3">
        {logo !== undefined ? <LogoTile logo={logo} /> : null}
        <DialogTitle>{title}</DialogTitle>
      </div>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  )
}

function EditProviderDialog({
  provider,
  ...props
}: { provider: Provider | null } & DialogTargetProps) {
  return (
    <Dialog {...props}>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-3">
            {provider ? <LogoTile logo={providerLogo(provider)} /> : null}
            <DialogTitle>{m.ai_provider_edit_title()}</DialogTitle>
          </div>
          <DialogDescription>{m.ai_provider_key_note()}</DialogDescription>
        </DialogHeader>
        {provider ? (
          <EditProviderForm
            key={provider.id}
            provider={provider}
            onDone={() => props.onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** The cache lengths Anthropic offers, as the select lists them. */
const cacheItems = () => [
  { value: '5m', label: m.ai_provider_prompt_cache_5m() },
  { value: '1h', label: m.ai_provider_prompt_cache_1h() },
]

function EditProviderForm({ provider, onDone }: { provider: Provider; onDone: () => void }) {
  const queryClient = useQueryClient()
  const id = useId()
  const info = KIND_INFO[provider.kind]
  const [name, setName] = useState(provider.display_name)
  const [baseUrl, setBaseUrl] = useState(provider.base_url ?? '')
  const [apiKey, setApiKey] = useState('')
  const [capabilities, setCapabilities] = useState<Capability[]>(provider.capabilities)
  const [concurrency, setConcurrency] = useState(provider.max_concurrency?.toString() ?? '')
  const concurrencyValue = concurrency.trim() === '' ? null : Number(concurrency)
  const concurrencyValid =
    concurrencyValue === null ||
    (Number.isInteger(concurrencyValue) && concurrencyValue >= 1 && concurrencyValue <= 32)
  const [promptCache, setPromptCache] = useState(provider.prompt_cache)
  // Open from the start when one of its fields is not on the default.
  const [advancedOpen, setAdvancedOpen] = useState(
    provider.max_concurrency !== null || provider.prompt_cache !== '5m',
  )
  const concurrencyInput = useRef<HTMLInputElement>(null)
  const update = useMutation(aiProviderUpdateMutation())

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const body: Record<string, unknown> = {}
    if (name.trim() && name.trim() !== provider.display_name) body.display_name = name.trim()
    if (info.needsBaseUrl && baseUrl.trim() !== (provider.base_url ?? ''))
      body.base_url = baseUrl.trim()
    if (apiKey.trim()) body.api_key = apiKey.trim()
    if (provider.capabilities_editable) body.capabilities = capabilities
    if (!concurrencyValid) {
      // The field is not there to go to while Advanced is closed: open it first.
      flushSync(() => setAdvancedOpen(true))
      concurrencyInput.current?.focus()
      return
    }
    if (concurrencyValue !== provider.max_concurrency) body.max_concurrency = concurrencyValue
    if (promptCache !== provider.prompt_cache) body.prompt_cache = promptCache
    update.mutate(
      { path: { id: provider.id }, body },
      {
        onSuccess: (saved) => {
          // The row shows what was saved at once (M00 §4.7); which models serve refetches.
          putInLists(queryClient, operation('aiProviderList'), [saved])
          invalidateAi(queryClient)
          onDone()
        },
      },
    )
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={update.isPending}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>{m.ai_provider_name()}</FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {info.needsBaseUrl ? (
            <Field>
              <FieldLabel htmlFor={`${id}-base-url`}>{m.ai_provider_base_url()}</FieldLabel>
              <Input
                id={`${id}-base-url`}
                value={baseUrl}
                spellCheck={false}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${id}-key`}>{m.ai_provider_new_key()}</FieldLabel>
            <Input
              id={`${id}-key`}
              type="password"
              autoComplete="off"
              placeholder={provider.key_hint ?? undefined}
              aria-describedby={`${id}-key-hint`}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <FieldDescription id={`${id}-key-hint`}>
              {m.ai_provider_new_key_hint()}
            </FieldDescription>
          </Field>
          {provider.capabilities_editable ? (
            <CapabilityChecks value={capabilities} onChange={setCapabilities} />
          ) : null}
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="group/trigger -ml-2 max-w-full justify-start font-normal aria-expanded:bg-transparent"
                />
              }
            >
              <ChevronRight
                aria-hidden
                className="text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90"
              />
              <span className="font-medium">{m.ai_provider_advanced()}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className={COLLAPSE}>
              {/* The left rule ties the fields to the trigger; padding keeps focus rings visible. */}
              <FieldGroup className="mt-3 ml-1.5 w-auto border-l-2 py-1 pr-1 pl-4">
                {provider.kind === 'anthropic' ? (
                  <Field>
                    <FieldLabel htmlFor={`${id}-cache`}>{m.ai_provider_prompt_cache()}</FieldLabel>
                    <Select
                      value={promptCache}
                      items={cacheItems()}
                      onValueChange={(next) => {
                        if (next === '5m' || next === '1h') setPromptCache(next)
                      }}
                    >
                      <SelectTrigger
                        id={`${id}-cache`}
                        aria-describedby={`${id}-cache-hint`}
                        className="w-32"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {cacheItems().map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription id={`${id}-cache-hint`}>
                      {m.ai_provider_prompt_cache_hint()}
                    </FieldDescription>
                  </Field>
                ) : null}
                <Field data-invalid={concurrencyValid ? undefined : true}>
                  <FieldLabel htmlFor={`${id}-concurrency`}>
                    {m.ai_provider_max_concurrency()}
                  </FieldLabel>
                  <Input
                    ref={concurrencyInput}
                    id={`${id}-concurrency`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={32}
                    placeholder="4"
                    className="w-24"
                    aria-describedby={`${id}-concurrency-hint`}
                    aria-invalid={concurrencyValid ? undefined : true}
                    value={concurrency}
                    onChange={(e) => setConcurrency(e.target.value)}
                  />
                  <FieldDescription id={`${id}-concurrency-hint`}>
                    {m.ai_provider_max_concurrency_hint()}
                  </FieldDescription>
                  <FieldError>
                    {concurrencyValid ? null : m.ai_provider_max_concurrency_invalid()}
                  </FieldError>
                </Field>
              </FieldGroup>
            </CollapsibleContent>
          </Collapsible>
          <FieldError>{update.error ? errorMessage(update.error) : null}</FieldError>
          <DialogFooter>
            <DialogClose
              render={<Button type="button" variant="outline" disabled={update.isPending} />}
            >
              {m.common_cancel()}
            </DialogClose>
            <Button type="submit">
              {update.isPending ? m.ai_provider_checking() : m.common_save()}
            </Button>
          </DialogFooter>
        </FieldGroup>
      </fieldset>
    </form>
  )
}

type RowHandlers = {
  testingId: string | null
  togglingId: string | null
  onEdit: (provider: Provider) => void
  onTest: (provider: Provider) => void
  onToggle: (provider: Provider) => void
  onDelete: (provider: Provider) => void
}

const RowContext = createContext<RowHandlers | null>(null)

function useRowHandlers(): RowHandlers {
  const handlers = use(RowContext)
  if (!handlers) throw new Error('Provider cells render inside the providers table')
  return handlers
}

type CellProps = CellContext<typeof settingsTableFeatures, Provider>

function NameCell({ row }: CellProps) {
  const provider = row.original
  const info = KIND_INFO[provider.kind]
  // An endpoint is told apart by its protocol and host, a service's own API by its key.
  const details = info.needsBaseUrl
    ? [info.name(), provider.base_url ? hostOf(provider.base_url) : null]
    : [m.ai_provider_official(), provider.key_hint]
  return (
    // A switched-off provider is dimmed so the ones in use stand out.
    <div className={cn('flex min-w-0 items-center gap-3', !provider.enabled && 'opacity-60')}>
      <LogoTile logo={providerLogo(provider)} />
      <div className="min-w-0">
        <div className="truncate font-medium">{provider.display_name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {details.filter(Boolean).join(' · ')}
        </div>
      </div>
    </div>
  )
}

function StatusCell({ row }: CellProps) {
  const { testingId } = useRowHandlers()
  const provider = row.original
  // One line: the status (a spinner while testing), then how long ago it was last checked. The
  // time stays while testing and the column has a fixed width, so nothing shifts.
  return (
    <div className="flex h-5 items-center gap-2">
      {testingId === provider.id ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner aria-hidden className="size-3.5" />
          {m.ai_provider_checking()}
        </span>
      ) : (
        <StatusText provider={provider} />
      )}
      {provider.last_checked_at ? (
        <TimeAgo value={provider.last_checked_at} label={m.common_checked_ago} />
      ) : null}
    </div>
  )
}

function ActionsCell({ row }: CellProps) {
  const { testingId, togglingId, onEdit, onTest, onToggle, onDelete } = useRowHandlers()
  const provider = row.original
  return (
    <RowMenu label={m.ai_provider_actions({ name: provider.display_name })}>
      <DropdownMenuItem onClick={() => onEdit(provider)}>
        <Pencil aria-hidden />
        {m.common_edit()}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={testingId === provider.id} onClick={() => onTest(provider)}>
        <PlugZap aria-hidden />
        {m.ai_provider_test()}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={togglingId === provider.id} onClick={() => onToggle(provider)}>
        {provider.enabled ? <PowerOff aria-hidden /> : <Power aria-hidden />}
        {provider.enabled ? m.ai_provider_disable() : m.ai_provider_enable()}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onDelete(provider)}>
        <Trash2 aria-hidden />
        {m.common_delete()}
      </DropdownMenuItem>
    </RowMenu>
  )
}

const column = createColumnHelper<typeof settingsTableFeatures, Provider>()
const columns = column.columns([
  column.accessor((p) => p.display_name, {
    id: 'name',
    header: () => m.ai_provider_name(),
    cell: NameCell,
  }),
  column.display({ id: 'status', header: () => m.ai_provider_status(), cell: StatusCell }),
  column.display({
    id: 'actions',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: ActionsCell,
  }),
])

const COLUMN_CLASS: Record<string, string> = {
  status: 'w-56 whitespace-nowrap',
  actions: 'w-10',
}

/**
 * Account settings → AI → providers (M06 §7): the user's keys as a table of service and state;
 * edit, test, switch off and delete sit in each row's "⋯" menu.
 */
export function ProvidersSection() {
  const queryClient = useQueryClient()
  const providers = useQuery(aiProviderListOptions())
  const [adding, setAdding] = useState(false)
  // A new key on every open, so the flow starts again at the service picker.
  const [addKey, setAddKey] = useState(0)
  const startAdding = () => {
    setAddKey((k) => k + 1)
    setAdding(true)
  }
  const editing = useDialogTarget<Provider>()
  const deleting = useDialogTarget<Provider>()
  // "Check provider" from elsewhere (a failed import) names one in the settings URL: its edit
  // dialog opens, then the URL lets go of it (also when it no longer exists).
  const settings = useSettingsDialog()
  const wanted = settings.target?.item
  const wantedProvider = wanted ? providers.data?.items.find((p) => p.id === wanted) : undefined
  if (wantedProvider && editing.target?.id !== wantedProvider.id) editing.show(wantedProvider)
  const handled =
    Boolean(wanted) &&
    ((editing.open && editing.target?.id === wanted) || (providers.data && !wantedProvider))
  const clearItem = useEffectEvent(() => settings.clearItem())
  useEffect(() => {
    if (handled) clearItem()
  }, [handled])
  const remove = useMutation({
    ...aiProviderDeleteMutation(),
    onSuccess: (_data, { path }) => {
      deleting.close()
      removeFromLists(queryClient, operation('aiProviderList'), [path.id])
      invalidateAi(queryClient)
    },
    onError: (err) => {
      deleting.close()
      toastError(err)
    },
  })
  const test = useMutation({
    ...aiProviderTestMutation(),
    onSuccess: (check) => {
      invalidateAi(queryClient)
      if (check.ok) toast.success(m.ai_provider_test_ok())
      else toast.error(errorMessage({ error: { code: check.error_code, params: {} } }))
    },
    onError: toastError,
  })
  // The switch shows the answer as its request ends, so a second click toggles from there.
  const toggle = useMutation({
    ...aiProviderUpdateMutation(),
    onSuccess: (saved) => {
      putInLists(queryClient, operation('aiProviderList'), [saved])
      invalidateAi(queryClient)
    },
    onError: toastError,
  })
  const handlers: RowHandlers = {
    testingId: test.isPending ? (test.variables?.path.id ?? null) : null,
    togglingId: toggle.isPending ? (toggle.variables?.path.id ?? null) : null,
    onEdit: editing.show,
    onTest: (provider) => test.mutate({ path: { id: provider.id } }),
    onToggle: (provider) =>
      toggle.mutate({ path: { id: provider.id }, body: { enabled: !provider.enabled } }),
    onDelete: deleting.show,
  }

  return (
    <>
      <AsyncBoundary
        query={providers}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyRound aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.ai_providers_empty()}</EmptyTitle>
              <EmptyDescription>{m.ai_providers_empty_description()}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={startAdding}>
                <Plus aria-hidden />
                {m.ai_provider_add()}
              </Button>
            </EmptyContent>
          </Empty>
        }
      >
        {(data) => (
          <RowContext value={handlers}>
            <SectionAction>
              <Button size="sm" onClick={startAdding}>
                <Plus aria-hidden />
                {m.ai_provider_add()}
              </Button>
            </SectionAction>
            <SettingsTable
              fill="name"
              label={m.ai_settings_providers()}
              data={data.items}
              columns={columns}
              getRowId={(provider) => provider.id}
              columnClassName={COLUMN_CLASS}
            />
          </RowContext>
        )}
      </AsyncBoundary>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <AddProviderFlow key={addKey} onSaved={() => setAdding(false)} Header={AddDialogHeader} />
        </DialogContent>
      </Dialog>
      <EditProviderDialog provider={editing.target} {...editing.props} />
      <ConfirmDialog
        {...deleting.props}
        title={m.ai_provider_delete_title()}
        description={m.ai_provider_delete_desc({ name: deleting.target?.display_name ?? '' })}
        confirmLabel={m.common_delete()}
        pending={remove.isPending}
        onConfirm={() => deleting.target && remove.mutate({ path: { id: deleting.target.id } })}
      />
    </>
  )
}
