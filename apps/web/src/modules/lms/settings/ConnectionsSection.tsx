import type { Connection } from '@semestra/api-client'
import {
  lmsConnectionDeleteMutation,
  lmsConnectionListOptions,
  lmsConnectionValidateMutation,
  lmsProviderListOptions,
} from '@semestra/api-client/react-query'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import {
  ChevronRight,
  Clock,
  Link2,
  Pencil,
  PlugZap,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { createContext, use, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { toast } from 'sonner'
import { preload } from '@/app/extensions'
import { RowMenu, SectionAction, SettingsTable, settingsTableFeatures } from '@/app/settings'
import { AsyncBoundary } from '@/components/AsyncBoundary'
import { BrandTile } from '@/components/BrandLogo'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useDialogTarget } from '@/lib/dialog-target'
import { desktopApp } from '@/lib/desktop'
import { errorMessage, toastError } from '@/lib/errors'
import { formatTimeAgo } from '@/lib/format'
import { cn } from '@/lib/utils'
import { m } from '@/paraglide/messages'
import { Button } from '@/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/ui/empty'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/ui/item'
import { Skeleton } from '@/ui/skeleton'
import { Spinner } from '@/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ui/tooltip'
import { useOfferedProviders, useProviderName, useProviderUis } from '../providers'
import { CONNECTION_ERROR_LABEL } from '../labels'
import { invalidateLms } from '../queries'
import { operation, removeFromLists } from '@/app/cache-lists'
import type { LmsLogo, LmsProviderUi } from '../types'
import { ConnectionForm } from './ConnectionForm'
import { connectionState } from './connection-state'

/** Errors whose sentence needs parameters the connection does not keep: the label says it all. */
const NO_DETAIL = new Set(['lms.rate_limited'])

const expiringText = (days: number) =>
  days === 1 ? m.lms_connection_expires_soon() : m.lms_connection_expires({ days })

const errorLabel = (code: string) => CONNECTION_ERROR_LABEL[code]?.() ?? m.lms_status_error()

/** The full sentence behind a short label, where the connection keeps enough to write it. */
const errorDetail = (code: string) =>
  NO_DETAIL.has(code) ? undefined : errorMessage({ error: { code, params: {} } })

export function ConnectionStatus({ connection }: { connection: Connection }) {
  const state = connectionState(connection)
  if (state.kind === 'ok') return <StatusText>{m.lms_connection_ok()}</StatusText>
  if (state.kind === 'expired') return <StatusText broken>{m.lms_connection_expired()}</StatusText>
  if (state.kind === 'expiring') return <StatusText>{expiringText(state.days)}</StatusText>
  const { code, broken } = state
  const label = errorLabel(code)
  const detail = errorDetail(code)
  // A transient failure (unreachable, rate limited) keeps the connection usable.
  if (!detail) return <StatusText broken={broken}>{label}</StatusText>
  // The text names the problem; the full sentence is its tooltip.
  return (
    <Tooltip>
      <TooltipTrigger render={<StatusText broken={broken} tabIndex={0} />}>{label}</TooltipTrigger>
      <TooltipContent className="max-w-64">{detail}</TooltipContent>
    </Tooltip>
  )
}

/** A state is plain text: only what can be pressed looks like a button. */
function StatusText({
  broken,
  className,
  ...props
}: ComponentProps<'span'> & { broken?: boolean }) {
  return <span className={cn('text-sm', broken && 'text-destructive', className)} {...props} />
}

/** A platform's mark in the same tile as the AI providers'. */
export function LogoTile({ logo: Logo }: { logo: LmsLogo }) {
  return (
    <BrandTile>
      <Logo aria-hidden className="size-4" />
    </BrandTile>
  )
}

type RowHandlers = {
  checkingId: string | null
  onCheck: (connection: Connection) => void
  onEdit: (connection: Connection) => void
  onDelete: (connection: Connection) => void
}

const RowContext = createContext<RowHandlers | null>(null)

function useRowHandlers(): RowHandlers {
  const handlers = use(RowContext)
  if (!handlers) throw new Error('Connection cells render inside the connections table')
  return handlers
}

type CellProps = CellContext<typeof settingsTableFeatures, Connection>

/** Errors that only new credentials get past, and those that only a new address does. */
const ERROR_ACTION: Record<string, 'sign_in' | 'edit'> = {
  'lms.invalid_credentials': 'sign_in',
  'lms.credentials_missing': 'sign_in',
  'lms.invalid_config': 'edit',
  'lms.blocked_address': 'edit',
}

/**
 * What a row of the list says under the name, and the one thing to do about it, if any. A
 * connection that works says so quietly and asks for nothing.
 */
function rowState(connection: Connection): {
  tone: 'quiet' | 'warning' | 'broken'
  text: string
  action?: 'sign_in' | 'edit' | 'retry'
  detail?: string
} {
  const state = connectionState(connection)
  if (state.kind === 'expired') {
    return { tone: 'broken', text: m.lms_connection_expired_stopped(), action: 'sign_in' }
  }
  if (state.kind === 'expiring') {
    return { tone: 'warning', text: expiringText(state.days), action: 'sign_in' }
  }
  const checked = connection.last_checked_at ? formatTimeAgo(connection.last_checked_at) : null
  if (state.kind === 'error') {
    const label = errorLabel(state.code)
    return {
      tone: state.broken ? 'broken' : 'warning',
      text: checked ? m.lms_connection_last_checked({ state: label, ago: checked }) : label,
      action: ERROR_ACTION[state.code] ?? 'retry',
      detail: errorDetail(state.code),
    }
  }
  const connected = m.lms_connection_connected()
  return {
    tone: 'quiet',
    text: checked ? `${connected} · ${m.common_checked_ago({ ago: checked })}` : connected,
  }
}

function StateLine({ icon, className, ...props }: ComponentProps<'div'> & { icon?: ReactNode }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5 text-xs', className)} {...props}>
      {icon}
      <span className="truncate">{props.children}</span>
    </div>
  )
}

function RowState({ connection, checking }: { connection: Connection; checking: boolean }) {
  if (checking) {
    return (
      <StateLine
        className="text-muted-foreground"
        icon={<Spinner aria-hidden className="size-3.5" />}
      >
        {m.lms_connection_checking()}
      </StateLine>
    )
  }
  const { tone, text, detail, action } = rowState(connection)
  if (tone === 'quiet') return <StateLine className="text-muted-foreground">{text}</StateLine>
  const Icon = action === 'sign_in' && tone === 'warning' ? Clock : TriangleAlert
  const line = (
    <StateLine
      // The warning color alone is too light for small text.
      className={
        tone === 'broken'
          ? 'text-destructive'
          : 'text-[color-mix(in_oklab,var(--warning),var(--foreground)_30%)]'
      }
      icon={<Icon aria-hidden className="size-3.5 shrink-0" />}
      tabIndex={detail ? 0 : undefined}
    >
      {text}
    </StateLine>
  )
  if (!detail) return line
  return (
    <Tooltip>
      <TooltipTrigger render={line} />
      <TooltipContent className="max-w-64">{detail}</TooltipContent>
    </Tooltip>
  )
}

function NameCell({ row }: CellProps) {
  const { checkingId } = useRowHandlers()
  const connection = row.original
  const ui = useProviderUis().get(connection.provider)
  const address = ui?.summary?.(connection.config)
  return (
    <div className="flex min-w-0 items-center gap-3">
      <LogoTile logo={ui?.logo ?? Link2} />
      <div className="min-w-0">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium">{connection.display_name}</span>
          {address ? (
            <span className="truncate text-xs text-muted-foreground">{address}</span>
          ) : null}
        </div>
        <RowState connection={connection} checking={checkingId === connection.id} />
      </div>
    </div>
  )
}

function ActionCell({ row }: CellProps) {
  const { checkingId, onCheck, onEdit } = useRowHandlers()
  const connection = row.original
  const { action } = rowState(connection)
  // Nothing to press while it is being checked.
  if (!action || checkingId === connection.id) return null
  // Signing in happens in the app's own window, or on the school's page for that method; a
  // pasted token is replaced.
  const signsIn = desktopApp()?.signIn || connection.credentials_hint.method === 'sign_in'
  const label = {
    sign_in: signsIn ? m.lms_connection_sign_in_again : m.lms_sync_reconnect,
    edit: m.common_edit,
    retry: m.common_retry,
  }[action]
  return (
    <div className="flex justify-end">
      <Button
        size="sm"
        variant="outline"
        onClick={() => (action === 'retry' ? onCheck(connection) : onEdit(connection))}
      >
        {label()}
      </Button>
    </div>
  )
}

function ActionsCell({ row }: CellProps) {
  const { checkingId, onCheck, onEdit, onDelete } = useRowHandlers()
  const connection = row.original
  return (
    <RowMenu label={m.lms_connection_actions({ name: connection.display_name })}>
      <DropdownMenuItem
        disabled={checkingId === connection.id || !connection.has_credentials}
        onClick={() => onCheck(connection)}
      >
        <PlugZap aria-hidden />
        {m.lms_connection_check()}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => onEdit(connection)}>
        <Pencil aria-hidden />
        {m.common_edit()}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onDelete(connection)}>
        <Trash2 aria-hidden />
        {m.common_delete()}
      </DropdownMenuItem>
    </RowMenu>
  )
}

const column = createColumnHelper<typeof settingsTableFeatures, Connection>()
const columns = column.columns([
  column.accessor((c) => c.display_name, {
    id: 'name',
    header: () => m.lms_connection_name(),
    cell: NameCell,
  }),
  column.display({
    id: 'action',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: ActionCell,
  }),
  column.display({
    id: 'actions',
    header: () => <span className="sr-only">{m.common_actions()}</span>,
    cell: ActionsCell,
  }),
])

const COLUMN_CLASS: Record<string, string> = {
  action: 'w-24',
  actions: 'w-10',
}

/**
 * The first step of "Add connection": the platforms the server offers and the frontend has a
 * form for, from `lms.providerUi`. Skipped while there is only one.
 */
function ProviderPicker({
  providers,
  isPending,
  onPick,
}: {
  providers: LmsProviderUi[]
  isPending: boolean
  onPick: (kind: string) => void
}) {
  // One row's height while loading, so the dialog does not grow when the list arrives.
  if (isPending) return <Skeleton className="h-[4.5rem] w-full rounded-2xl" />
  if (providers.length === 0) {
    return (
      <Empty className="border-0 p-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Link2 aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{m.lms_providers_empty()}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  return (
    <ItemGroup className="gap-2">
      {providers.map((ui) => (
        <Item
          key={ui.kind}
          variant="outline"
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the Item's children label it
          render={<button type="button" />}
          className="text-left"
          onClick={() => onPick(ui.kind)}
        >
          <ItemMedia variant="icon">
            <ui.logo aria-hidden className="size-5" />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{ui.label()}</ItemTitle>
            {ui.description ? <ItemDescription>{ui.description()}</ItemDescription> : null}
          </ItemContent>
          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
        </Item>
      ))}
    </ItemGroup>
  )
}

/**
 * "Add connection", also from onboarding with the platform already `chosen`. Remounted on every
 * open (see `addKey`), so closing keeps the title through the exit animation.
 */
export function AddConnectionDialog({
  open,
  onClose,
  chosen,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  chosen?: string
  onSaved?: (connection: Connection) => void
}) {
  const { providers, isPending } = useOfferedProviders()
  const [picked, setPicked] = useState<string | null>(chosen ?? null)
  // With one platform there is nothing to pick: the dialog opens on its form.
  const kind = picked ?? (providers.length === 1 ? (providers[0]?.kind ?? null) : null)
  const ui = useProviderUis().get(kind ?? '')
  const name = useProviderName(kind)
  const [saving, setSaving] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-3">
            {ui ? <LogoTile logo={ui.logo} /> : null}
            <DialogTitle>
              {kind && name
                ? m.lms_connection_add_provider({ provider: name })
                : m.lms_connection_add()}
            </DialogTitle>
          </div>
          {kind ? null : <DialogDescription>{m.lms_connection_pick_provider()}</DialogDescription>}
        </DialogHeader>
        {!open ? null : kind ? (
          <ConnectionForm
            key={kind}
            kind={kind}
            onSaving={setSaving}
            onSaved={(connection) => {
              onSaved?.(connection)
              onClose()
            }}
            onBack={providers.length > 1 && !chosen ? () => setPicked(null) : undefined}
          />
        ) : (
          <ProviderPicker providers={providers} isPending={isPending} onPick={setPicked} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/**
 * "Add account" wherever one is missing: `start` for its button, `dialog` to render outside what
 * the new account replaces (an empty state), so closing keeps its animation.
 */
export function useAddConnection(onSaved?: (connection: Connection) => void) {
  const [adding, setAdding] = useState(false)
  const [addKey, setAddKey] = useState(0)
  // The platforms first, so the platform step opens with its rows already there; likewise their
  // forms, which load on demand (`LmsProviderUi.ConfigForm`).
  useQuery(lmsProviderListOptions())
  const uis = useProviderUis()
  useEffect(() => {
    for (const ui of uis.values()) void preload(ui.ConfigForm)
  })
  return {
    start: () => {
      setAddKey((k) => k + 1)
      setAdding(true)
    },
    dialog: (
      <AddConnectionDialog
        key={addKey}
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={onSaved}
      />
    ),
  }
}

/** Account settings → Integrations → LMS connections (M09 §7.1). Tokens are only shown masked. */
export function ConnectionsSection() {
  const queryClient = useQueryClient()
  const connections = useQuery(lmsConnectionListOptions())
  const adding = useAddConnection()
  const editing = useDialogTarget<Connection>()
  const [saving, setSaving] = useState(false)
  const deleting = useDialogTarget<Connection>()
  const check = useMutation({
    ...lmsConnectionValidateMutation(),
    onSuccess: (result) => {
      invalidateLms(queryClient)
      if (result.ok) toast.success(m.lms_connection_check_ok())
      else
        toast.error(
          errorMessage({ error: { code: result.error_code, params: result.error_params ?? {} } }),
        )
    },
    onError: toastError,
  })
  const handlers: RowHandlers = {
    checkingId: check.isPending ? (check.variables?.body.connection_id ?? null) : null,
    onCheck: (connection) => check.mutate({ body: { connection_id: connection.id } }),
    onEdit: editing.show,
    onDelete: deleting.show,
  }
  const remove = useMutation({
    ...lmsConnectionDeleteMutation(),
    onSuccess: (_data, { path }) => {
      deleting.close()
      removeFromLists(queryClient, operation('lmsConnectionList'), [path.id])
      invalidateLms(queryClient)
    },
    onError: (err) => (deleting.close(), toastError(err)),
  })

  return (
    <>
      <AsyncBoundary
        query={connections}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Link2 aria-hidden />
              </EmptyMedia>
              <EmptyTitle>{m.lms_connections_empty()}</EmptyTitle>
              <EmptyDescription>{m.lms_connections_empty_hint()}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={adding.start}>
                <Plus aria-hidden />
                {m.lms_connection_add()}
              </Button>
            </EmptyContent>
          </Empty>
        }
      >
        {(data) => (
          <RowContext value={handlers}>
            <SectionAction>
              <Button size="sm" onClick={adding.start}>
                <Plus aria-hidden />
                {m.lms_connection_add()}
              </Button>
            </SectionAction>
            <SettingsTable
              hideHeader
              fill="name"
              label={m.lms_settings_connections()}
              data={data.items}
              columns={columns}
              getRowId={(connection) => connection.id}
              columnClassName={COLUMN_CLASS}
            />
          </RowContext>
        )}
      </AsyncBoundary>
      {adding.dialog}
      <Dialog
        {...editing.props}
        onOpenChange={(open) => !saving && editing.props.onOpenChange(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{m.lms_connection_edit()}</DialogTitle>
          </DialogHeader>
          {editing.target ? (
            <ConnectionForm
              key={editing.target.id}
              kind={editing.target.provider}
              connection={editing.target}
              onSaving={setSaving}
              onSaved={() => editing.close()}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        {...deleting.props}
        title={m.lms_connection_delete_title()}
        description={
          deleting.target && deleting.target.program_ids.length > 0
            ? m.lms_connection_delete_in_use({
                name: deleting.target.display_name,
                programs: deleting.target.program_ids.length,
                courses: deleting.target.link_count,
              })
            : m.lms_connection_delete_desc({ name: deleting.target?.display_name ?? '' })
        }
        confirmLabel={m.common_delete()}
        pending={remove.isPending}
        onConfirm={() =>
          deleting.target &&
          remove.mutate({ path: { id: deleting.target.id }, query: { detach_all: true } })
        }
      />
    </>
  )
}
